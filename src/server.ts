import handler, { createServerEntry } from "@tanstack/react-start/server-entry";

// Multi-threaded Piper wasm needs SharedArrayBuffer, which browsers expose only
// to cross-origin isolated pages. Keep in sync with vite.config.ts.
const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

export default createServerEntry({
  async fetch(...args) {
    const response = await handler.fetch(...args);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(isolationHeaders)) {
      if (!headers.has(name)) headers.set(name, value);
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
});
