/**
 * Stable machine fingerprint for the photobooth kiosk.
 * Only the hash leaves this process — raw hardware values stay local.
 */

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");

function macAddresses() {
  const macs = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue;
      const mac = String(entry.mac || "").trim().toLowerCase();
      if (!mac || mac === "00:00:00:00:00:00") continue;
      if (!macs.includes(mac)) macs.push(mac);
    }
  }
  return macs.sort();
}

function windowsMachineGuid() {
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync(
      "reg",
      ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
      { encoding: "utf8", windowsHide: true },
    );
    const match = String(out).match(/MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function unixMachineId() {
  const paths = ["/etc/machine-id", "/var/lib/dbus/machine-id"];
  for (const file of paths) {
    try {
      const value = fs.readFileSync(file, "utf8").trim();
      if (value) return value;
    } catch {
      /* try the next path */
    }
  }
  return "";
}

function macPlatformUuid() {
  if (process.platform !== "darwin") return "";
  try {
    const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
      encoding: "utf8",
    });
    const match = String(out).match(/"IOPlatformUUID"\s=\s"([^"]+)"/);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function machineId() {
  return windowsMachineGuid() || unixMachineId() || macPlatformUuid();
}

function readDeviceFingerprint() {
  const cpus = os.cpus() || [];
  const parts = [
    machineId(),
    process.platform,
    os.arch(),
    String(cpus[0]?.model || "").trim(),
    macAddresses().join(","),
  ];
  return crypto.createHash("sha256").update(parts.join("|"), "utf8").digest("hex");
}

module.exports = {
  readDeviceFingerprint,
};
