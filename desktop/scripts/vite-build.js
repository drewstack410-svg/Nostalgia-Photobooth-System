const { spawnSync } = require("child_process");
const path = require("path");

process.env.VITE_USE_VERCEL = "true";
process.env.VITE_VERCEL_API_URL =
  process.env.VITE_VERCEL_API_URL ||
  "https://nostalgia-photobooth-system-server.vercel.app";

const root = path.join(__dirname, "..");
const result = spawnSync(
  process.execPath,
  [path.join(root, "node_modules/vite/bin/vite.js"), "build"],
  { cwd: root, stdio: "inherit", env: process.env },
);
process.exit(result.status || 0);
