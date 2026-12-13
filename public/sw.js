const CACHE_NAME = "morio-book-ocr-models-v2";
const OCR_PATH = "/ocria-nano/";
const RENAMED_ONNX_FILES = new Set([
  "/ocria-nano/det.onnx",
  "/ocria-nano/rec_latin.onnx",
  "/ocria-nano/rec_rtl.onnx",
  "/ocria-nano/router.onnx",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith("morio-book-ocr-models-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  const isLocalModel = url.pathname.startsWith(OCR_PATH);
  const isWasmRuntime = url.pathname.endsWith(".wasm");
  if (request.method !== "GET" || url.origin !== self.location.origin || (!isLocalModel && !isWasmRuntime)) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const networkUrl = new URL(request.url);
      if (RENAMED_ONNX_FILES.has(networkUrl.pathname)) {
        networkUrl.pathname = networkUrl.pathname.replace(/\.onnx$/, ".bin");
      }
      const response = await fetch(new Request(networkUrl, request));
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }),
  );
});
