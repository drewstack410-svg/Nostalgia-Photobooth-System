const { app, BrowserWindow, ipcMain, session, dialog, shell, desktopCapturer, systemPreferences, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
// Outbound client for the client's payment middleware (PULL mode).
// Inert unless PAYMENT_API_URL is set — see electron/paymentMiddleware.js.
const paymentMiddleware = require('./paymentMiddleware');
const pocketbaseServer = require('./pocketbaseServer');
const r2 = require('./r2Upload');
const { normalizeQuicktimeToMp4 } = require('./quicktimeMp4');
const { readDeviceFingerprint } = require('./deviceDetails');

// Must be set before app ready. Packaged kiosks often sit on the GPU
// blocklist or have no Quick Sync driver; without these switches
// VideoEncoder produces empty highlight clips.
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-accelerated-video-encode");
app.commandLine.appendSwitch("enable-accelerated-video-decode");
app.commandLine.appendSwitch("enable-features", "PlatformHEVCDecoderSupport");

function loadRuntimeEnv() {
  const loaded = r2.loadEnvFromDisk();
  if (loaded) console.log("[Main] Loaded env from", loaded);
}
loadRuntimeEnv();

// Try to load Canon EDSDK wrapper (optional - will fallback if not available)
let CanonCameraBrowser, Camera, CameraProperty, Option, ImageQuality, Flag;
let edsdkAvailable = false;

try {
  const canonModule = require('@brick-a-brack/napi-canon-cameras');
  CanonCameraBrowser = canonModule.CameraBrowser;
  Camera = canonModule.Camera;
  CameraProperty = canonModule.CameraProperty;
  Option = canonModule.Option;
  ImageQuality = canonModule.ImageQuality;
  Flag = canonModule.Flag;
  edsdkAvailable = true;
  console.log('[Main] ✓ Canon EDSDK module loaded successfully');
} catch (err) {
  console.warn('[Main] ⚠ Canon EDSDK module not available:', err.message);
  console.warn('[Main] ⚠ Install @brick-a-brack/napi-canon-cameras to use direct Canon camera control');
  console.warn('[Main] ⚠ Falling back to webcam mode');
}

let canonCameraBrowser = null;
let connectedCanonCamera = null;
let liveViewInterval = null;
let lastEvfStoppedAt = 0;
let shutterArmed = false;
let shutterArmedNonAf = false;
let prepareShotPromise = null;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function canonPropNumber(camera, id) {
  if (id == null) return null;
  try {
    const prop = camera.getProperty(id);
    if (prop == null) return null;
    const value = prop.value;
    if (value == null) return null;
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value.value === 'number') return value.value;
    if (typeof value.flag === 'boolean') return value.flag ? 1 : 0;
    return null;
  } catch (_) {
    return null;
  }
}

function trySetCanonProp(camera, id, value, label) {
  if (id == null || value == null) return;
  try {
    camera.setProperties({ [id]: value });
    console.log(`[Canon] ✓ ${label}=${value}`);
  } catch (err) {
    console.warn(`[Canon] ⚠ ${label} not set:`, err.message);
  }
}

function logCanonFlashState(camera, tag) {
  const ids = CameraProperty && CameraProperty.ID;
  if (!ids) return;
  const parts = [
    ['FlashOn', ids.FlashOn],
    ['FlashMode', ids.FlashMode],
    ['DC_Strobe', ids.DC_Strobe],
    ['DriveMode', ids.DriveMode],
    ['AEMode', ids.AEMode],
  ].map(([name, id]) => `${name}=${canonPropNumber(camera, id)}`);
  console.log(`[Canon] ${tag} ${parts.join(' ')}`);
}

function enableCanonHardwareFlash(camera) {
  if (!camera || !CameraProperty || !Option) return;
  const ids = CameraProperty.ID;
  const silentDrives = new Set(
    [
      Option.DriveMode && Option.DriveMode.SilentSingleShooting,
      Option.DriveMode && Option.DriveMode.SingleSilentShooting,
      Option.DriveMode && Option.DriveMode.SilentContinuousShooting,
      Option.DriveMode && Option.DriveMode.SilentHSContinuous,
      Option.DriveMode && Option.DriveMode.SilentLSContinuous,
    ].filter((v) => typeof v === 'number'),
  );
  const drive = canonPropNumber(camera, ids.DriveMode);
  if (
    drive != null &&
    silentDrives.has(drive) &&
    Option.DriveMode &&
    Option.DriveMode.SingleShooting != null
  ) {
    trySetCanonProp(camera, ids.DriveMode, Option.DriveMode.SingleShooting, 'DriveMode SingleShooting');
  }

  const ae = canonPropNumber(camera, ids.AEMode);
  const flashOffAe = Option.AEMode && Option.AEMode.FlashOff;
  const silentAe = Option.AEMode && Option.AEMode.Silent;
  if (
    (ae === flashOffAe || ae === silentAe) &&
    ids.AEModeSelect != null &&
    Option.AEModeSelect &&
    Option.AEModeSelect.ProgramAE != null
  ) {
    trySetCanonProp(camera, ids.AEModeSelect, Option.AEModeSelect.ProgramAE, 'AEModeSelect ProgramAE');
  }

  const flashOnValue = Flag && Flag.True != null ? Flag.True : 1;
  trySetCanonProp(camera, ids.FlashOn, flashOnValue, 'FlashOn');
  trySetCanonProp(camera, ids.FlashMode, 1, 'FlashMode On');
  if (ids.DC_Strobe != null && Option.DCStrobe && Option.DCStrobe.On != null) {
    trySetCanonProp(camera, ids.DC_Strobe, Option.DCStrobe.On, 'DC_Strobe On');
  }
}

function silenceCanonEvfForFlash(camera) {
  if (!camera || !CameraProperty) return;
  const none = (Option && Option.EvfOutputDevice && Option.EvfOutputDevice.None) || 0;
  trySetCanonProp(camera, CameraProperty.ID.Evf_OutputDevice, none, 'Evf_OutputDevice None');
  trySetCanonProp(camera, CameraProperty.ID.Evf_Mode, 0, 'Evf_Mode off');
}

function canonShutter() {
  return {
    cmd: Camera.Command.PressShutterButton,
    off: Camera.PressShutterButton.OFF,
    halfway: Camera.PressShutterButton.Halfway,
    halfwayNonAf: Camera.PressShutterButton.HalfwayNonAF,
    completely: Camera.PressShutterButton.Completely,
    completelyNonAf: Camera.PressShutterButton.CompletelyNonAF,
  };
}

function isCanonAfNg(err) {
  const msg = (err && err.message) || '';
  return msg.includes('TAKE_PICTURE_AF_NG') || msg.includes('AF_NG');
}

function releaseCanonShutter(tag) {
  shutterArmed = false;
  shutterArmedNonAf = false;
  if (!connectedCanonCamera || !Camera) return;
  try {
    const S = canonShutter();
    connectedCanonCamera.sendCommand(S.cmd, S.off);
    if (tag) console.log(`[Canon] shutter released (${tag})`);
  } catch (err) {
    console.warn('[Canon] shutter release failed (non-fatal):', err.message);
  }
}

async function stopCanonEvfForShot() {
  if (liveViewInterval) {
    clearInterval(liveViewInterval);
    liveViewInterval = null;
  }
  if (!connectedCanonCamera) return;
  try {
    connectedCanonCamera.stopLiveView();
    lastEvfStoppedAt = Date.now();
    console.log('[Canon] live view torn down for flash');
  } catch (lvErr) {
    console.warn('[Canon] stopLiveView for flash failed:', lvErr.message);
  }
  silenceCanonEvfForFlash(connectedCanonCamera);
}

async function prepareCanonShot(settleMs) {
  if (!connectedCanonCamera) throw new Error('No Canon camera connected');
  await stopCanonEvfForShot();
  enableCanonHardwareFlash(connectedCanonCamera);
  logCanonFlashState(connectedCanonCamera, 'prepare');
  const elapsed = lastEvfStoppedAt ? Date.now() - lastEvfStoppedAt : 0;
  const wait = Math.max((settleMs || 1100) - elapsed, 80);
  console.log(`[Canon] flash settle ${wait}ms before half-press`);
  await sleepMs(wait);
  const S = canonShutter();
  try {
    connectedCanonCamera.sendCommand(S.cmd, S.halfway);
    shutterArmedNonAf = false;
    console.log('[Canon] shutter Halfway (armed until 0)');
  } catch (halfErr) {
    if (!isCanonAfNg(halfErr)) throw halfErr;
    connectedCanonCamera.sendCommand(S.cmd, S.halfwayNonAf);
    shutterArmedNonAf = true;
    console.log('[Canon] shutter HalfwayNonAF (armed until 0)');
  }
  shutterArmed = true;
}

// Use app.isPackaged as the primary indicator (most reliable for Electron)
// If app.isPackaged is true, we're in production regardless of NODE_ENV
const isDev = !app.isPackaged;

const APP_NAME = "NOSTALGIA BOOTH";
app.setName(APP_NAME);
if (process.platform === "win32") {
  app.setAppUserModelId("com.nostalgia.photobooth");
}

/**
 * Same file the NSIS installer / exe uses (`build/icon.ico`). Prefer
 * the .ico so the window, taskbar, and installer stay identical.
 */
function appIconPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "icon.icns") : null,
    process.resourcesPath ? path.join(process.resourcesPath, "icon.png") : null,
    process.resourcesPath ? path.join(process.resourcesPath, "icon.ico") : null,
    path.join(__dirname, "../build/icon.icns"),
    path.join(__dirname, "../build/icon.png"),
    path.join(__dirname, "../build/icon.ico"),
    path.join(__dirname, "../public/icon.ico"),
    path.join(__dirname, "../dist/icon.ico"),
    path.join(__dirname, "../public/app-icon.png"),
    path.join(__dirname, "../dist/app-icon.png"),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {
      /* keep looking */
    }
  }
  console.warn("[Main] app icon not found; using Electron default");
  return undefined;
}

let mainWindow;
let logFile;

// Setup file logging
function setupLogging() {
  const logDir = path.join(app.getPath('documents'), 'NostalgiaPhotobooth');
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  logFile = path.join(logDir, `app-log-${new Date().toISOString().replace(/:/g, '-').split('.')[0]}.txt`);
  
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  
  function writeLog(level, ...args) {
    const message = `[${new Date().toISOString()}] [${level}] ${args.map(arg => 
      typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
    ).join(' ')}\n`;
    
    try {
      fs.appendFileSync(logFile, message);
    } catch (err) {
      // Fallback to original if file write fails
    }
    
    if (level === 'ERROR') {
      originalError.apply(console, args);
    } else if (level === 'WARN') {
      originalWarn.apply(console, args);
    } else {
      originalLog.apply(console, args);
    }
  }
  
  console.log = (...args) => writeLog('LOG', ...args);
  console.error = (...args) => writeLog('ERROR', ...args);
  console.warn = (...args) => writeLog('WARN', ...args);
  
  console.log(`[Main] Logging initialized. Log file: ${logFile}`);
}

// Initialize logging early
setupLogging();

function createWindow() {
  const preloadPath = path.join(__dirname, "preload.js");
  console.log("[Main] Preload script path:", preloadPath);
  console.log("[Main] Preload script exists:", fs.existsSync(preloadPath));

  // Follow the monitor. A portrait display starts the kiosk tall;
  // the renderer then keeps guest screens and admin in step with the window.
  let displayPortrait = false;
  try {
    const bounds = screen.getPrimaryDisplay().bounds;
    displayPortrait = bounds.height > bounds.width;
  } catch (e) {
    console.warn("[Main] Could not read display size:", e);
  }
  mainWindow = new BrowserWindow({
    width: displayPortrait ? 1080 : 1920,
    height: displayPortrait ? 1920 : 1080,
    fullscreen: true, // Always start fullscreen for kiosk
    // Keep a native frame so F can drop out of kiosk and show the
    // Windows min / max / close buttons. Hidden while fullscreen/kiosk.
    frame: true,
    autoHideMenuBar: true,
    kiosk: !isDev, // Kiosk mode in production
    title: APP_NAME,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
      webSecurity: true,
      // Allow connections to Cloudflare R2 / PocketBase
      allowRunningInsecureContent: false,
    },
    icon: appIconPath(),
    backgroundColor: "#f5f0e1",
  });

  // Open DevTools in dev mode only
  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
    console.log('[Main] DevTools opened in detached mode');
  }

  // Kiosk / fullscreen can swallow keys before the renderer sees them.
  // Forward Esc + F; the renderer applies focus checks and debouncing.
  mainWindow.webContents.on("before-input-event", (_event, input) => {
    if (input.control || input.alt || input.meta) {
      return;
    }
    // Esc: keyDown + char — Windows On-Screen / Touch Keyboard often
    // deliver Escape as `char` (same pattern as the U payment bypass).
    if (
      (input.type === "keyDown" || input.type === "char") &&
      (input.key === "Escape" || input.code === "Escape")
    ) {
      mainWindow.webContents.send("hotkey:escape");
      return;
    }
    if (input.type === "keyDown") {
      if (input.key === "f" || input.key === "F") {
        mainWindow.webContents.send("hotkey:f");
        return;
      }
    }
    // Operator payment bypass. Windows On-Screen / Touch Keyboard often
    // delivers soft keys as `char` (not keyDown) — accept both.
    if (
      (input.type === "keyDown" || input.type === "char") &&
      (input.key === "u" || input.key === "U" || input.code === "KeyU")
    ) {
      mainWindow.webContents.send("hotkey:u");
    }
    // X opens the admin PIN dialog. Touch Keyboard clicks often arrive as `char`.
    if (
      (input.type === "keyDown" || input.type === "char") &&
      (input.key === "x" || input.key === "X" || input.code === "KeyX")
    ) {
      mainWindow.webContents.send("hotkey:x");
    }
  });

  // Grant camera and microphone permissions (required for getUserMedia)
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    console.log(`[Main] Permission requested: ${permission}`);
    if (permission === 'camera' || permission === 'microphone' || permission === 'media') {
      console.log(`[Main] Granting ${permission} permission`);
      callback(true); // Grant permission
    } else {
      callback(false); // Deny other permissions
    }
  });

  // Also check existing permissions
  mainWindow.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    console.log(`[Main] Permission check: ${permission} for ${requestingOrigin}`);
    if (permission === 'camera' || permission === 'microphone' || permission === 'media') {
      console.log(`[Main] Allowing ${permission} permission check`);
      return true;
    }
    return false;
  });

  console.log('[Main] Camera/microphone permissions configured');

  // Set Content Security Policy to allow Cloudflare R2 + PocketBase
  // Modify CSP headers before page loads
  mainWindow.webContents.session.webRequest.onHeadersReceived(
    (details, callback) => {
      const cspHeader =
        "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
        "connect-src 'self' https://*.r2.dev https://*.r2.cloudflarestorage.com http://127.0.0.1:8090 http://localhost:8090 ws://127.0.0.1:8090 ws://localhost:8090 http://localhost:5000 http://127.0.0.1:5000 https://nostalgia-photobooth-system-server.vercel.app; " +
        "img-src 'self' data: blob: https: https://*.r2.dev https://*.r2.cloudflarestorage.com; " +
        "media-src 'self' blob: data:; " +
        "script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
        "font-src 'self' data: https://fonts.gstatic.com;";

      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [cspHeader],
        },
      });
    },
  );

  // Keep index.html's CSP intact. Additional policies can only restrict the header further.

  // Log when preload script loads
  mainWindow.webContents.on("did-finish-load", () => {
    console.log("[Main] Page finished loading");
    rendererLogReady = true;
    flushRendererLogs();
    // Pin the zoom to 1:1. Windows display scaling (the client's 24"
    // kiosk runs at 125%) otherwise shrinks the CSS viewport to
    // ~1536x864, so every layout designed against 1920x1080 renders
    // 25% larger than intended and tall screens overflow. Designs are
    // measured at 1920x1080, so the app must render there too.
    try {
      mainWindow.webContents.setZoomFactor(1);
      mainWindow.webContents.setVisualZoomLevelLimits(1, 1);
      const [vw, vh] = mainWindow.getContentSize();
      console.log(`[Main] Zoom pinned to 1.0 — content size ${vw}x${vh}`);
    } catch (e) {
      console.warn("[Main] Could not pin zoom factor:", e.message);
    }
    // Check if electronAPI is available
    mainWindow.webContents
      .executeJavaScript('typeof window.electronAPI !== "undefined"')
      .then((hasAPI) => {
        console.log("[Main] electronAPI available in renderer:", hasAPI);
      })
      .catch((err) => {
        console.error("[Main] Error checking electronAPI:", err);
      });
  });

  // Add comprehensive error handlers
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    const errorMsg = `Failed to load: ${validatedURL}\nError code: ${errorCode}\nDescription: ${errorDescription}`;
    console.error('[Main]', errorMsg);
    dialog.showErrorBox('Load Error', errorMsg + `\n\nCheck log file: ${logFile}`);
  });
  
  // Log console messages from renderer
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[Renderer] [${level}] ${message} (${sourceId}:${line})`);
  });
  
  // Log when page starts loading
  mainWindow.webContents.on('did-start-loading', () => {
    console.log('[Main] Page started loading');
    rendererLogReady = false;
  });

  // DevTools are now opened immediately after window creation (see above)

  // Prevent right-click context menu in production
  if (!isDev) {
    mainWindow.webContents.on("context-menu", (e) => {
      e.preventDefault();
    });
  }

  // Log the mode detection
  console.log('[Main] isDev:', isDev);
  console.log('[Main] app.isPackaged:', app.isPackaged);
  console.log('[Main] NODE_ENV:', process.env.NODE_ENV);
  
  // Load the app
  if (isDev) {
    console.log('[Main] Running in DEV mode - loading from localhost');
    mainWindow.loadURL('http://localhost:5173');
    // Uncomment to open devtools in dev mode
    // mainWindow.webContents.openDevTools();
  } else {
    console.log('[Main] Running in PRODUCTION mode - loading from file');
    // In production - use loadURL with file:// protocol (works better with asar archives)
    const appPath = app.getAppPath();
    console.log('[Main] App path:', appPath);
    console.log('[Main] __dirname:', __dirname);
    console.log('[Main] process.resourcesPath:', process.resourcesPath);

    // Try multiple possible paths
    const possiblePaths = [
      path.join(appPath, 'dist', 'index.html'),
      path.join(__dirname, 'dist', 'index.html'),
      path.join(__dirname, '../dist', 'index.html'),
      path.join(process.resourcesPath, 'app', 'dist', 'index.html'),
      path.join(process.resourcesPath, 'app.asar', 'dist', 'index.html')
    ];

    console.log('[Main] Checking possible paths:');
    let foundPath = null;
    for (const testPath of possiblePaths) {
      const exists = fs.existsSync(testPath);
      console.log(`[Main]   ${testPath} - ${exists ? 'EXISTS ✓' : 'NOT FOUND ✗'}`);
      if (exists && !foundPath) {
        foundPath = testPath;
      }
    }

    if (foundPath) {
      // Use loadURL with file:// protocol (works better with asar)
      const fileUrl = `file://${foundPath.replace(/\\/g, '/')}`;
      console.log(`[Main] Loading from: ${foundPath}`);
      console.log(`[Main] File URL: ${fileUrl}`);

      mainWindow.loadURL(fileUrl).catch(err => {
        console.error('[Main] Error loading with loadURL:', err);
        // Fallback: try loadFile
        console.log('[Main] Trying loadFile as fallback...');
        mainWindow.loadFile(foundPath).catch(fallbackErr => {
          const errorMsg = `Failed to load index.html\n\nPath: ${foundPath}\nError: ${err.message}`;
          console.error('[Main]', errorMsg);
          dialog.showErrorBox('Load Error', errorMsg + `\n\nCheck log file: ${logFile}`);
        });
      });
    } else {
      const errorMsg = 'Could not find index.html in any expected location!';
      const details = `Searched paths:\n${possiblePaths.join('\n')}\n\nApp path: ${appPath}\n__dirname: ${__dirname}\nresourcesPath: ${process.resourcesPath}`;
      console.error(`[Main] ${errorMsg}`);
      console.error('[Main]', details);
      dialog.showErrorBox('File Not Found', `${errorMsg}\n\n${details}\n\nCheck log file: ${logFile}`);
    }
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

let instaxClicker = null;
let instaxClickerWanted = false;
const pendingRendererLogs = [];
let rendererLogReady = false;
function flushRendererLogs() {
  if (!rendererLogReady) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  for (const message of pendingRendererLogs) {
    mainWindow.webContents.send("main:log", message);
  }
}
function logMain(message) {
  console.log(message);
  pendingRendererLogs.push(message);
  if (pendingRendererLogs.length > 20) pendingRendererLogs.shift();
  if (rendererLogReady && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("main:log", message);
  }
}
function instaxClickerPath(fileName) {
  return [
    path.join(__dirname, "..", "scripts", fileName),
    path.join(process.resourcesPath || "", "scripts", fileName),
  ].find((p) => {
    try { return fs.existsSync(p); } catch (_) { return false; }
  });
}
function isInstaxClickerExeRunning() {
  if (process.platform !== "win32") return false;
  try {
    const { execFileSync } = require("child_process");
    const out = execFileSync(
      "tasklist",
      ["/FI", "IMAGENAME eq instax-click-print.exe", "/FO", "CSV", "/NH"],
      { encoding: "utf8", windowsHide: true },
    );
    return /instax-click-print\.exe/i.test(out) && !/No tasks/i.test(out);
  } catch (_) {
    return false;
  }
}
function startInstaxPrintClicker() {
  if (process.platform !== "win32") return;
  instaxClickerWanted = true;
  if (instaxClicker && instaxClicker.exitCode === null && !instaxClicker.killed) {
    logMain("[Main] Instax watcher EXE is already running");
    return;
  }
  const { spawn } = require("child_process");
  const exe = instaxClickerPath("instax-click-print.exe");
  const script = instaxClickerPath("instax-click-print.ps1");
  if (!exe && !script) {
    console.warn("[Main] Instax Print clicker is missing");
    return;
  }
  if (exe && isInstaxClickerExeRunning()) {
    logMain("[Main] Instax watcher EXE is already running");
    return;
  }
  logMain("[Main] Watching for INSTAX LINK WIDE Setting to click Print");
  let alreadyRunning = false;
  instaxClicker = exe
    ? spawn(exe, ["--parent", String(process.pid)], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
    : spawn(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script],
        { stdio: "ignore", windowsHide: true },
      );
  if (exe && instaxClicker.stdout) {
    instaxClicker.stdout.on("data", (chunk) => {
      const text = String(chunk || "").trim();
      if (!text) return;
      if (/already running/i.test(text)) alreadyRunning = true;
      logMain("[Main] " + text);
    });
  }
  if (exe && instaxClicker.stderr) {
    instaxClicker.stderr.on("data", (chunk) => {
      const text = String(chunk || "").trim();
      if (text) console.warn("[Main] " + text);
    });
  }
  instaxClicker.on("exit", (code) => {
    instaxClicker = null;
    if (!instaxClickerWanted) return;
    if (alreadyRunning || code === 2 || (exe && isInstaxClickerExeRunning())) {
      if (!alreadyRunning) logMain("[Main] Instax watcher EXE is already running");
      return;
    }
    setTimeout(() => startInstaxPrintClicker(), 500);
  });
}

function stopInstaxPrintClicker() {
  instaxClickerWanted = false;
  const proc = instaxClicker;
  instaxClicker = null;
  if (process.platform !== "win32") return;
  const { spawnSync } = require("child_process");
  if (proc && proc.pid) {
    try {
      spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch (_) {
      try { proc.kill(); } catch (_) { /* already gone */ }
    }
  }
  try {
    spawnSync("taskkill", ["/IM", "instax-click-print.exe", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch (_) { /* already gone */ }
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") {
    try {
      const ok = await systemPreferences.askForMediaAccess("camera");
      console.log("[Main] macOS camera permission:", ok ? "granted" : "denied");
    } catch (e) {
      console.warn("[Main] macOS camera permission:", e.message || e);
    }
  }

  await pocketbaseServer.startPocketBase();

  void r2.pingR2().then((status) => {
    if (status.connected) {
      console.log(
        `[R2] Connected. Cloudflare API healthy (bucket ${status.bucket}) — public ${status.publicUrl}`,
      );
    } else if (!status.configured) {
      console.warn(
        `[R2] Not configured — missing ${(status.missing || []).join(", ")}. Guest QR uploads will be skipped.`,
      );
    } else {
      console.error(`[R2] Not connected to Cloudflare. ${status.error || ""}`);
    }
    if (status.configured && status.apiOk && typeof r2.ensureR2Cors === "function") {
      return r2.ensureR2Cors().then((cors) => {
        if (cors.ok) console.log("[R2] Gallery CORS rules applied to bucket");
        else console.warn("[R2] Could not set bucket CORS:", cors.error);
      });
    }
  });

  // Route getDisplayMedia() straight at the middleware's window so the
  // admin panel can show it live with no picker dialog (this is a kiosk
  // — there is nobody to click through a permission prompt).
  try {
    session.defaultSession.setDisplayMediaRequestHandler(
      (request, callback) => {
        desktopCapturer
          .getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
          .then((sources) => {
            const re = middlewareWindowPattern();
            const match = sources.find((s) => re.test(s.name));
            if (!match) {
              console.warn('[Middleware] no matching window to stream');
              // Deny rather than silently streaming the wrong window.
              return callback({});
            }
            console.log(`[Middleware] streaming window "${match.name}"`);
            callback({ video: match });
          })
          .catch((e) => {
            console.error('[Middleware] getSources failed:', e.message);
            callback({});
          });
      },
      { useSystemPicker: false },
    );
  } catch (e) {
    console.warn('[Main] display-media handler unavailable:', e.message);
  }

  createWindow();
  startInstaxPrintClicker();
  startLumaMiddlewareListener();
});

app.on("window-all-closed", () => {
  try { stopInstaxPrintClicker(); } catch (_) { /* shutting down anyway */ }
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// ───────────────────────────────────────────────────────────────────
// PAYMENT / BILL-ACCEPTOR BRIDGE — LUMABOOTH MIDDLEWARE INTEGRATION
// ───────────────────────────────────────────────────────────────────
// The client runs "LumaBooth Middleware" (C:\Program Files\LumaBooth
// Middleware\luma_booth_api.exe — a Flutter app that owns the physical
// bill acceptor over serial AND PayMongo QR payments). When a customer
// has paid IN FULL, the middleware reports it the only way it knows:
// by calling the LumaBooth/dslrBooth HTTP API —
//
//     GET http://localhost:1500/api/start?mode=print
//
// We IMPERSONATE that API (see startLumaMiddlewareListener below): a
// tiny HTTP server on the same port accepts the call and forwards a
// "session paid in full" credit to the renderer over `payment:credit`
// (consumed by src/services/billAcceptor.ts → IpcBillAcceptorAdapter →
// payment store). The middleware needs zero changes — it believes it
// is talking to LumaBooth.
//
// `emitPaymentCredit()` payloads:
//   { paidInFull: true, source, mode } — middleware says sale complete
//   { amount: <wholeCurrencyUnits> }   — per-bill credit (future use)
//   { error: '<message>' }             — acceptor fault
// ── Live status for the admin panel ────────────────────────────────
// The client wants to SEE that the middleware is connected from inside
// this app. Another Windows program's window cannot be embedded in an
// Electron page, so instead we surface everything that actually proves
// the link is alive: whether we are listening, on which port, and every
// signal the middleware has sent.
const paymentBridge = {
  listening: false,
  port: null,
  error: null,
  lastSignalAt: null,
  lastSignalKind: null, // 'paid' | 'partial' | 'failed' | 'other'
  lastSignalDetail: null,
  signalCount: 0,
  recent: [], // newest first, capped
};

function pushBridgeStatus() {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('payment:bridge-status', { ...paymentBridge });
    }
  } catch (_) { /* window going away */ }
}

function noteBridgeSignal(kind, detail) {
  paymentBridge.lastSignalAt = Date.now();
  paymentBridge.lastSignalKind = kind;
  paymentBridge.lastSignalDetail = detail || null;
  paymentBridge.signalCount += 1;
  paymentBridge.recent.unshift({ at: paymentBridge.lastSignalAt, kind, detail: detail || null });
  if (paymentBridge.recent.length > 20) paymentBridge.recent.length = 20;
  pushBridgeStatus();
}

ipcMain.handle('payment:get-bridge-status', async () => ({ ...paymentBridge }));

// ── Live view of the middleware's own window ───────────────────────
// The client wants the middleware "as is" inside the app. A separate
// Windows program's window cannot be re-hosted inside an HTML page, so
// we stream it instead: the admin panel shows the middleware's real
// window, live, using screen capture. It is a VIEW — clicks are not
// forwarded — with a button to bring the real window forward to use it.
//
// Matches on window title; the middleware's window is named after the
// app. MIDDLEWARE_WINDOW_MATCH overrides if their build differs.
function middlewareWindowPattern() {
  const raw = process.env.MIDDLEWARE_WINDOW_MATCH || 'luma|middleware|booth_api';
  try {
    return new RegExp(raw, 'i');
  } catch (_) {
    return /luma|middleware|booth_api/i;
  }
}

ipcMain.handle('middleware:list-windows', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
    });
    const re = middlewareWindowPattern();
    return {
      success: true,
      matches: sources.filter((s) => re.test(s.name)).map((s) => ({ id: s.id, name: s.name })),
      all: sources.map((s) => ({ id: s.id, name: s.name })),
    };
  } catch (e) {
    return { success: false, error: e.message, matches: [], all: [] };
  }
});

// Brings the middleware's window to the front so staff can actually
// operate it (the embedded stream is view-only).
ipcMain.handle('middleware:focus-window', async () => {
  try {
    const { execFile } = require('child_process');
    const re = middlewareWindowPattern().source;
    const ps = `
$ErrorActionPreference='SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
}
"@
$p = Get-Process | Where-Object { $_.MainWindowTitle -match '${re}' } | Select-Object -First 1
if ($p) { [W]::ShowWindow($p.MainWindowHandle, 9); [W]::SetForegroundWindow($p.MainWindowHandle); Write-Output 'OK' }
else { Write-Output 'NOTFOUND' }`;
    return await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { timeout: 8000 },
        (err, stdout) => {
          if (err) return resolve({ success: false, error: err.message });
          resolve(
            String(stdout).includes('OK')
              ? { success: true }
              : { success: false, error: 'Middleware window not found — is it running?' },
          );
        },
      );
    });
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Opens the client's middleware app from the admin panel. It is a
// separate Windows program (LumaBooth Middleware / luma_booth_api.exe),
// so it cannot be drawn inside this window — the best we can do is
// start it, stream it, and report whether it is talking to us.
ipcMain.handle('payment:launch-middleware', async () => {
  const candidates = [
    process.env.MIDDLEWARE_EXE_PATH,
    'C:\\Program Files\\LumaBooth Middleware\\luma_booth_api.exe',
    'C:\\Program Files (x86)\\LumaBooth Middleware\\luma_booth_api.exe',
  ].filter(Boolean);
  for (const exe of candidates) {
    try {
      if (fs.existsSync(exe)) {
        const err = await shell.openPath(exe);
        if (err) return { success: false, error: err };
        console.log('[Main] Launched middleware:', exe);
        return { success: true, path: exe };
      }
    } catch (e) {
      console.warn('[Main] launch attempt failed:', e.message);
    }
  }
  return {
    success: false,
    error:
      'Could not find the middleware. Set MIDDLEWARE_EXE_PATH in .env to its full path, or start it manually.',
  };
});

function emitPaymentCredit(payload) {
  // payload: { amount?: number } | { error?: string }
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('payment:credit', payload || {});
    }
  } catch (e) {
    console.error('[Main] emitPaymentCredit failed:', e);
  }
}
// Exposed on global so a future integration module can require()/call
// it without threading it through every function. Harmless if unused.
global.emitPaymentCredit = emitPaymentCredit;

// ── LumaBooth-API impersonation server ──
// Listens where the middleware expects LumaBooth to be. Port 1500 is
// the LumaBooth/dslrBooth convention (confirmed against the
// middleware's own binary: "http://localhost:1500" + "/api/start").
// Override with LUMA_API_PORT if the middleware is ever reconfigured.
//
//   GET /api/start?mode=print  → payment complete → credit the session
//   GET /api/start?mode=block  → logged only (middleware lock signal;
//                                not a payment)
//
// Bound to 127.0.0.1 — the middleware runs on the same machine and
// this endpoint must not be reachable from the venue's network.
let lumaApiServer = null;
function startLumaMiddlewareListener() {
  const port = Number(process.env.LUMA_API_PORT || 1500);
  lumaApiServer = http.createServer((req, res) => {
    let pathname = '/';
    let params = new URLSearchParams();
    try {
      const parsed = new URL(req.url, `http://127.0.0.1:${port}`);
      pathname = parsed.pathname;
      params = parsed.searchParams;
    } catch (_) { /* fall through to 404 */ }

    console.log(`[LumaAPI] ${req.method} ${req.url}`);

    if (pathname === '/api/start') {
      const mode = (params.get('mode') || 'print').toLowerCase();
      if (mode === 'print' || mode === '') {
        console.log('[LumaAPI] ✓ Middleware reports payment complete — crediting session');
        noteBridgeSignal('paid', 'Payment complete (LumaBooth middleware)');
        emitPaymentCredit({
          paidInFull: true,
          source: 'lumabooth-middleware',
          mode,
        });
      } else {
        noteBridgeSignal('other', `mode=${mode}`);
        // e.g. mode=block — the middleware's "lock the booth" signal.
        // Log it; wire to a store action later if the client uses it.
        console.log(`[LumaAPI] mode=${mode} acknowledged (no credit emitted)`);
      }
      // Mimic a happy LumaBooth/dslrBooth response — the middleware
      // only needs the 200.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ IsSuccessful: true, app: 'nostalgia-photobooth' }));
      return;
    }

    // ── PUSH endpoint for the client's own middleware ──────────────
    // A cleaner, documented contract than impersonating LumaBooth. The
    // middleware calls this when a sale completes; nothing else is
    // needed for a working integration.
    //
    //   POST /api/payment      {"status":"paid","transactionId":"abc"}
    //   POST /api/payment      {"amount":50}        (partial credit)
    //   POST /api/payment      {"status":"failed","message":"..."}
    //   GET  /api/payment?status=paid&transactionId=abc
    //
    // If PAYMENT_PUSH_SECRET is set, the caller must send the same value
    // in an X-Payment-Secret header (the endpoint is bound to 127.0.0.1,
    // so this is defence-in-depth rather than the primary control).
    if (pathname === '/api/payment') {
      const finish = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const handle = (payload) => {
        const secret = process.env.PAYMENT_PUSH_SECRET;
        if (secret && req.headers['x-payment-secret'] !== secret) {
          console.warn('[PayPush] rejected: bad or missing X-Payment-Secret');
          return finish(401, { success: false, error: 'unauthorized' });
        }
        const status = String(payload.status || '').toLowerCase();
        const amount = Number(payload.amount);
        if (status === 'paid' || status === 'success' || status === 'completed') {
          console.log(`[PayPush] ✓ payment complete (txn=${payload.transactionId || 'n/a'})`);
          noteBridgeSignal('paid', `Payment complete${payload.transactionId ? ` · txn ${payload.transactionId}` : ''}`);
          emitPaymentCredit({
            paidInFull: true,
            source: 'middleware-push',
            transactionId: payload.transactionId || null,
          });
        } else if (Number.isFinite(amount) && amount > 0) {
          console.log(`[PayPush] + partial credit ${amount}`);
          noteBridgeSignal('partial', `Partial credit ${amount}`);
          emitPaymentCredit({ amount });
        } else if (status) {
          console.warn(`[PayPush] payment ${status}: ${payload.message || ''}`);
          noteBridgeSignal('failed', payload.message || `Payment ${status}`);
          emitPaymentCredit({ error: payload.message || `Payment ${status}.` });
        } else {
          return finish(400, { success: false, error: 'send status or amount' });
        }
        return finish(200, { success: true });
      };

      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => {
          body += c;
          if (body.length > 1e6) req.destroy();
        });
        req.on('end', () => {
          let payload = {};
          try {
            payload = body ? JSON.parse(body) : {};
          } catch (_) {
            return finish(400, { success: false, error: 'invalid JSON' });
          }
          handle(payload);
        });
        return;
      }
      handle(Object.fromEntries(params.entries()));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ IsSuccessful: false, error: 'unknown endpoint' }));
  });

  paymentBridge.port = port;

  lumaApiServer.on('error', (err) => {
    paymentBridge.listening = false;
    if (err.code === 'EADDRINUSE') {
      paymentBridge.error =
        `Port ${port} is already in use — another program (the real LumaBooth/dslrBooth?) ` +
        'has it. Payment signals cannot reach this app until that program is closed.';
      console.error(`[LumaAPI] ✗ ${paymentBridge.error}`);
    } else {
      paymentBridge.error = err.message;
      console.error('[LumaAPI] server error:', err.message);
    }
    pushBridgeStatus();
  });

  lumaApiServer.listen(port, '127.0.0.1', () => {
    paymentBridge.listening = true;
    paymentBridge.error = null;
    pushBridgeStatus();
    console.log(
      `[LumaAPI] Impersonating LumaBooth API at http://127.0.0.1:${port}/api/start ` +
      '(payment signal from LumaBooth Middleware)',
    );
  });
}

app.on("before-quit", () => {
  try { stopInstaxPrintClicker(); } catch (_) { /* shutting down anyway */ }
});

app.on('will-quit', () => {
  try { pocketbaseServer.stopPocketBase(); } catch (_) { /* shutting down anyway */ }
  try { stopInstaxPrintClicker(); } catch (_) { /* shutting down anyway */ }
  try { lumaApiServer?.close(); } catch (_) { /* shutting down anyway */ }
});

process.on("exit", () => {
  try { stopInstaxPrintClicker(); } catch (_) { /* shutting down anyway */ }
});

// Drives the outbound middleware API (PULL mode). The renderer already
// calls this on every phase change from BillAcceptorView:
//   begin   → guest landed on the Payment screen; start a sale
//   consume → paid; session handed off to the camera
//   reset   → guest pressed Back / timed out; void the sale
// When PAYMENT_API_URL is unset this stays a no-op and the existing
// LumaBooth localhost:1500 path is unaffected.
ipcMain.handle('payment:session', async (_event, state) => {
  const phase = state && state.phase;
  console.log('[Main] payment:session:', JSON.stringify(state));

  if (!paymentMiddleware.isEnabled()) {
    return { success: true, mode: 'push-only' };
  }

  try {
    if (phase === 'begin') {
      return await paymentMiddleware.beginSession(
        { amount: state.required, templateId: state.templateId, kioskId: readBoothConfig().kioskId },
        emitPaymentCredit,
      );
    }
    if (phase === 'reset') return await paymentMiddleware.cancelSession('guest-cancelled');
    if (phase === 'consume') return { success: true };
  } catch (err) {
    console.error('[Main] payment:session failed:', err);
    return { success: false, error: err.message };
  }
  return { success: true };
});

// Save the print-ready sheet to the OS temp directory instead of the
// user's Pictures folder. The print sheet is just a transient artifact
// the printer needs — the canonical user-facing photos are the
// individual captures saved via `save-photo`. Putting print sheets in
// temp keeps the user's Pictures folder clean.
ipcMain.handle("save-temp-photo", async (event, { imageData, filename }) => {
  try {
    const os = require("os");
    const tempDir = path.join(os.tmpdir(), "nostalgia-photobooth-print");
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    const finalFilename = filename || `print_${Date.now()}.png`;
    const filePath = path.join(tempDir, finalFilename);
    if (!imageData) {
      return { success: false, error: "No image data provided" };
    }
    const base64Data = imageData.replace(/^data:image\/\w+;base64,/, "");
    const buffer = Buffer.from(base64Data, "base64");
    fs.writeFileSync(filePath, buffer);
    console.log("[Main] Print sheet saved to temp:", filePath);
    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Main] Error saving temp photo:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
});

ipcMain.handle("r2:status", async () => {
  return r2.pingR2();
});

ipcMain.handle("r2:upload", async (_event, payload) => {
  return r2.uploadToR2({
    imageDataUrl: payload?.imageData || payload?.imageDataUrl,
    folder: payload?.folder,
    publicId: payload?.publicId,
  });
});

ipcMain.handle("r2:upload-bytes", async (_event, payload) => {
  try {
    return await r2.uploadBuffer({
      body: r2.toNodeBuffer(payload?.bytes),
      contentType: payload?.contentType,
      folder: payload?.folder,
      publicId: payload?.publicId,
    });
  } catch (error) {
    console.error("[R2] upload-bytes failed:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});

// IPC Handlers
ipcMain.handle("save-photo", async (event, { imageData, filename }) => {
  try {
    console.log("[Main] Save photo request received");
    const picturesPath = app.getPath("pictures");
    console.log("[Main] Pictures directory:", picturesPath);

    const photosDir = path.join(picturesPath, "NostalgiaPhotobooth");
    console.log("[Main] Target photos directory:", photosDir);

    if (!fs.existsSync(photosDir)) {
      console.log("[Main] Creating photos directory...");
      fs.mkdirSync(photosDir, { recursive: true });
      console.log("[Main] Photos directory created");
    } else {
      console.log("[Main] Photos directory already exists");
    }

    const finalFilename = filename || `nostalgia_${Date.now()}.png`;
    // `filename` may now carry a session sub-path
    // ("08-06-26/Session 2/photo-1.jpg"), so resolve it and confirm the
    // result really is inside the photos folder before creating anything.
    const filePath = path.resolve(photosDir, finalFilename);
    if (filePath !== photosDir && !filePath.startsWith(photosDir + path.sep)) {
      console.error(
        "[Main] Rejected filename outside the photos folder:",
        finalFilename,
      );
      return { success: false, error: "Invalid filename" };
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    console.log("[Main] Saving file to:", filePath);

    if (!imageData) {
      console.error("[Main] No image data provided");
      return { success: false, error: "No image data provided" };
    }

    const base64Data = imageData.replace(/^data:image\/\w+;base64,/, "");
    console.log("[Main] Base64 data length:", base64Data.length);

    const buffer = Buffer.from(base64Data, "base64");
    console.log("[Main] Buffer created, size:", buffer.length, "bytes");

    fs.writeFileSync(filePath, buffer);
    console.log("[Main] File written successfully");

    // Verify file exists
    if (fs.existsSync(filePath)) {
      const stats = fs.statSync(filePath);
      console.log("[Main] File verified, size:", stats.size, "bytes");
    } else {
      console.error("[Main] File was not created!");
    }

    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Main] Error saving photo:", error);
    console.error("[Main] Error stack:", error.stack);
    return { success: false, error: error.message };
  }
});

// ── Title screen background (image or video) ───────────────────────────────
// Stored on disk (userData), NOT localStorage — a video background can
// easily be tens of MB as base64, which blows past localStorage's ~5-10MB
// quota and silently fails. Only one background file exists at a time; any
// previous file is removed before writing the new one.
// Backgrounds are stored per "slot" so each screen can have its own.
//   title   -> the Home/title screen
//   payment -> the Payment screen
// Unknown slots fall back to title so older callers keep working.
function backgroundDir(slot) {
  const allowed = new Set([
    "title",
    "payment",
    "templates",
    "camera",
    "polaroid",
    "printing",
    "qr",
    "polaroid-title",
    "polaroidTemplates",
    "polaroidPayment",
    "polaroidChoose",
    "polaroidPrinting",
    "polaroidQr",
  ]);
  const safe = allowed.has(slot) ? slot : "title";
  return path.join(app.getPath("userData"), `${safe}-background`);
}

function titleBackgroundDir() {
  return backgroundDir("title");
}

ipcMain.handle("save-title-background", async (event, { dataUrl }) => {
  try {
    const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || "");
    if (!match) {
      return { success: false, error: "Invalid data URL" };
    }
    const [, mime, base64Data] = match;
    const assetsDir = titleBackgroundDir();
    if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
    for (const f of fs.readdirSync(assetsDir)) fs.unlinkSync(path.join(assetsDir, f));
    const ext = mime.split("/")[1] || "bin";
    const filePath = path.join(assetsDir, `background.${ext}`);
    fs.writeFileSync(filePath, Buffer.from(base64Data, "base64"));
    console.log("[Main] Title background saved:", filePath);
    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Main] Error saving title background:", error);
    return { success: false, error: error.message };
  }
});

// Raw-bytes variant of save-title-background: avoids building a base64
// data URL (~33% larger) in the renderer for what can be a multi-MB MP4.
ipcMain.handle("save-title-background-bytes", async (event, { bytes, mime, slot }) => {
  try {
    if (!bytes || !mime) return { success: false, error: "Missing bytes or mime" };
    const assetsDir = backgroundDir(slot);
    if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
    for (const f of fs.readdirSync(assetsDir)) fs.unlinkSync(path.join(assetsDir, f));
    const ext = (mime.split("/")[1] || "bin").split(";")[0];
    const filePath = path.join(assetsDir, `background.${ext}`);
    fs.writeFileSync(filePath, Buffer.from(bytes));
    console.log(`[Main] ${slot || "title"} background saved (${bytes.length} bytes):`, filePath);
    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Main] Error saving title background bytes:", error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle("get-title-background", async (event, arg) => {
  const empty = { success: true, bytes: null, mime: null, mediaType: null };
  try {
    const assetsDir = backgroundDir(arg && arg.slot);
    if (!fs.existsSync(assetsDir)) return empty;
    const files = fs.readdirSync(assetsDir);
    if (files.length === 0) return empty;
    const filePath = path.join(assetsDir, files[0]);
    const buffer = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase().slice(1);
    const videoExts = ["mp4", "webm", "ogg", "mov", "m4v"];
    const mediaType = videoExts.includes(ext) ? "video" : "image";
    const mime =
      mediaType === "video"
        ? `video/${ext === "mov" ? "mp4" : ext}`
        : `image/${ext === "jpg" ? "jpeg" : ext}`;
    // Raw bytes, NOT a data URL — the renderer wraps these in a Blob and
    // uses an object URL. media-src in the CSP allows blob: but not
    // data:, and Chromium won't play a large data-URL video regardless.
    return { success: true, bytes: buffer, mime, mediaType };
  } catch (error) {
    console.error("[Main] Error reading title background:", error);
    return { success: false, error: error.message, bytes: null, mime: null, mediaType: null };
  }
});

function packagedBackgroundFile(slot) {
  const name =
    slot === "payment"
      ? "default-payment-background.mp4"
      : "default-title-background.mp4";
  const candidates = [
    path.join(process.resourcesPath || "", "backgrounds", name),
    path.join(process.resourcesPath || "", "app.asar.unpacked", "dist", "backgrounds", name),
    path.join(app.getAppPath(), "dist", "backgrounds", name),
    path.join(__dirname, "..", "dist", "backgrounds", name),
    path.join(__dirname, "..", "public", "backgrounds", name),
  ];
  return candidates.find((p) => {
    try {
      return p && fs.existsSync(p);
    } catch {
      return false;
    }
  }) || null;
}

ipcMain.handle("get-packaged-background", async (_event, arg) => {
  const empty = { success: true, bytes: null, mime: null, mediaType: null };
  try {
    const filePath = packagedBackgroundFile(arg && arg.slot);
    if (!filePath) return empty;
    const buffer = fs.readFileSync(filePath);
    console.log(`[Main] Packaged ${arg && arg.slot} background: ${filePath} (${buffer.length} bytes)`);
    return { success: true, bytes: buffer, mime: "video/mp4", mediaType: "video" };
  } catch (error) {
    console.error("[Main] Error reading packaged background:", error);
    return { success: false, error: error.message, bytes: null, mime: null, mediaType: null };
  }
});

ipcMain.handle("clear-title-background", async (event, arg) => {
  try {
    const assetsDir = backgroundDir(arg && arg.slot);
    if (fs.existsSync(assetsDir)) {
      for (const f of fs.readdirSync(assetsDir)) fs.unlinkSync(path.join(assetsDir, f));
    }
    return { success: true };
  } catch (error) {
    console.error("[Main] Error clearing title background:", error);
    return { success: false, error: error.message };
  }
});

// ── Filter overlay media (PNG / JPEG / MOV per camera filter) ───────────────
// Same reason as title backgrounds: a MOV can be tens of MB as base64 and
// must not go through localStorage. One file per filter id, replaced on
// upload. Blob URLs are built in the renderer from the raw bytes.
function filterOverlayMediaDir() {
  return path.join(app.getPath("userData"), "filter-overlays");
}

function safeFilterOverlayId(id) {
  return String(id || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "filter";
}

function overlayExtFromMimeOrName(mime, filename) {
  if (filename) {
    const ext = path.extname(filename).toLowerCase().replace(".", "");
    if (ext) return ext === "jpeg" ? "jpg" : ext;
  }
  const raw = String(mime || "")
    .split("/")[1]
    ?.split(";")[0]
    ?.toLowerCase() || "bin";
  if (raw === "jpeg") return "jpg";
  if (raw === "quicktime") return "mov";
  if (raw === "x-m4v") return "m4v";
  return raw;
}

function overlayMimeFromExt(ext) {
  const e = String(ext || "").toLowerCase();
  if (e === "png") return "image/png";
  if (e === "jpg" || e === "jpeg") return "image/jpeg";
  if (e === "webp") return "image/webp";
  if (e === "gif") return "image/gif";
  if (e === "webm") return "video/webm";
  if (e === "mov" || e === "mp4" || e === "m4v") return "video/mp4";
  return "application/octet-stream";
}

function overlayMediaTypeFromExt(ext) {
  const e = String(ext || "").toLowerCase();
  return ["mp4", "webm", "ogg", "ogv", "mov", "m4v"].includes(e) ? "video" : "image";
}

function overlayNamesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir);
}

/** Legacy single file: `filterId.ext`, not `filterId__overlayId.ext`. */
function legacyOverlayFiles(dir, filterId) {
  const fid = safeFilterOverlayId(filterId);
  return overlayNamesIn(dir).filter(
    (name) => name.startsWith(`${fid}.`) && !name.startsWith(`${fid}__`),
  );
}

function overlayFilesForId(dir, filterId, overlayId) {
  const prefix = `${safeFilterOverlayId(filterId)}__${safeFilterOverlayId(overlayId)}.`;
  return overlayNamesIn(dir).filter((name) => name.startsWith(prefix));
}

function allOverlayFilesForFilter(dir, filterId) {
  const fid = safeFilterOverlayId(filterId);
  return overlayNamesIn(dir).filter(
    (name) => name.startsWith(`${fid}.`) || name.startsWith(`${fid}__`),
  );
}

ipcMain.handle("save-filter-overlay-media", async (_event, { filterId, overlayId, bytes, mime, filename }) => {
  try {
    if (!filterId || !bytes) return { success: false, error: "Missing filterId or bytes" };
    const dir = filterOverlayMediaDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const replace = overlayId
      ? overlayFilesForId(dir, filterId, overlayId)
      : allOverlayFilesForFilter(dir, filterId);
    for (const name of replace) fs.unlinkSync(path.join(dir, name));
    if (overlayId === "main") {
      for (const name of legacyOverlayFiles(dir, filterId)) {
        fs.unlinkSync(path.join(dir, name));
      }
    }
    let ext = overlayExtFromMimeOrName(mime, filename);
    let buf = r2.toNodeBuffer(bytes);
    if (["mov", "qt", "mp4", "m4v"].includes(ext) || /quicktime|mp4|m4v/i.test(String(mime || ""))) {
      buf = normalizeQuicktimeToMp4(buf);
      if (ext !== "webm") ext = "mp4";
    }
    const base = overlayId
      ? `${safeFilterOverlayId(filterId)}__${safeFilterOverlayId(overlayId)}`
      : safeFilterOverlayId(filterId);
    const filePath = path.join(dir, `${base}.${ext}`);
    fs.writeFileSync(filePath, buf);
    console.log(`[Main] Filter overlay media saved (${buf.length} bytes):`, filePath);
    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Main] Error saving filter overlay media:", error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle("get-filter-overlay-media", async (_event, { filterId, overlayId }) => {
  const empty = { success: true, bytes: null, mime: null, mediaType: null, filename: null };
  try {
    if (!filterId) return empty;
    const dir = filterOverlayMediaDir();
    let files = overlayId ? overlayFilesForId(dir, filterId, overlayId) : legacyOverlayFiles(dir, filterId);
    if (overlayId === "main" && files.length === 0) files = legacyOverlayFiles(dir, filterId);
    if (files.length === 0) return empty;
    const filePath = path.join(dir, files[0]);
    const buffer = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase().slice(1);
    const mediaType = overlayMediaTypeFromExt(ext);
    const bytes =
      mediaType === "video" && ext !== "webm"
        ? normalizeQuicktimeToMp4(buffer)
        : buffer;
    const mime =
      mediaType === "video" && ext !== "webm"
        ? "video/mp4"
        : overlayMimeFromExt(ext);
    return { success: true, bytes, mime, mediaType, filename: files[0] };
  } catch (error) {
    console.error("[Main] Error reading filter overlay media:", error);
    return { success: false, error: error.message, bytes: null, mime: null, mediaType: null, filename: null };
  }
});

ipcMain.handle("clear-filter-overlay-media", async (_event, { filterId, overlayId }) => {
  try {
    if (!filterId) return { success: true };
    const dir = filterOverlayMediaDir();
    const files = overlayId
      ? [
          ...overlayFilesForId(dir, filterId, overlayId),
          ...(overlayId === "main" ? legacyOverlayFiles(dir, filterId) : []),
        ]
      : allOverlayFilesForFilter(dir, filterId);
    for (const name of files) fs.unlinkSync(path.join(dir, name));
    return { success: true };
  } catch (error) {
    console.error("[Main] Error clearing filter overlay media:", error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle("get-photos-directory", async () => {
  const photosDir = path.join(app.getPath("pictures"), "NostalgiaPhotobooth");
  if (!fs.existsSync(photosDir)) {
    fs.mkdirSync(photosDir, { recursive: true });
  }
  return photosDir;
});

// ── Booth configuration (runtime, NOT build-time) ───────────────────────────
// The kiosk id and PocketBase URL used to come from VITE_* env vars, which
// Vite inlines at BUILD time. With one booth that was invisible; with a fleet
// it is fatal — every booth compiled from the same build reports the same
// kiosk_id, so all their sales collapse into one indistinguishable bucket,
// and giving each booth its own identity would mean a separate build per
// booth (and 20 rebuilds for every bug fix).
//
// So the identity lives in a plain JSON file next to the app's other state.
// Set it once per machine, from Admin -> Settings, and it survives updates
// because userData is not touched by a reinstall.
function boothConfigFile() {
  return path.join(app.getPath("userData"), "booth-config.json");
}

function readBoothConfig() {
  try {
    const file = boothConfigFile();
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch (error) {
    console.error("[Booth] Could not read booth-config.json:", error);
    return {};
  }
}

ipcMain.handle("device:get-fingerprint", async () => {
  try {
    return { success: true, fingerprint: readDeviceFingerprint() };
  } catch (error) {
    console.error("[Device] Could not read device fingerprint:", error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle("booth:get-config", async () => {
  const cfg = readBoothConfig();
  // Env vars still win when present, so an operator can override a machine
  // from a launcher script without editing the file.
  const kioskId = (process.env.KIOSK_ID || cfg.kioskId || "").trim();
  const pocketBaseUrl = (process.env.POCKETBASE_URL || cfg.pocketBaseUrl || "").trim();
  const screenOrientation = cfg.screenOrientation === "portrait" ? "portrait" : "landscape";
  const firebaseBoothId = String(cfg.firebaseBoothId || "").trim();
  const firebaseBoothToken = String(cfg.firebaseBoothToken || "").trim();
  const boothName = String(cfg.boothName || "").trim();
  console.log(
    `[Booth] kioskId="${kioskId || "(unset)"}" pocketBaseUrl="${pocketBaseUrl || "(unset)"}" orientation="${screenOrientation}" firebaseBoothId="${firebaseBoothId || "(unset)"}"`,
  );
  return {
    success: true,
    kioskId,
    pocketBaseUrl,
    screenOrientation,
    firebaseBoothId,
    firebaseBoothToken,
    boothName,
  };
});

ipcMain.handle("booth:set-config", async (event, patch) => {
  try {
    const file = boothConfigFile();
    const next = { ...readBoothConfig() };
    if (typeof patch?.kioskId === "string") next.kioskId = patch.kioskId.trim();
    if (typeof patch?.pocketBaseUrl === "string") {
      next.pocketBaseUrl = patch.pocketBaseUrl.trim().replace(/\/+$/, "");
    }
    if (patch?.screenOrientation === "portrait" || patch?.screenOrientation === "landscape") {
      next.screenOrientation = patch.screenOrientation;
    }
    if (typeof patch?.firebaseBoothId === "string") {
      next.firebaseBoothId = patch.firebaseBoothId.trim();
    }
    if (typeof patch?.firebaseBoothToken === "string") {
      next.firebaseBoothToken = patch.firebaseBoothToken.trim();
    }
    if (typeof patch?.boothName === "string") {
      next.boothName = patch.boothName.trim();
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, file);
    console.log("[Booth] Saved booth config");
    return { success: true, ...next };
  } catch (error) {
    console.error("[Booth] Could not write booth-config.json:", error);
    return { success: false, error: error.message };
  }
});

// ── Template persistence ────────────────────────────────────────────────────
// Templates used to live in localStorage. They cannot: an imported template
// carries its frame artwork AND both thumbnails as base64 data URLs, so one
// template is often several hundred KB, and localStorage is capped at ~5MB
// per origin. The cap is reached quickly (the recent-strips list alone holds
// up to 200 preview JPEGs), and once it is, every `setItem` throws
// QuotaExceededError — so newly added templates were silently never written
// and vanished on the next restart.
//
// Disk has no such ceiling. This is the same treatment the title/payment
// backgrounds already get, and for the same reason.
function templatesFile() {
  return path.join(app.getPath("userData"), "templates.json");
}

/**
 * Crash-safe JSON write. Write a sibling .tmp, then replace the real
 * file. On Windows `rename` often fails with EPERM/EEXIST when the
 * destination already exists or is briefly locked, so fall back to
 * copy-over + unlink — otherwise layout saves look successful in the
 * UI and then vanish on the next launch.
 */
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.copyFileSync(tmp, file);
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* leftover .tmp is harmless */
    }
    if (error) {
      console.warn("[Templates] rename-over failed, copied instead:", error.message);
    }
  }
}

ipcMain.handle("templates:load", async () => {
  try {
    const file = templatesFile();
    if (!fs.existsSync(file)) return { success: true, data: null };
    const raw = fs.readFileSync(file, "utf8");
    return { success: true, data: JSON.parse(raw) };
  } catch (error) {
    console.error("[Templates] Could not read templates.json:", error);
    return { success: false, error: error.message, data: null };
  }
});

ipcMain.handle("templates:save", async (event, data) => {
  try {
    const file = templatesFile();
    writeJsonAtomic(file, data);
    const count = Array.isArray(data?.customTemplates)
      ? data.customTemplates.length
      : 0;
    console.log(`[Templates] Saved ${count} custom template(s) to disk`);
    return { success: true, path: file };
  } catch (error) {
    console.error("[Templates] Could not write templates.json:", error);
    return { success: false, error: error.message };
  }
});

// ── Session folders ─────────────────────────────────────────────────────────
// Captures are filed by day and sitting. When a gallery event is launched,
// they nest under that event so staff can browse by night:
//
//   NostalgiaPhotobooth/
//     Events/
//       Wedding May/
//         08-06-26/
//           Session 1/   strip.png · photo-1.jpg · …
//     08-06-26/          ← no launched event (legacy / open booth)
//       Session 1/
//
// Numbering lives in MAIN rather than the renderer: this is the only process
// that can see what is already on disk, so a restart mid-event continues from
// the right number instead of overwriting Session 1.
function sessionDateFolder(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getFullYear() % 100)}`;
}

function sanitizeEventFolderName(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 60);
  return cleaned || "Event";
}

ipcMain.handle("session:begin", async (_event, opts = {}) => {
  try {
    const photosDir = path.join(app.getPath("pictures"), "NostalgiaPhotobooth");
    const dateRel = sessionDateFolder();
    const eventName = sanitizeEventFolderName(opts?.eventName || "");
    const useEvent = !!(opts?.eventName && String(opts.eventName).trim());
    const parentRel = useEvent
      ? path.join("Events", eventName, dateRel)
      : dateRel;
    const parentDir = path.join(photosDir, parentRel);
    fs.mkdirSync(parentDir, { recursive: true });

    let highest = 0;
    for (const name of fs.readdirSync(parentDir)) {
      const m = /^Session (\d+)$/.exec(name);
      if (m) highest = Math.max(highest, parseInt(m[1], 10));
    }

    const folder = path
      .join(parentRel, `Session ${highest + 1}`)
      .replace(/\\/g, "/");
    fs.mkdirSync(path.join(photosDir, folder), { recursive: true });
    console.log("[Session] Started:", folder);
    return { success: true, folder, path: path.join(photosDir, folder) };
  } catch (error) {
    console.error("[Session] Could not create session folder:", error);
    return { success: false, error: error.message, folder: null };
  }
});

// Raw-bytes save for the session GIF — the renderer builds it as a
// Uint8Array and there is no reason to pay a ~33% base64 tax to hand it over.
ipcMain.handle("save-session-bytes", async (event, { bytes, filename }) => {
  try {
    if (!bytes || !filename) {
      return { success: false, error: "Missing bytes or filename" };
    }
    const photosDir = path.join(app.getPath("pictures"), "NostalgiaPhotobooth");
    const filePath = path.resolve(photosDir, filename);
    if (!filePath.startsWith(photosDir + path.sep)) {
      return { success: false, error: "Invalid filename" };
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const buffer = r2.toNodeBuffer(bytes);
    if (!buffer.length) {
      return { success: false, error: "Decoded 0 bytes" };
    }
    fs.writeFileSync(filePath, buffer);
    console.log(`[Session] Wrote ${filename} (${buffer.length} bytes)`);
    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Session] Error saving bytes:", error);
    return { success: false, error: error.message };
  }
});

// Highlight clips live under Videos/NostalgiaPhotobooth so they are
// not mixed into the Pictures photo dumps.
function highlightVideosDir() {
  const candidates = [];
  try {
    candidates.push(path.join(app.getPath("videos"), "NostalgiaPhotobooth"));
  } catch (err) {
    console.warn("[Highlight] Videos path unavailable:", err.message);
  }
  candidates.push(
    path.join(app.getPath("pictures"), "NostalgiaPhotobooth", "videos"),
  );
  try {
    candidates.push(path.join(app.getPath("userData"), "videos"));
  } catch (_) {
    /* ignore */
  }
  let lastError = null;
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("Could not create a videos folder");
}

ipcMain.handle("save-highlight-video", async (_event, { bytes, filename }) => {
  try {
    if (!bytes || !filename) {
      return { success: false, error: "Missing bytes or filename" };
    }
    const videosDir = highlightVideosDir();
    const safeRel = String(filename).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!safeRel || safeRel.includes("..")) {
      return { success: false, error: "Invalid filename" };
    }
    const filePath = path.resolve(videosDir, safeRel);
    if (!filePath.startsWith(videosDir + path.sep)) {
      return { success: false, error: "Invalid filename" };
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const buffer = r2.toNodeBuffer(bytes);
    if (!buffer.length) {
      return { success: false, error: "Decoded 0 bytes" };
    }
    fs.writeFileSync(filePath, buffer);
    console.log(`[Highlight] Saved local video: ${filePath} (${buffer.length} bytes)`);
    return { success: true, path: filePath };
  } catch (error) {
    console.error("[Highlight] Error saving local video:", error);
    return { success: false, error: error.message };
  }
});

/** Prefer folder date (MM-DD-YY) over per-file statSync — gallery open was
 *  freezing booths by stat'ing every image under Events/. */
function createdFromPhotoRel(rel) {
  const m = /(\d{2})-(\d{2})-(\d{2})(?:\/|\\)Session\s+\d+/i.exec(rel);
  if (m) {
    const mm = Number(m[1]);
    const dd = Number(m[2]);
    const yy = Number(m[3]);
    const year = yy < 70 ? 2000 + yy : 1900 + yy;
    const t = new Date(year, mm - 1, dd).getTime();
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

ipcMain.handle("list-saved-photos", async () => {
  const started = Date.now();
  try {
    const photosDir = path.join(app.getPath("pictures"), "NostalgiaPhotobooth");
    if (!fs.existsSync(photosDir)) {
      return [];
    }

    // Photos live in Events/<name>/<MM-DD-YY>/Session N/ — walk the tree.
    // Skip birthtime statSync (was blocking the UI thread on large libraries).
    const files = [];
    const walk = (dir, prefix) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(abs, rel);
        } else if (/\.(png|jpg|jpeg)$/i.test(entry.name)) {
          files.push({
            name: rel,
            path: abs,
            created: createdFromPhotoRel(rel),
          });
        }
      }
    };
    walk(photosDir, "");

    const sorted = files.sort((a, b) => b.created - a.created);
    const ms = Date.now() - started;
    if (ms >= 3000) {
      console.error(
        `[Gallery] list-saved-photos lagged ${ms}ms (${sorted.length} files)`,
      );
    } else if (ms >= 1500) {
      console.warn(
        `[Gallery] list-saved-photos slow ${ms}ms (${sorted.length} files)`,
      );
    }
    return sorted;
  } catch (error) {
    console.error("Error listing photos:", error);
    return [];
  }
});

ipcMain.handle("read-photo", async (event, filePath) => {
  try {
    const buffer = fs.readFileSync(filePath);
    const base64 = buffer.toString("base64");
    const ext = path.extname(filePath).toLowerCase().slice(1);
    const mime =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "png"
          ? "image/png"
          : ext === "gif"
            ? "image/gif"
            : ext === "webp"
              ? "image/webp"
              : `image/${ext || "jpeg"}`;
    return `data:${mime};base64,${base64}`;
  } catch (error) {
    console.error("Error reading photo:", error);
    return null;
  }
});

/** Small JPEG thumb for gallery grid — never ship full strip.png base64. */
ipcMain.handle("read-photo-thumb", async (_event, filePath, maxDim = 480) => {
  const started = Date.now();
  try {
    const dim = Math.max(64, Math.min(1200, Number(maxDim) || 480));
    const img = nativeImage.createFromPath(filePath);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const longest = Math.max(width, height) || 1;
    const scale = Math.min(1, dim / longest);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const resized = scale < 1 ? img.resize({ width: w, height: h, quality: "better" }) : img;
    const jpeg = resized.toJPEG(72);
    const ms = Date.now() - started;
    if (ms >= 2000) {
      console.warn(
        `[Gallery] read-photo-thumb lagged ${ms}ms: ${path.basename(String(filePath || ""))}`,
      );
    }
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch (error) {
    console.error("Error reading photo thumb:", error);
    return null;
  }
});

function photosRoot() {
  return path.join(app.getPath("pictures"), "NostalgiaPhotobooth");
}

function resolveUnderPhotos(relOrAbs) {
  const root = photosRoot();
  const filePath = path.isAbsolute(relOrAbs)
    ? path.resolve(relOrAbs)
    : path.resolve(root, relOrAbs);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) return null;
  return { root, filePath };
}

function mimeForExt(ext) {
  const e = String(ext || "").toLowerCase().replace(/^\./, "");
  if (e === "png") return "image/png";
  if (e === "jpg" || e === "jpeg") return "image/jpeg";
  if (e === "gif") return "image/gif";
  if (e === "webp") return "image/webp";
  if (e === "mp4" || e === "m4v" || e === "mov") return "video/mp4";
  if (e === "webm") return "video/webm";
  return "application/octet-stream";
}

ipcMain.handle("list-local-sessions", async () => {
  try {
    const photosDir = path.join(app.getPath("pictures"), "NostalgiaPhotobooth");
    if (!fs.existsSync(photosDir)) return [];

    const sessions = [];
    const walk = (dir, prefix) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const sessionJson = path.join(dir, "session.json");
      if (prefix && fs.existsSync(sessionJson)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(sessionJson, "utf8")) || {};
          const sessionId = String(parsed.sessionId || "").trim();
          if (sessionId) {
            sessions.push({
              sessionId,
              folder: prefix.replace(/\\/g, "/"),
              createdAt: Number(parsed.createdAt) || createdFromPhotoRel(prefix) || 0,
              eventId: String(parsed.eventId || "").trim(),
              eventName: String(parsed.eventName || "").trim(),
              boothMode: String(parsed.boothMode || "").trim(),
              email: String(parsed.email || "").trim().toLowerCase(),
            });
          }
        } catch (error) {
          console.warn("[Session] Could not read", sessionJson, error.message);
        }
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const abs = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        walk(abs, rel);
      }
    };
    walk(photosDir, "");
    return sessions;
  } catch (error) {
    console.error("[Session] list-local-sessions failed:", error);
    return [];
  }
});

ipcMain.handle("list-session-files", async (_event, folder) => {
  try {
    const resolved = resolveUnderPhotos(folder || "");
    if (!resolved) return [];
    if (!fs.existsSync(resolved.filePath) || !fs.statSync(resolved.filePath).isDirectory()) {
      return [];
    }
    return fs.readdirSync(resolved.filePath).map((name) => ({
      name,
      path: path.join(resolved.filePath, name),
    }));
  } catch (error) {
    console.error("[Session] list-session-files failed:", error);
    return [];
  }
});

ipcMain.handle("read-session-file", async (_event, relOrAbs) => {
  try {
    const resolved = resolveUnderPhotos(relOrAbs || "");
    if (!resolved || !fs.existsSync(resolved.filePath)) {
      return { success: false, error: "File not found", bytes: null, mime: null };
    }
    const buffer = fs.readFileSync(resolved.filePath);
    const mime = mimeForExt(path.extname(resolved.filePath));
    return { success: true, bytes: buffer, mime, path: resolved.filePath };
  } catch (error) {
    console.error("[Session] read-session-file failed:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
      bytes: null,
      mime: null,
    };
  }
});

ipcMain.handle("delete-photo", async (event, filePath) => {
  try {
    fs.unlinkSync(filePath);
    return { success: true };
  } catch (error) {
    console.error("Error deleting photo:", error);
    return { success: false, error: error.message };
  }
});

// ── Printer IPC handlers ────────────────────────────────────────────────────

/** Return all printers visible to the OS. */
ipcMain.handle('get-printers', async () => {
  try {
    const printers = await mainWindow.webContents.getPrintersAsync();
    return { success: true, printers };
  } catch (error) {
    console.error('[Main] get-printers error:', error);
    return { success: false, printers: [], error: error.message };
  }
});

/**
 * Print the saved composite image to a printer.
 * @param {object} opts
 * @param {string}  opts.filePath      - Absolute path to the PNG file.
 * @param {string}  [opts.printerName] - Specific printer name; empty = OS default.
 * @param {number}  [opts.copies=1]    - Number of copies.
 * @param {string}  [opts.paperLayout] - 'portrait' | 'landscape'
 * @param {string}  [opts.cutMode]     - 'standard' | 'dnp-2-inch-cut'
 */
// `paperSize` is the template's PaperSize (e.g. '6x8-portrait'). It used
// to be dropped here, and the script below then force-selected a 4x6
// driver form on EVERY job — so a correctly composed 1800x2400 sheet was
// stretched onto 4x6 media. That is why "everything came out 4x6 even
// when it was set to 6x8".
/** Click Save on the Microsoft Print to PDF dialog while it stays behind the booth. */
function armPdfSaveClick(printerName) {
  if (!/print to pdf/i.test(String(printerName || ""))) return;
  const { spawn } = require("child_process");
  const scriptDirs = [
    path.join(__dirname, "..", "scripts"),
    path.join(process.resourcesPath || "", "scripts"),
  ];
  const ps1 = scriptDirs
    .map((dir) => path.join(dir, "save-print-pdf.ps1"))
    .find((p) => fs.existsSync(p));
  if (ps1) {
    console.log("[Main] Save Print Output As stays behind the booth and is saved in place");
    const ps = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    ps.unref();
  }
}

ipcMain.handle('print-photo', async (event, { filePath, printerName, copies = 1, paperLayout = 'portrait', cutMode = 'standard', paperSize = '' }) => {
  const os = require('os');
  const { exec } = require('child_process');

  if (!fs.existsSync(filePath)) {
    return { success: false, error: `File not found: ${filePath}` };
  }

  // Resolve printer — find first real (non-virtual) printer if none configured
  const VIRTUAL_PRINTERS = [
    'Microsoft Print to PDF', 'Microsoft XPS Document Writer',
    'Fax', 'OneNote', 'Send To OneNote', 'Adobe PDF',
  ];

  let targetPrinter = (printerName || '').trim();
  if (!targetPrinter) {
    try {
      const allPrinters = await mainWindow.webContents.getPrintersAsync();
      const real = allPrinters.filter(
        p => !VIRTUAL_PRINTERS.some(v => p.name.includes(v))
      );
      const def = real.find(p => p.isDefault) || real[0];
      targetPrinter = def?.name || '';
      if (targetPrinter) console.log(`[Main] Auto-selected printer: "${targetPrinter}"`);
    } catch (e) {
      console.warn('[Main] Could not enumerate printers:', e.message);
    }
  }

  if (!targetPrinter) {
    return {
      success: false,
      error: 'No printer found. Please connect a printer and configure it in Settings → Printer.',
    };
  }

  // Use .NET System.Drawing via PowerShell — sends proper raster GDI data that
  // dye-sub drivers (like DNP) understand, unlike Chromium's EMF/PDF output.
  const isLandscape = paperLayout === 'landscape';
  const safePath    = filePath.replace(/'/g, "''");
  const safePrinter = targetPrinter.replace(/'/g, "''");
  const safeCutMode = String(cutMode || 'standard').replace(/'/g, "''");
  // Only the media family matters to the driver form name, not the
  // orientation (that is handled by $wantLandscape).
  const paperKey = String(paperSize || '');
  const paperFamily = paperKey.startsWith('a3')
    ? 'a3'
    : paperKey.startsWith('6x8') ? '6x8' : '4x6';
  const copiesVal   = Math.max(1, Math.min(10, copies || 1));
  const isPdfPrinter = /print to pdf/i.test(targetPrinter);
  let pdfFileLine = "";
  if (isPdfPrinter) {
    const pdfDir = path.join(os.homedir(), "Pictures", "Nostalgia Photobooth", "PDF");
    fs.mkdirSync(pdfDir, { recursive: true });
    const pdfPath = path.join(pdfDir, `nostalgia_${Date.now()}.pdf`).replace(/'/g, "''");
    pdfFileLine = `
$pd.PrinterSettings.PrintToFile = $true
$pd.PrinterSettings.PrintFileName = '${pdfPath}'
Write-Output 'PDF_FILE=${pdfPath}'`;
  }

  const psScript = `
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile('${safePath}')
$pd  = New-Object System.Drawing.Printing.PrintDocument
$pd.PrinterSettings.PrinterName = '${safePrinter}'
$pd.PrinterSettings.Copies      = ${copiesVal}${pdfFileLine}
$wantLandscape = $${isLandscape ? 'true' : 'false'}
$pd.DefaultPageSettings.Margins   = New-Object System.Drawing.Printing.Margins(0,0,0,0)
$pd.OriginAtMargins = $false

# Dump every paper size the driver exposes — essential for debugging
# when DNP paper names vary across driver versions (e.g. "PC (2x6)*2"
# vs "(2x6)" vs "2x6*2"). Logs are returned via stdout.
Write-Output 'AVAILABLE_PAPER_SIZES:'
$pd.PrinterSettings.PaperSizes | ForEach-Object { Write-Output ("  - " + $_.PaperName) }
Write-Output ("IMAGE=$($img.Width)x$($img.Height)")

$cutMode = '${safeCutMode}'
$paperFamily = '${paperFamily}'
$paperSelected = $false

# Paper preference order depends on cut mode AND orientation. On the
# DS-RX1 the "PR (…)" sizes are PORTRAIT-oriented (dimensions listed
# tall, e.g. "PR (4x6)" = 4" wide × 6" tall) and the plain "(…)"
# sizes are LANDSCAPE (e.g. "(6x4)" = 6" wide × 4" tall).
#
# Do NOT set Landscape until AFTER a paper size is chosen. Setting
# Landscape=$true and then picking "(6x4)" / "(8x6)" — papers whose
# native Width>Height is already landscape — flips PageBounds to
# portrait. DrawImage then STRETCHES the landscape composite onto
# that portrait rect (circles become tall ovals). That is the
# 4×6 / 6×8 landscape print distortion.
if ($paperFamily -eq 'a3') {
    # Newspaper sheets go to an A3 printer (inkjet/laser), whose form
    # names vary by vendor ("A3", "A3 297 x 420 mm", …). Match by kind
    # first, then by name, skipping A3+ / Extra / Transverse forms.
    $preferredPaperNames = @()
    $paper = $pd.PrinterSettings.PaperSizes |
        Where-Object { $_.Kind -eq [System.Drawing.Printing.PaperKind]::A3 } |
        Select-Object -First 1
    if (-not $paper) {
        $paper = $pd.PrinterSettings.PaperSizes |
            Where-Object { $_.PaperName -match '(^|[^A-Za-z0-9])A3([^A-Za-z0-9+]|$)' -and $_.PaperName -notmatch 'Extra|Plus|Super|Transverse|Rotated' } |
            Select-Object -First 1
    }
    if ($paper) {
        $pd.DefaultPageSettings.PaperSize = $paper
        Write-Output "PAPER_SIZE=$($paper.PaperName) WH=$($paper.Width)x$($paper.Height)"
        $paperSelected = $true
    }
} elseif ($paperFamily -eq '6x8') {
    if ($wantLandscape) {
        $preferredPaperNames = @(
            '(8x6)', '8x6', 'PC (8x6)', 'PC(8x6)', 'PR (8x6)', 'PR(8x6)',
            '(6x8)', '6x8', 'PC (6x8)', 'PC(6x8)', 'PR (6x8)', 'PR(6x8)'
        )
    } else {
        $preferredPaperNames = @(
            '(6x8)', '6x8', 'PC (6x8)', 'PC(6x8)', 'PR (6x8)', 'PR(6x8)',
            '(8x6)', '8x6', 'PC (8x6)', 'PC(8x6)', 'PR (8x6)', 'PR(8x6)'
        )
    }
} elseif ($cutMode -eq 'dnp-2-inch-cut') {
    $preferredPaperNames = @(
        'PR (4x6)', 'PR(4x6)', 'PR (6x4)', 'PR(6x4)',
        # Fallback if the PR size isn't present in this driver build.
        'PC (4x6)', 'PC(4x6)', '(4x6)', '4x6',
        'PC (6x4)', 'PC(6x4)', '(6x4)', '6x4'
    )
} elseif ($wantLandscape) {
    $preferredPaperNames = @(
        'PC (6x4)', 'PC(6x4)', '(6x4)', '6x4',
        'PR (6x4)', 'PR(6x4)',
        'PC (4x6)', 'PC(4x6)', '(4x6)', '4x6', 'PR (4x6)', 'PR(4x6)'
    )
} else {
    # Portrait, no cut → prefer the PR (portrait) 4×6 size.
    $preferredPaperNames = @(
        'PR (4x6)', 'PR(4x6)',
        'PC (4x6)', 'PC(4x6)', '(4x6)', '4x6',
        'PC (6x4)', 'PC(6x4)', '(6x4)', '6x4', 'PR (6x4)', 'PR(6x4)'
    )
}
foreach ($name in $preferredPaperNames) {
    $paper = $pd.PrinterSettings.PaperSizes | Where-Object { $_.PaperName -eq $name } | Select-Object -First 1
    if ($paper) {
        $pd.DefaultPageSettings.PaperSize = $paper
        Write-Output "PAPER_SIZE=$($paper.PaperName) WH=$($paper.Width)x$($paper.Height)"
        $paperSelected = $true
        break
    }
}
if (-not $paperSelected) {
    if ($paperFamily -eq 'a3') {
        # Never shrink a newspaper onto 4x6 media.
        Write-Output 'PAPER_SIZE_MISSING=A3'
        Write-Output ('AVAILABLE_PAPER_SIZES:' + (($pd.PrinterSettings.PaperSizes | ForEach-Object { $_.PaperName }) -join '|'))
    } elseif ($paperFamily -eq '6x8') {
        # Do NOT silently fall back to 4x6 here: printing a 6x8 sheet on
        # 4x6 media is what produced "lahat 4x6 lang lumalabas kahit naka
        # set na siya ng 6x8". Leave the driver default in place and say
        # so loudly instead.
        Write-Output 'PAPER_SIZE_MISSING=6x8'
        Write-Output ('AVAILABLE_PAPER_SIZES:' + (($pd.PrinterSettings.PaperSizes | ForEach-Object { $_.PaperName }) -join '|'))
    } else {
        $paper = $pd.PrinterSettings.PaperSizes |
            Where-Object { ($_.PaperName -match '6x4' -or $_.PaperName -match '4x6') -and $_.PaperName -notmatch '2x6' } |
            Select-Object -First 1
        if ($paper) {
            $pd.DefaultPageSettings.PaperSize = $paper
            Write-Output "PAPER_SIZE_FALLBACK=$($paper.PaperName) WH=$($paper.Width)x$($paper.Height)"
            $paperSelected = $true
        }
    }
}

# Flip Landscape only when the paper's NATIVE aspect disagrees with
# the image. Landscape image + already-landscape "(6x4)" → false.
# Landscape image + portrait "PR (4x6)" → true.
$imgIsLandscape = $img.Width -gt $img.Height
$pw = $pd.DefaultPageSettings.PaperSize.Width
$ph = $pd.DefaultPageSettings.PaperSize.Height
$paperIsLandscape = $pw -gt $ph
$pd.DefaultPageSettings.Landscape = ($imgIsLandscape -xor $paperIsLandscape)
Write-Output ("LANDSCAPE=$($pd.DefaultPageSettings.Landscape) imgLandscape=$imgIsLandscape paperWH=$pw x $ph")

if ($cutMode -eq 'dnp-2-inch-cut') {
    Write-Output 'CUT_MODE_NOTE: PR(4x6) selected; driver must have "2 inch cut: Enable" toggled on (Printer Preferences → Advanced → Printer Features) for the physical cut to fire.'
}

$pd.add_PrintPage({
    param($s,$e)
    $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $e.Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $dst = $e.PageBounds
    Write-Output ("PAGEBOUNDS=$($dst.Width)x$($dst.Height)")
    $imgA = $img.Width / [double]$img.Height
    $pageA = $dst.Width / [double]$dst.Height
    # Stretch-to-fill is correct when aspects agree (dye-sub has no
    # usable "letterbox"). If the page is the other orientation —
    # driver ignored Landscape — stretching would squash faces into
    # ovals. Contain-fit instead so proportions stay true.
    if ($pageA -gt 0 -and [Math]::Abs($imgA - $pageA) / $pageA -gt 0.08) {
        Write-Output "ASPECT_MISMATCH img=$imgA page=$pageA contain-fit"
        if ($imgA -gt $pageA) {
            $w = $dst.Width
            $h = [int]($w / $imgA)
            $x = $dst.X
            $y = $dst.Y + [int](($dst.Height - $h) / 2)
        } else {
            $h = $dst.Height
            $w = [int]($h * $imgA)
            $y = $dst.Y
            $x = $dst.X + [int](($dst.Width - $w) / 2)
        }
        $e.Graphics.DrawImage($img, (New-Object System.Drawing.Rectangle $x,$y,$w,$h))
    } else {
        $e.Graphics.DrawImage($img, $dst)
    }
    $e.HasMorePages = $false
})
if ('${safePrinter}' -match 'Print to PDF') {
  $saver = '${( [
    path.join(__dirname, "..", "scripts", "save-print-pdf.ps1"),
    path.join(process.resourcesPath || "", "scripts", "save-print-pdf.ps1"),
  ].find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }) || "" ).replace(/'/g, "''")}'
  if ($saver -and (Test-Path -LiteralPath $saver)) {
    Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',$saver -WindowStyle Hidden
    Write-Output 'PDF_SAVER_STARTED'
  } else {
    Write-Output 'PDF_SAVER_MISSING'
  }
}
$pd.Print()
$img.Dispose()
Write-Output 'PRINT_OK'
`;

  const tmpPs = path.join(os.tmpdir(), `nostalgia_print_${Date.now()}.ps1`);
  armPdfSaveClick(targetPrinter);
  startInstaxPrintClicker();
  // UTF-8 BOM: Windows PowerShell 5.x otherwise reads the file as ANSI
  // and any em-dash / unicode in comments or strings becomes a stray
  // quote (TerminatorExpectedAtEndOfString).
  fs.writeFileSync(tmpPs, `\uFEFF${psScript}`, 'utf8');

  console.log(`[Main] Printing via .NET: printer="${targetPrinter}", copies=${copiesVal}, landscape=${isLandscape}, cutMode=${safeCutMode}, paperSize=${paperSize || '(unset)'} -> family ${paperFamily}`);

  let restoreBooth = () => {};
  if (isPdfPrinter && mainWindow && !mainWindow.isDestroyed()) {
    const wasOnTop = mainWindow.isAlwaysOnTop();
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    const keepFront = setInterval(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.setAlwaysOnTop(true);
      mainWindow.focus();
    }, 300);
    restoreBooth = () => {
      clearInterval(keepFront);
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.setAlwaysOnTop(wasOnTop);
      mainWindow.focus();
    };
  }

  return new Promise((resolve) => {
    const finish = (result) => {
      restoreBooth();
      resolve(result);
    };
    exec(
      `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${tmpPs}"`,
      { timeout: 60000 },
      (err, stdout, stderr) => {
        try { fs.unlinkSync(tmpPs); } catch (_) {}
        if (err) {
          console.error('[Main] Print error:', err.message, stderr);
          return finish({ success: false, error: err.message || stderr || 'Print failed' });
        }
        if (stdout.includes('PRINT_OK')) {
          console.log('[Main] ✓ Photo printed successfully');
          // Echo diagnostic output (picked paper size, cut-mode note) so
          // the operator can confirm the right paper was chosen and that
          // the driver's "2inch cut" toggle is what controls the cutter.
          console.log('[Main] Print stdout:\n' + stdout.trim());
          finish({ success: true, stdout: stdout.trim() });
        } else {
          const errMsg = stderr || stdout || 'Unknown print error';
          console.error('[Main] Print failed:', errMsg);
          finish({ success: false, error: errMsg });
        }
      }
    );
  });
});

// (legacy did-fail-load placeholder — kept so diff is clean)

// ────────────────────────────────────────────────────────────────────────────

/**
 * Open the Windows "Printer properties" dialog for a specific printer. This
 * is a one-click shortcut so operators can reach DNP-specific options
 * (like "2inch cut: Enable") without navigating Control Panel.
 *
 * The dialog is launched via `rundll32 printui.dll,PrintUIEntry /p /n` which
 * opens the same Properties window Windows uses. Once open the operator
 * clicks Advanced → Printing Defaults → Advanced → Printer Features →
 * "2inch cut: Enable" → OK. That default persists for every print the app
 * sends via .NET PrintDocument.
 *
 * Why not auto-toggle "2inch cut" programmatically? The flag lives in the
 * driver's DEVMODE driver-extra bytes — a vendor-specific opaque blob.
 * Without DNP's SDK we can't safely flip the correct byte across driver
 * versions, so we surface the driver dialog itself.
 *
 * @param {string} printerName - Exact printer name (e.g. "DS-RX1" or
 *                               "DP-DS-RX1"). Empty uses system default.
 */
ipcMain.handle('open-printer-properties', async (_event, printerName) => {
  const { exec } = require('child_process');

  let target = (printerName || '').trim();
  if (!target) {
    try {
      const allPrinters = await mainWindow.webContents.getPrintersAsync();
      const def = allPrinters.find(p => p.isDefault) || allPrinters[0];
      target = def?.name || '';
    } catch (e) {
      return { success: false, error: `Could not enumerate printers: ${e.message}` };
    }
  }
  if (!target) {
    return { success: false, error: 'No printer selected or available.' };
  }

  // `/e` opens Printing Preferences — Advanced… shows the DS-RX1 Advanced
  // Options tree (Paper Size, 2inch cut, Overcoat, …). `/p` is fallback.
  const safe = target.replace(/"/g, '\\"');
  const cmdPrefs = `rundll32 printui.dll,PrintUIEntry /e /n "${safe}"`;
  const cmdProps = `rundll32 printui.dll,PrintUIEntry /p /n "${safe}"`;
  console.log(`[Main] Opening printer preferences: ${cmdPrefs}`);

  return new Promise((resolve) => {
    exec(cmdPrefs, { timeout: 10000 }, (err) => {
      if (!err) {
        return resolve({ success: true, printerName: target });
      }
      console.warn(
        '[Main] Printing preferences failed, trying properties:',
        err.message,
      );
      exec(cmdProps, { timeout: 10000 }, (err2) => {
        if (err2) {
          console.error('[Main] Failed to open printer dialog:', err2.message);
          return resolve({ success: false, error: err2.message });
        }
        resolve({ success: true, printerName: target });
      });
    });
  });
});

ipcMain.handle("toggle-fullscreen", async () => {
  if (mainWindow) {
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
    return mainWindow.isFullScreen();
  }
  return false;
});

/**
 * F hotkey: leave kiosk/fullscreen so the native title-bar controls
 * (minimize / maximize / close) appear, or go back into booth mode.
 */
function toggleWindowedMode() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const inBoothMode = mainWindow.isKiosk() || mainWindow.isFullScreen();
  if (inBoothMode) {
    if (mainWindow.isKiosk()) mainWindow.setKiosk(false);
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    mainWindow.setMenuBarVisibility(false);
    if (!mainWindow.isMaximized()) mainWindow.maximize();
    return true; // now windowed (chrome visible)
  }
  if (!isDev) {
    mainWindow.setKiosk(true);
  } else {
    mainWindow.setFullScreen(true);
  }
  return false; // back in booth mode
}

ipcMain.handle("toggle-windowed", async () => toggleWindowedMode());

// Kept for older preload callers — same as toggle-windowed (show chrome).
ipcMain.handle("minimize-window", async () => toggleWindowedMode());

ipcMain.handle("quit-app", async () => {
  try { stopInstaxPrintClicker(); } catch (_) { /* shutting down anyway */ }
  app.quit();
});

// Canon EDSDK IPC Handlers
if (edsdkAvailable) {
  // Initialize Canon camera browser
  ipcMain.handle('canon-list-cameras', async () => {
    try {
      if (!CanonCameraBrowser) {
        return { success: false, error: 'EDSDK not available' };
      }
      
      if (!canonCameraBrowser) {
        canonCameraBrowser = new CanonCameraBrowser();
      }
      
      const cameras = canonCameraBrowser.getCameras();
      console.log(`[Main] Found ${cameras.length} Canon camera(s)`);
      
      return {
        success: true,
        cameras: cameras.map((cam, index) => ({
          index,
          name: cam.name || `Canon Camera ${index + 1}`,
          portName: cam.portName || 'Unknown'
        }))
      };
    } catch (error) {
      console.error('[Main] Error listing Canon cameras:', error);
      return { success: false, error: error.message };
    }
  });
  
  // Connect to Canon camera
  ipcMain.handle('canon-connect', async (event, cameraIndex) => {
    try {
      if (!canonCameraBrowser) {
        canonCameraBrowser = new CanonCameraBrowser();
      }
      
      const cameras = canonCameraBrowser.getCameras();
      if (cameraIndex < 0 || cameraIndex >= cameras.length) {
        return { success: false, error: 'Invalid camera index' };
      }
      
      const camera = cameras[cameraIndex];
      
      // Connect to camera and open session.
      // NOTE: the addon exposes only `description` and `portName` — there is
      // no `isConnected` and no `name` on Camera, so the old guard was always
      // true and the old log always printed "undefined". connect() is a
      // no-op when the session is already open. connect(true) enables EDSDK
      // keep-alive so a WillSoonShutDown event sends ExtendShutDownTimer
      // instead of letting the body power off mid-session.
      camera.connect(true);
      console.log(`[Main] Connected to Canon camera: ${camera.description} @ ${camera.portName}`);

      // Open a session explicitly (required before takePicture)
      try {
        camera.setProperties({ [CameraProperty.ID.SaveTo]: Option.SaveTo.Host });
      } catch (_) {}

      // Store connected camera reference
      connectedCanonCamera = camera;
      
      // Configure camera properties (optional - don't fail connection if properties aren't supported)
      // Each property is set independently so one failure doesn't affect others
      console.log('[Main] Attempting to configure camera properties (optional)...');
      
      // Try to set SaveTo property (save to computer) - optional
      try {
        camera.setProperties({
          [CameraProperty.ID.SaveTo]: Option.SaveTo.Host,
        });
        console.log('[Main] ✓ Set SaveTo property to Host');
      } catch (saveToError) {
        console.warn('[Main] ⚠ Could not set SaveTo property (non-critical, continuing):', saveToError.message);
        // Continue - this property might not be supported or already set
      }
      
      // Try to set ImageQuality property - optional
      try {
        camera.setProperties({
          [CameraProperty.ID.ImageQuality]: ImageQuality.ID.LargeJPEGFine,
        });
        console.log('[Main] ✓ Set ImageQuality property to LargeJPEGFine');
      } catch (qualityError) {
        console.warn('[Main] ⚠ Could not set ImageQuality property (non-critical, continuing):', qualityError.message);
        // Continue - camera might use default quality or property not available
      }

      enableCanonHardwareFlash(camera);
      logCanonFlashState(camera, 'connect');
      
      console.log('[Main] ✓ Camera connection successful');
      return { success: true, cameraName: camera.name || `Canon Camera ${cameraIndex + 1}` };
    } catch (error) {
      const errorMsg = error.message || String(error);
      console.error('[Main] Error connecting to Canon camera:', errorMsg);
      
      // If it's a property error but camera is connected, still return success
      if (errorMsg.includes('INVALID_DEVICEPROP_VALUE') || errorMsg.includes('INVALID')) {
        console.warn('[Main] Property setting failed, but camera connection may have succeeded');
        // Check if camera is actually connected
        try {
          const cameras = canonCameraBrowser.getCameras();
          if (cameras.length > cameraIndex && cameras[cameraIndex].isConnected) {
            console.log('[Main] Camera is connected despite property error - continuing');
            connectedCanonCamera = cameras[cameraIndex];
            return { success: true, cameraName: cameras[cameraIndex].name };
          }
        } catch (checkError) {
          // Camera check failed, return error
        }
      }
      
      return { success: false, error: errorMsg };
    }
  });
  
  // Set up event handler for download requests (one-time setup)
  let downloadRequestHandler = null;
  let pendingPhotoPromise = null;
  // Monotonic shot counter + shutter timestamp so every Canon log line is
  // attributable to a specific shot in the client's log file
  // (Documents/NostalgiaPhotobooth/app-log-*.txt). Without this the log is
  // an undifferentiated stream and a post-mortem on the client's machine
  // can't tell shot 1 from shot 2.
  let shotNo = 0;
  let shutterFiredAt = 0;
  
  if (!canonCameraBrowser) {
    canonCameraBrowser = new CanonCameraBrowser();
  }
  
  downloadRequestHandler = (eventName, event) => {
    if (eventName !== 'DownloadRequest') return;
    {
      const file = event.file;
      if (!pendingPhotoPromise) {
        // An image the app didn't ask for: an extra frame (RAW+JPEG, or a
        // burst from a held shutter), or one that arrived after its capture
        // promise timed out. It MUST still be resolved on the EDSDK side —
        // an un-transferred, un-cancelled directory item keeps the camera
        // busy and makes every later takePicture() fail with DEVICE_BUSY /
        // TAKE_PICTURE_CARD_NG. Silently dropping it (the old
        // `&& pendingPhotoPromise` guard) is how one stray frame jammed the
        // whole session.
        console.warn(`[Canon][shot #${shotNo}] ORPHAN DownloadRequest "${file.name}" — cancelling transfer`);
        try { file.cancel(); } catch (e) { console.warn('[Canon] orphan cancel failed:', e.message); }
        return;
      }
      console.log(`[Canon][shot #${shotNo}] DownloadRequest "${file.name}" (+${Date.now() - shutterFiredAt}ms after shutter)`);

      // Download image: save to temp file then read as base64 (most reliable)
      try {
        const os = require('os');
        const tmpDir = os.tmpdir();
        const localFile = file.downloadToPath(tmpDir);
        console.log(`[Main] Photo downloaded to temp file: ${localFile}`);
        const buffer = fs.readFileSync(localFile);
        console.log(`[Main] File size: ${buffer.length} bytes`);
        const base64 = buffer.toString('base64');
        const ext = path.extname(localFile).toLowerCase().replace('.', '') || 'jpeg';
        const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
        const dataUrl = `data:${mimeType};base64,${base64}`;
        console.log(`[Main] dataUrl created: length=${dataUrl.length}, mimeType=${mimeType}`);
        // Cleanup temp file
        try { fs.unlinkSync(localFile); } catch (_) {}
        pendingPhotoPromise.resolve({
          success: true,
          imageData: dataUrl,
          fileName: file.name
        });
        pendingPhotoPromise = null;
      } catch (downloadError) {
        console.error('[Main] Error downloading image:', downloadError);
        if (pendingPhotoPromise) {
          pendingPhotoPromise.reject(downloadError);
          pendingPhotoPromise = null;
        }
      }
    }
  };
  
  canonCameraBrowser.setEventHandler(downloadRequestHandler);
  
  ipcMain.handle('canon-prepare-shot', async (_event, opts) => {
    try {
      if (!connectedCanonCamera) {
        return { success: false, error: 'No Canon camera connected' };
      }
      const settleMs = opts && typeof opts.settleMs === 'number' ? opts.settleMs : 1100;
      prepareShotPromise = prepareCanonShot(settleMs);
      await prepareShotPromise;
      return { success: true };
    } catch (error) {
      releaseCanonShutter('prepare failed');
      console.error('[Canon] prepare-shot failed:', error.message);
      return { success: false, error: error.message };
    } finally {
      prepareShotPromise = null;
    }
  });

  ipcMain.handle('canon-abort-shot-prep', async () => {
    prepareShotPromise = null;
    releaseCanonShutter('abort prep');
    return { success: true };
  });

  // Take photo with Canon camera
  ipcMain.handle('canon-take-photo', async () => {
    try {
      if (!connectedCanonCamera) {
        return { success: false, error: 'No Canon camera connected' };
      }

      // Guard against overlapping capture requests — e.g. the guest (or the
      // retry button) triggering a second shot while the camera is still
      // processing the first one reliably causes EDSDK - DEVICE_BUSY.
      if (pendingPhotoPromise) {
        return { success: false, error: 'Camera is still processing the previous photo. Please wait a moment and try again.' };
      }

      // Re-open session if it was closed (e.g. after hot reload or sleep)
      try {
        connectedCanonCamera.setProperties({ [CameraProperty.ID.SaveTo]: Option.SaveTo.Host });
      } catch (sessionErr) {
        const msg = sessionErr.message || '';
        if (msg.includes('SESSION_NOT_OPEN') || msg.includes('SESSION')) {
          console.warn('[Main] Session closed, reconnecting camera...');
          try {
            connectedCanonCamera.connect();
            enableCanonHardwareFlash(connectedCanonCamera);
            console.log('[Main] ✓ Camera session reopened');
          } catch (reconnectErr) {
            console.error('[Main] Failed to reopen session:', reconnectErr.message);
            return { success: false, error: 'Camera session lost. Please reconnect the camera.' };
          }
        }
      }

      shotNo++;
      console.log(`[Canon][shot #${shotNo}] BEGIN — pendingPhoto=${!!pendingPhotoPromise}, liveViewInterval=${!!liveViewInterval}, armed=${shutterArmed}`);

      if (prepareShotPromise) {
        try {
          await prepareShotPromise;
        } catch (prepErr) {
          console.warn(`[Canon][shot #${shotNo}] pending prepare failed:`, prepErr.message);
        }
      }

      if (!shutterArmed) {
        // No countdown arming (direct shot). Stop EVF, enable flash, then
        // half-press in fireShutter. Countdown shots arm during "2"/"1"
        // so this path is skipped and the shutter fires at 0.
        await stopCanonEvfForShot();
        enableCanonHardwareFlash(connectedCanonCamera);
        logCanonFlashState(connectedCanonCamera, `shot #${shotNo}`);
        const evfElapsed = lastEvfStoppedAt ? Date.now() - lastEvfStoppedAt : 0;
        const evfWaitMs = Math.max(1100 - evfElapsed, 250);
        console.log(`[Canon][shot #${shotNo}] unarmed — waiting ${evfWaitMs}ms after EVF`);
        await sleepMs(evfWaitMs);
      } else {
        console.log(`[Canon][shot #${shotNo}] armed — firing at countdown 0`);
      }

      const S = canonShutter();

      const pressShutter = (param, label) => {
        connectedCanonCamera.sendCommand(S.cmd, param);
        console.log(`[Canon][shot #${shotNo}] shutter ${label}`);
      };

      const isLegacyShutter = (err) => {
        const msg = (err && err.message) || '';
        return msg.includes('INVALID_PARAMETER') || msg.includes('NOT_SUPPORTED');
      };

      // Half-press happens in prepareCanonShot during countdown. At 0 we
      // only send Completely so the flash hits with the on-screen 0.
      const fireShutter = async () => {
        try {
          if (shutterArmed) {
            const nonAf = shutterArmedNonAf;
            shutterArmed = false;
            shutterArmedNonAf = false;
            try {
              pressShutter(nonAf ? S.completelyNonAf : S.completely, nonAf ? 'CompletelyNonAF' : 'Completely');
            } catch (compErr) {
              if (!isCanonAfNg(compErr)) throw compErr;
              pressShutter(S.completelyNonAf, 'CompletelyNonAF');
            }
            await sleepMs(280);
            return;
          }

          let halfNonAf = false;
          try {
            pressShutter(S.halfway, 'Halfway');
          } catch (halfErr) {
            if (isLegacyShutter(halfErr)) {
              console.warn(`[Canon][shot #${shotNo}] PressShutterButton unsupported, takePicture()`);
              connectedCanonCamera.takePicture();
              return;
            }
            if (!isCanonAfNg(halfErr)) throw halfErr;
            console.warn(`[Canon][shot #${shotNo}] AF_NG on Halfway -> HalfwayNonAF`);
            pressShutter(S.halfwayNonAf, 'HalfwayNonAF');
            halfNonAf = true;
          }
          await sleepMs(400);
          try {
            pressShutter(halfNonAf ? S.completelyNonAf : S.completely, halfNonAf ? 'CompletelyNonAF' : 'Completely');
          } catch (compErr) {
            if (!isCanonAfNg(compErr)) throw compErr;
            console.warn(`[Canon][shot #${shotNo}] AF_NG on Completely -> CompletelyNonAF`);
            pressShutter(S.completelyNonAf, 'CompletelyNonAF');
          }
          await sleepMs(280);
        } finally {
          releaseCanonShutter(`shot #${shotNo}`);
        }
      };

      const MAX_BUSY_RETRIES = 3;
      for (let attempt = 0; attempt <= MAX_BUSY_RETRIES; attempt++) {
        try {
          // Wait for download request event
          let captureTimeout = null;
          try {
            console.log(`[Canon][shot #${shotNo}] takePicture attempt ${attempt + 1}/${MAX_BUSY_RETRIES + 1}`);
            return await new Promise((resolve, reject) => {
              captureTimeout = setTimeout(() => {
                pendingPhotoPromise = null;
                reject(new Error('Photo capture timeout (10 seconds)'));
              }, 10000); // 10 second timeout

              pendingPhotoPromise = { resolve, reject };

              // fireShutter() is async (flash half-press delay). Errors
              // reject this promise via .catch. The finally below still
              // owns this capture's 10s timer so a late timeout cannot
              // null a later shot's pendingPhotoPromise.
              shutterFiredAt = Date.now();
              fireShutter().catch(reject);
            });
          } finally {
            if (captureTimeout) clearTimeout(captureTimeout);
            captureTimeout = null;
            pendingPhotoPromise = null;
          }
        } catch (shotErr) {
          pendingPhotoPromise = null;
          const isBusy = (shotErr.message || '').includes('DEVICE_BUSY');
          if (isBusy && attempt < MAX_BUSY_RETRIES) {
            console.warn(`[Main] Camera busy, retrying shutter (attempt ${attempt + 1}/${MAX_BUSY_RETRIES})...`);
            await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw shotErr;
        }
      }
    } catch (error) {
      pendingPhotoPromise = null;
      // Log the RAW EDSDK message — 'EDSDK - DEVICE_BUSY' vs
      // 'EDSDK - TAKE_PICTURE_CARD_NG' vs 'EDSDK - SESSION_NOT_OPEN' point
      // at completely different root causes, and the renderer modal
      // flattens them all into one message.
      console.error(`[Canon][shot #${shotNo}] FAILED — raw EDSDK error: ${error.message}`);
      console.error(`[Canon][shot #${shotNo}] stack:`, error.stack);
      return { success: false, error: error.message };
    }
  });
  
  // Start live view - push frames to renderer
  ipcMain.handle('canon-start-liveview', async () => {
    try {
      if (!connectedCanonCamera) {
        return { success: false, error: 'No Canon camera connected' };
      }
      if (liveViewInterval) {
        clearInterval(liveViewInterval);
        liveViewInterval = null;
      }
      // Retry once: immediately after a capture + host download the camera
      // frequently rejects the Evf_OutputDevice write with DEVICE_BUSY. The
      // old code let that failure escape to the renderer, which only
      // console.warn'd it — so the preview went black for the rest of the
      // session with no error shown to anyone.
      try {
        connectedCanonCamera.startLiveView();
      } catch (lvErr) {
        console.warn(`[Canon] startLiveView failed (${lvErr.message}) — retrying in 600ms`);
        await new Promise(r => setTimeout(r, 600));
        connectedCanonCamera.startLiveView();
      }
      console.log('[Main] Live view started');
      // Give camera time to enter live view mode (R50 needs ~1.5s)
      await new Promise(r => setTimeout(r, 1500));
      let frameCount = 0;
      let evfPulling = false;
      // Encode + IPC is the bottleneck. Pulling/sending at 120fps queued
      // multi-megabyte data URLs in the renderer, so the preview lagged
      // behind the camera. 60fps matches the display and stays live.
      const CANON_EVF_SEND_FPS = 60;
      const CANON_EVF_FRAME_MS = Math.round(1000 / CANON_EVF_SEND_FPS);
      liveViewInterval = setInterval(() => {
        if (evfPulling || !connectedCanonCamera) return;
        evfPulling = true;
        try {
          const image = connectedCanonCamera.getLiveViewImage();
          if (image && mainWindow && !mainWindow.isDestroyed()) {
            const dataUrl = image.getDataURL();
            if (frameCount === 0) console.log('[Main] ✓ First live view frame delivered');
            frameCount++;
            mainWindow.webContents.send('liveview-frame', dataUrl);
          }
        } catch (err) {
          if (frameCount === 0) console.warn('[Main] Live view frame error:', err.message);
        } finally {
          evfPulling = false;
        }
      }, CANON_EVF_FRAME_MS);
      return { success: true };
    } catch (err) {
      console.error('[Main] Error starting live view:', err.message);
      return { success: false, error: err.message };
    }
  });

  // Stop live view
  ipcMain.handle('canon-stop-liveview', async () => {
    if (liveViewInterval) {
      clearInterval(liveViewInterval);
      liveViewInterval = null;
    }
    // No isLiveViewActive() guard: that flag is a cached value updated only
    // by an async EDSDK property event, so right after a startLiveView() it
    // still reads false and the stop was skipped entirely — leaving EVF
    // output routed to the PC while the next shutter fired.
    try {
      if (connectedCanonCamera) {
        connectedCanonCamera.stopLiveView();
        lastEvfStoppedAt = Date.now();
        console.log('[Main] Live view stopped');
      }
    } catch (lvErr) {
      console.warn('[Main] stopLiveView failed:', lvErr.message);
    }
    return { success: true };
  });

  // Disconnect Canon camera
  ipcMain.handle('canon-disconnect', async () => {
    try {
      if (connectedCanonCamera) {
        connectedCanonCamera.disconnect();
        connectedCanonCamera = null;
        console.log('[Main] Disconnected Canon camera');
      }
      return { success: true };
    } catch (error) {
      console.error('[Main] Error disconnecting Canon camera:', error);
      return { success: false, error: error.message };
    }
  });
  
  // Check if EDSDK is available
  ipcMain.handle('canon-check-available', async () => {
    return { available: true };
  });
} else {
  // Return unavailable if EDSDK not loaded
  ipcMain.handle('canon-check-available', async () => {
    return { available: false, error: 'EDSDK module not installed' };
  });
  
  ipcMain.handle('canon-list-cameras', async () => {
    return { success: false, error: 'EDSDK not available' };
  });
  
  ipcMain.handle('canon-connect', async () => {
    return { success: false, error: 'EDSDK not available' };
  });
  
  ipcMain.handle('canon-take-photo', async () => {
    return { success: false, error: 'EDSDK not available' };
  });

  ipcMain.handle('canon-prepare-shot', async () => {
    return { success: false, error: 'EDSDK not available' };
  });

  ipcMain.handle('canon-abort-shot-prep', async () => {
    return { success: true };
  });

  ipcMain.handle('canon-disconnect', async () => {
    return { success: false, error: 'EDSDK not available' };
  });
}
