/**
 * Compile the Instax Print watcher into a hidden Windows EXE.
 * Uses the .NET Framework C# compiler that ships with Windows.
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SOURCE = path.join(__dirname, "instax-click-print.cs");
const OUTPUT = path.join(__dirname, "instax-click-print.exe");

function firstExisting(paths) {
  return paths.find((p) => {
    try {
      return fs.existsSync(p);
    } catch (_) {
      return false;
    }
  });
}

function compile() {
  if (process.platform !== "win32") {
    console.log("[instax] skip watcher compile on", process.platform);
    return 0;
  }
  if (!fs.existsSync(SOURCE)) {
    console.error("[instax] missing source:", SOURCE);
    return 1;
  }

  const windir = process.env.WINDIR || "C:\\Windows";
  const csc = firstExisting([
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ]);
  if (!csc) {
    console.error("[instax] csc.exe not found — cannot compile the watcher EXE");
    return 1;
  }

  const framework = path.dirname(csc);
  const refs = [
    path.join(framework, "WPF", "UIAutomationClient.dll"),
    path.join(framework, "WPF", "UIAutomationTypes.dll"),
    path.join(framework, "WPF", "WindowsBase.dll"),
  ];
  for (const ref of refs) {
    if (!fs.existsSync(ref)) {
      console.error("[instax] missing UI Automation assembly:", ref);
      return 1;
    }
  }

  // The running watcher locks the EXE. Dev startup compiles before Electron
  // launches a fresh copy, so stop the old one first.
  spawnSync("taskkill", ["/IM", "instax-click-print.exe", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });

  const args = [
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/out:" + OUTPUT,
    ...refs.map((ref) => "/r:" + ref),
    SOURCE,
  ];
  const result = spawnSync(csc, args, { cwd: ROOT, stdio: "inherit", windowsHide: true });
  if (result.status) {
    console.error("[instax] watcher compile failed");
    return result.status || 1;
  }
  console.log("[instax] compiled", OUTPUT);
  return 0;
}

if (require.main === module) {
  process.exit(compile());
}

module.exports = { compile, OUTPUT };
