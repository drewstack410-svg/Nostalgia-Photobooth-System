/**
 * Package the desktop booth. Export builds always call the Vercel server.
 */
const { spawnSync } = require("child_process");
const path = require("path");

const root = path.join(__dirname, "..");
const platform = process.argv.includes("--mac")
  ? "--mac"
  : process.argv.includes("--win")
    ? "--win"
    : "";

process.env.VITE_USE_VERCEL = "true";
process.env.VITE_VERCEL_API_URL =
  process.env.VITE_VERCEL_API_URL ||
  "https://nostalgia-photobooth-system-server.vercel.app";

const run = (args) => {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status) process.exit(result.status);
};

run([path.join(root, "scripts/ensure-pocketbase.js")]);
run([path.join(root, "scripts/build-instax-clicker.js")]);
run([path.join(root, "scripts/generate-app-icon.js")]);
if (platform === "--mac") {
  run([path.join(root, "scripts/setup-canon-edsdk.js")]);
}
run([path.join(root, "node_modules/vite/bin/vite.js"), "build"]);
run([
  path.join(root, "node_modules/electron-builder/cli.js"),
  ...(platform ? [platform] : []),
]);
