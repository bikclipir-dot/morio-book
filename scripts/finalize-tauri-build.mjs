import { copyFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// TanStack Start's SPA build writes the static shell to `_shell.html` and
// expects a server rewrite to serve it for every route. Tauri has no server,
// so the shell is copied to `index.html`, which the webview loads directly.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientDir = path.join(root, "dist", "client");
const shell = path.join(clientDir, "_shell.html");
const index = path.join(clientDir, "index.html");

if (!existsSync(shell)) {
  throw new Error("The Tauri SPA build did not produce dist/client/_shell.html.");
}
const html = readFileSync(shell, "utf8");
if (!html.includes("/assets/")) {
  throw new Error("The Tauri SPA shell does not reference built assets.");
}
copyFileSync(shell, index);
console.log("Tauri SPA shell copied to dist/client/index.html");
