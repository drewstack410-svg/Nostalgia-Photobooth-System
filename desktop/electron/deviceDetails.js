/**
 * Machine details for the photobooth kiosk.
 * Collected in the main process so hostname, OS, and displays stay accurate.
 */

const os = require("os");

function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

function localIPv4() {
  const addresses = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue;
      const family = entry.family === 4 || entry.family === "IPv4";
      if (!family || !entry.address) continue;
      if (!addresses.includes(entry.address)) addresses.push(entry.address);
    }
  }
  return addresses.slice(0, 8);
}

function readDeviceDetails({ app, screen }) {
  const cpus = os.cpus() || [];
  const primaryId = screen.getPrimaryDisplay()?.id;
  const displays = screen.getAllDisplays().slice(0, 8).map((display) => ({
    width: display.size?.width || 0,
    height: display.size?.height || 0,
    scaleFactor: display.scaleFactor || 1,
    rotation: display.rotation || 0,
    primary: display.id === primaryId,
  }));

  return {
    hostname: clip(os.hostname(), 80),
    platform: clip(process.platform, 32),
    osType: clip(os.type(), 40),
    osRelease: clip(os.release(), 40),
    osVersion: clip(typeof os.version === "function" ? os.version() : "", 80),
    arch: clip(os.arch(), 16),
    cpuModel: clip(cpus[0]?.model || "", 120),
    cpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    appVersion: clip(app.getVersion(), 32),
    electronVersion: clip(process.versions.electron, 32),
    chromeVersion: clip(process.versions.chrome, 32),
    nodeVersion: clip(process.versions.node, 32),
    locale: clip(app.getLocale(), 24),
    timezone: clip(Intl.DateTimeFormat().resolvedOptions().timeZone, 64),
    localAddresses: localIPv4(),
    displays,
  };
}

module.exports = {
  readDeviceDetails,
};
