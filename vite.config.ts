import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { defineConfig, loadEnv } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { grokPwaPlugin } from "./scripts/grok-pwa-plugin.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";
import { isMigrationFile } from "./scripts/migration-plan.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 *
 * Vite awaiting the hook puts this on time-to-first-render, so an app with no
 * migrations — no schema to apply — skips it entirely rather than paying for a
 * PGLite instance it never queries.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Live-preview OAuth popup — handled HERE so the agent never has to create a
 * `/auth/popup` route (and cannot break it by scaffolding a React page that
 * paints the full app shell in the popup).
 *
 * `signIn` (client.ts) opens `/auth/popup?providerId=…` in a top-level window.
 * This middleware runs before TanStack Start, calls `handleAuthPopupRequest`,
 * and returns the 302 / completion HTML. Deployed apps do not use the popup
 * (full-page OAuth redirect), so `apply: "serve"` is enough.
 */
function devTranslateApiPlugin(): Plugin {
  return {
    name: "app-builder:dev-translate-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api/translate", async (req, res, next) => {
        if ((req.method ?? "GET").toUpperCase() !== "POST") {
          next();
          return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
          const { translateRequest } = (await server.ssrLoadModule("/server/api/translate.post.ts")) as {
            translateRequest: (body: unknown) => Promise<{ blocks: Array<{ id: string; category: "paragraph" | "selection"; text: string }>; detected?: string }>;
          };
          const result = await translateRequest(body);
          res.statusCode = 200;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, ...result }));
        } catch (error) {
          res.statusCode = 502;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : "ترجمه در دسترس نیست" }));
        }
      });
    },
  };
}

/**
 * Dev-only twin of Nitro's `server/api/tts.post.ts` route. Production and
 * preview serve the real Nitro route; `vite dev` only has Vite plugins, so the
 * speech route needs a middleware to stay available while developing.
 */
function devTtsApiPlugin(): Plugin {
  return {
    name: "app-builder:dev-tts-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api/tts", async (req, res, next) => {
        if ((req.method ?? "GET").toUpperCase() !== "POST") {
          next();
          return;
        }
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.byteLength;
            if (size > 200_000) {
              res.statusCode = 413;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(JSON.stringify({ ok: false, error: "Speech request is too large." }));
              return;
            }
            chunks.push(buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
          const { synthesizeSpeech } = (await server.ssrLoadModule("/server/tts-service.ts")) as {
            synthesizeSpeech: (body: unknown, options?: { clientKey?: string }) => Promise<
              | {
                  ok: true;
                  audioUrl: string | null;
                  audio: Uint8Array | null;
                  contentType: string;
                  engine: string;
                  model?: string;
                  cached: boolean;
                  tokenStatus: Array<{ index: number; status: string }>;
                }
              | {
                  ok: false;
                  status: number;
                  error: string;
                  tokenStatus: Array<{ index: number; status: string }>;
                }
            >;
          };
          const result = await synthesizeSpeech(body, { clientKey: "dev-server" });
          res.statusCode = result.ok ? 200 : result.status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(
            JSON.stringify(
              result.ok
                ? {
                    ok: true,
                    audioUrl: result.audioUrl,
                    audioBase64: result.audio ? Buffer.from(result.audio).toString("base64") : null,
                    contentType: result.contentType,
                    engine: result.engine,
                    model: result.model ?? null,
                    cached: result.cached,
                    tokenStatus: result.tokenStatus,
                  }
                : { ok: false, error: result.error, tokenStatus: result.tokenStatus },
            ),
          );
        } catch (error) {
          res.statusCode = 500;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(
            JSON.stringify({
              ok: false,
              error: error instanceof Error ? error.message : "Speech is unavailable.",
            }),
          );
        }
      });
    },
  };
}

/**
 * onnxruntime-web imports `/onnx/ort-wasm-simd-threaded.mjs` at runtime for
 * multi-threaded wasm. Vite rejects imports of /public files (the `?import`
 * request 500s), so serve that one file verbatim during development. In
 * production it is a plain static file in the Vercel output.
 */
function ortWorkerScriptPlugin(): Plugin {
  const scriptPath = "/onnx/ort-wasm-simd-threaded.mjs";
  return {
    name: "app-builder:ort-worker-script",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").split("?", 1)[0] !== scriptPath) {
          next();
          return;
        }
        const script = readFileSync(
          join(server.config.publicDir, "onnx", "ort-wasm-simd-threaded.mjs"),
        );
        res.statusCode = 200;
        for (const [name, value] of Object.entries(speechIsolationHeaders)) {
          res.setHeader(name, value);
        }
        res.setHeader("content-type", "text/javascript; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        res.end(script);
      });
    },
  };
}

function authPopupPlugin(): Plugin {
  return {
    name: "app-builder:auth-popup",
    apply: "serve",
    configureServer(server) {
      // Register immediately (not in a returned post-hook) so we run BEFORE
      // TanStack Start / the SPA HTML fallback. A model-authored
      // `src/routes/auth/popup.tsx` React page must never win this path.
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/auth/popup") {
            next();
            return;
          }
          if ((req.method ?? "GET").toUpperCase() !== "GET") {
            res.statusCode = 405;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Method Not Allowed");
            return;
          }

          const host = String(
            req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080",
          );
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );
          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          // Ensure Host is the public preview host so Better Auth's dynamic
          // baseURL / redirect_uri match the popup origin.
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: "GET",
            headers: requestHeaders,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/popup.server.ts")) as {
            handleAuthPopupRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthPopupRequest(request);

          res.statusCode = response.status;
          // Preserve multiple Set-Cookie headers (OAuth state + session).
          const setCookies =
            typeof response.headers.getSetCookie === "function"
              ? response.headers.getSetCookie()
              : [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          for (const cookie of setCookies) {
            res.appendHeader("set-cookie", cookie);
          }
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[app-builder] /auth/popup handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("auth popup failed");
          }
        }
      });
    },
  };
}

// Piper runs its ONNX model in wasm, and multi-threaded wasm needs
// SharedArrayBuffer, which browsers only expose to cross-origin isolated pages.
// credentialless keeps third-party assets (fonts, blob audio) loading without CORP.
const speechIsolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// The dev server starts once `src/router.tsx` and `src/routes/` exist — see
// AGENTS.md § "First scaffold".
export default defineConfig(({ command, isPreview, mode }) => {
  // The dev speech middleware caches audio in Blob storage; Vite does not put
  // non-VITE_ keys from `.env*` into process.env, so load the token ourselves.
  const fileEnv = loadEnv(mode, process.cwd(), "");
  if (fileEnv.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_READ_WRITE_TOKEN) {
    process.env.BLOB_READ_WRITE_TOKEN = fileEnv.BLOB_READ_WRITE_TOKEN;
  }
  return {
  server: {
    host: "0.0.0.0",
    port: 8080,
    // The preview proxy is pinned to 8080; never silently fall back to 8081.
    strictPort: true,
    headers: speechIsolationHeaders,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
    headers: speechIsolationHeaders,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    pgliteBootstrapPlugin(),
    // Keep the translation API available in the Vite preview as well as Nitro deploys.
    devTranslateApiPlugin(),
    // Same for the speech API (Nitro serves the real route in production/preview).
    devTtsApiPlugin(),
    ortWorkerScriptPlugin(),
    // Before tanstackStart so /auth/popup never falls through to the SPA.
    authPopupPlugin(),
    // Dev-only /__app-env, read by scripts/check-auth-invariant.mjs.
    appEnvPlugin(),
    // PWA head + ?install=1 tutorial page; runs before Start/Nitro.
    grokPwaPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: "vercel",
            // Auto-registers server/middleware/* (the PWA install page +
            // manifest + head-tag middleware). Nitro v3 defaults serverDir to
            // false, so removing this silently unwires /?install=1 on deploys.
            serverDir: "./server",
            routeRules: {
              "/**": { headers: speechIsolationHeaders },
            },
          }),
        ]
      : []),
    viteReact(),
  ],
  };
});
