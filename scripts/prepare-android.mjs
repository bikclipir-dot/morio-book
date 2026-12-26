import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const projectRoot = process.cwd();
const outputDirectory = resolve(projectRoot, ".vercel/output/static");
const serverEntry = resolve(projectRoot, ".vercel/output/functions/__server.func/index.mjs");
const { default: server } = await import(pathToFileURL(serverEntry).href);
const response = await server.fetch(
  new Request("https://localhost/", {
    headers: { accept: "text/html" },
  }),
);

if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
  throw new Error(`Could not render the Android app shell (HTTP ${response.status}).`);
}

const html = await response.text();
if (!html.includes("/assets/index-") || !html.includes("data-tsr-stream-part")) {
  throw new Error("The server response does not contain the TanStack hydration shell.");
}

await mkdir(outputDirectory, { recursive: true });
await writeFile(resolve(outputDirectory, "index.html"), html, "utf8");
console.log("Rendered the Android startup shell from the built server response.");
