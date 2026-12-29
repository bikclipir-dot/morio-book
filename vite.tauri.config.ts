import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * Tauri build: the desktop/mobile shell bundles static files only, so the app
 * is built as a client-side SPA (TanStack Start `spa` mode) into `dist/client`.
 * The web/Vercel build keeps using `vite.config.ts` (SSR + Nitro + Auth routes).
 */
function ortWorkerScriptPlugin(): Plugin {
  const scriptPath = "/onnx/ort-wasm-simd-threaded.mjs";
  return {
    name: "morio-tauri:ort-worker-script",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?", 1)[0] !== scriptPath) {
          next();
          return;
        }
        const script = readFileSync(join(server.config.publicDir, "onnx", "ort-wasm-simd-threaded.mjs"));
        res.statusCode = 200;
        res.setHeader("content-type", "text/javascript; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.end(script);
      });
    },
  };
}

export default defineConfig({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    ortWorkerScriptPlugin(),
    // `appEnvPlugin` in the web config is dev-only metadata for the auth check;
    // the SPA build has no server routes.
    tailwindcss(),
    tanstackStart({
      spa: {
        enabled: true,
        maskPath: "/",
      },
    }),
    viteReact(),
  ],
});
