import * as ort from "onnxruntime-web/wasm";
import { getRecommendedPiperVoice } from "@/lib/piper-voices";
import type { OfflineDownloadProgress, PiperVoice } from "@/lib/desktop-translation";
import {
  getDownloadedPiperVoiceIds,
  getPiperVoiceAssetUrls,
  isPiperVoiceDownloaded,
  markPiperVoiceDownloaded,
  PIPER_VOICE_BASE_URL,
  readPiperAsset,
  readPiperRender,
  savePiperAsset,
  savePiperRender,
} from "@/lib/piper-model-store";

type PiperVoiceInfo = import("piper-tts-web").PiperWebVoiceInfo & {
  files: Record<string, { size_bytes: number }>;
};
type PiperWebRuntime = {
  provider: import("piper-tts-web").HuggingFaceVoiceProvider;
  createEngine: () => import("piper-tts-web").PiperWebEngine;
  engine?: import("piper-tts-web").PiperWebEngine;
};
type DownloadProgressCallback = (progress: OfflineDownloadProgress) => void;
type PiperAssetProvider = {
  fetch(url: string): Promise<unknown>;
  destroy(): void;
};

let runtimePromise: Promise<PiperWebRuntime> | undefined;
let catalogPromise: Promise<Record<string, PiperVoiceInfo>> | undefined;
let threadCountPromise: Promise<number> | undefined;
const voiceCatalogUrl = `${PIPER_VOICE_BASE_URL}voices.json`;

async function readPiperVoiceCatalog(options: { refresh?: boolean } = {}) {
  if (options.refresh) catalogPromise = undefined;
  catalogPromise ??= fetch("/piper/models/voices.json", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) throw new Error(`Could not load Piper voice catalog (${response.status}).`);
      return response.json() as Promise<Record<string, PiperVoiceInfo>>;
    })
    .catch((error: unknown) => {
      catalogPromise = undefined;
      throw error;
    });
  return catalogPromise;
}

function createPiperAssetProvider(): PiperAssetProvider {
  // The engine asks for the voice files on every generate call; keep the
  // parsed metadata and object URLs so repeat renders skip IndexedDB.
  const fetchCache = new Map<string, Promise<unknown>>();
  const objectUrls = new Map<string, string>();

  return {
    fetch(url) {
      if (url === voiceCatalogUrl) return readPiperVoiceCatalog();
      let pending = fetchCache.get(url);
      if (pending) return pending;
      pending = (async () => {
        const blob = await readPiperAsset(url);
        if (!blob) throw new Error("Download this Piper voice first to use it offline.");
        if (url.endsWith(".json")) return JSON.parse(await blob.text()) as unknown;
        let objectUrl = objectUrls.get(url);
        if (!objectUrl) {
          objectUrl = URL.createObjectURL(blob);
          objectUrls.set(url, objectUrl);
        }
        return objectUrl;
      })();
      fetchCache.set(url, pending);
      pending.catch(() => fetchCache.delete(url));
      return pending;
    },
    destroy() {
      fetchCache.clear();
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
    },
  };
}

/**
 * ONNX Runtime's multi-threaded wasm runs ~2× faster than single-threaded, but
 * it needs SharedArrayBuffer (cross-origin isolation) plus the isolation
 * headers on the worker script itself. Without them the browser blocks the
 * threads and the session stalls, so only opt in when both are present.
 */
function detectPiperThreads(): Promise<number> {
  threadCountPromise ??= (async () => {
    const cores = typeof navigator === "undefined" ? 1 : navigator.hardwareConcurrency || 1;
    if (cores < 2 || typeof SharedArrayBuffer === "undefined" || !crossOriginIsolated) return 1;
    try {
      const response = await fetch("/onnx/ort-wasm-simd-threaded.mjs", { method: "HEAD" });
      const embedderPolicy = response.headers.get("cross-origin-embedder-policy") ?? "";
      if (!response.ok || !embedderPolicy || embedderPolicy === "unsafe-none") return 1;
    } catch {
      return 1;
    }
    return Math.min(4, cores);
  })();
  return threadCountPromise;
}

async function getRuntime(): Promise<PiperWebRuntime> {
  runtimePromise ??= (async () => {
    const [{ HuggingFaceVoiceProvider, PiperWebEngine, PhonemizeWebRuntime, OnnxWebRuntime }, threads] =
      await Promise.all([import("piper-tts-web"), detectPiperThreads()]);
    const provider = new HuggingFaceVoiceProvider({ provider: createPiperAssetProvider() });

    class CompatiblePhonemizeRuntime extends PhonemizeWebRuntime {
      async phonemize(
        text: string,
        voiceAssets: [import("piper-tts-web").PiperWebVoiceInfo, unknown],
      ) {
        const result = await super.phonemize(text, voiceAssets);
        // Some older voice maps omit IDs emitted by the bundled phonemizer.
        const supportedIds = new Set(Object.values(voiceAssets[0].phoneme_id_map).flat());
        const phoneme_ids: number[] = [];
        const phonemes: Array<string | undefined> = [];

        for (let index = 0; index < result.phoneme_ids.length; index++) {
          const id = result.phoneme_ids[index];
          if (!supportedIds.has(id) || (id === 0 && phoneme_ids.at(-1) === 0)) continue;
          phoneme_ids.push(id);
          phonemes.push(result.phonemes[index]);
        }

        return { ...result, phoneme_ids, phonemes };
      }
    }

    const onnxRuntime = new OnnxWebRuntime({
      ort,
      basePath: "/onnx/",
      numThreads: threads,
    });

    return {
      provider,
      createEngine: () =>
        new PiperWebEngine({
          voiceProvider: provider,
          phonemizeRuntime: new CompatiblePhonemizeRuntime(),
          onnxRuntime,
        }),
    };
  })().catch((error: unknown) => {
    runtimePromise = undefined;
    throw error;
  });
  return runtimePromise;
}

export async function getPiperWebVoices(options: { refresh?: boolean } = {}): Promise<PiperVoice[]> {
  const [voices, downloadedVoiceIds] = await Promise.all([
    readPiperVoiceCatalog({ refresh: options.refresh }),
    getDownloadedPiperVoiceIds(),
  ]);
  return Object.entries(voices).map(([id, voice]) => ({
    id,
    code: voice.language.family.toLowerCase(),
    locale: voice.language.code,
    languageName: voice.language.name_english,
    name: voice.name.replaceAll("_", " "),
    quality: voice.quality,
    installed: downloadedVoiceIds.has(id),
  }));
}

function reportProgress(
  voiceId: string,
  downloaded: number,
  total: number,
  onProgress?: DownloadProgressCallback,
) {
  onProgress?.({ language: `piper:${voiceId}`, downloaded, total });
}

export async function downloadPiperWebVoice(
  voiceId: string,
  onProgress?: DownloadProgressCallback,
): Promise<void> {
  const [voices, catalog] = await Promise.all([getPiperWebVoices(), readPiperVoiceCatalog()]);
  if (!voices.some((voice) => voice.id === voiceId)) {
    throw new Error("Choose a voice from the Piper catalog.");
  }
  const voiceInfo = (catalog as Record<string, PiperVoiceInfo>)[voiceId];
  const expectedAssetSize = (url: string) =>
    voiceInfo.files[url.slice(PIPER_VOICE_BASE_URL.length)]?.size_bytes ?? 0;

  const assets = await Promise.all(
    getPiperVoiceAssetUrls(voiceId).map(async (url) => ({ url, blob: await readPiperAsset(url) })),
  );
  const alreadyDownloaded = assets.reduce((sum, asset) => sum + (asset.blob?.size ?? 0), 0);
  const missingAssets = assets.filter((asset) => !asset.blob);
  if (!missingAssets.length && (await isPiperVoiceDownloaded(voiceId))) {
    reportProgress(voiceId, alreadyDownloaded, alreadyDownloaded, onProgress);
    return;
  }

  await navigator.storage?.persist?.();
  const responses = await Promise.all(
    missingAssets.map(async ({ url }) => {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error(`Could not download Piper model (${response.status}).`);
      return { url, response };
    }),
  );
  const expectedSizes = responses.map(
    ({ url, response }) =>
      expectedAssetSize(url) || Number(response.headers.get("content-length")) || 0,
  );
  const total = expectedSizes.some((size) => size === 0)
    ? 0
    : alreadyDownloaded + expectedSizes.reduce((sum, size) => sum + size, 0);
  let downloaded = alreadyDownloaded;
  reportProgress(voiceId, downloaded, total, onProgress);

  await Promise.all(
    responses.map(async ({ url, response }) => {
      const contentLength = Number(response.headers.get("content-length")) || 0;
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let assetBytes = 0;

      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          assetBytes += value.byteLength;
          downloaded += value.byteLength;
          reportProgress(voiceId, downloaded, total || alreadyDownloaded + contentLength, onProgress);
        }
      } else {
        const buffer = await response.arrayBuffer();
        const chunk = new Uint8Array(buffer);
        chunks.push(chunk);
        assetBytes = chunk.byteLength;
        downloaded += assetBytes;
        reportProgress(voiceId, downloaded, total || alreadyDownloaded + assetBytes, onProgress);
      }

      const expectedBytes = expectedAssetSize(url);
      if (expectedBytes && assetBytes !== expectedBytes) {
        throw new Error(`The Piper file download is incomplete (${assetBytes} of ${expectedBytes} bytes).`);
      }
      await savePiperAsset(
        url,
        new Blob(chunks as unknown as BlobPart[], {
          type: response.headers.get("content-type") ?? "application/octet-stream",
        }),
      );
    }),
  );

  await markPiperVoiceDownloaded(voiceId);
  reportProgress(voiceId, downloaded, total || downloaded, onProgress);
}

function describeSpeechError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "number") return `phonemizer exit code ${error}`;
  return String(error || "unknown error");
}

function resetEngine(runtime: PiperWebRuntime) {
  // piper-tts-web leaves its engine busy forever after a rejected generation.
  runtime.engine?.destroy();
  runtime.engine = undefined;
}

async function runEngine(runtime: PiperWebRuntime, text: string, voiceId: string): Promise<Blob> {
  runtime.engine ??= runtime.createEngine();
  try {
    const audio = await runtime.engine.generate(text, voiceId, 0);
    return audio.file;
  } catch (error) {
    resetEngine(runtime);
    throw error;
  }
}

async function synthesizeText(runtime: PiperWebRuntime, text: string, voiceId: string): Promise<Blob> {
  try {
    return await runEngine(runtime, text, voiceId);
  } catch {
    // The engine is reset on failure; one retry on a fresh session covers
    // transient wasm failures without splitting the text.
    try {
      return await runEngine(runtime, text, voiceId);
    } catch (error) {
      throw new Error(`Could not generate speech: ${describeSpeechError(error)}`, { cause: error });
    }
  }
}

/**
 * Synthesizes the whole text in a single pass so the voice keeps one natural
 * prosody and pays the engine/fetch overhead only once. Finished clips are
 * cached by voice and text, which makes replays instant.
 */
export async function* streamPiperWebSpeech(
  text: string,
  language: string,
  preferredVoiceId?: string,
  onProgress?: (fraction: number) => void,
): AsyncGenerator<Blob> {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) throw new Error("This text has nothing to read aloud.");

  const voices = await getPiperWebVoices();
  const languageVoices = voices.filter((voice) => voice.code === language);
  const voice =
    languageVoices.find((item) => item.id === preferredVoiceId) ??
    getRecommendedPiperVoice(languageVoices, language) ??
    getRecommendedPiperVoice(voices, "en");
  if (!voice) throw new Error(`No Piper voice is available for ${language}.`);
  if (!(await isPiperVoiceDownloaded(voice.id))) {
    throw new Error("Download this Piper voice in Voice library before using it.");
  }

  const cached = await readPiperRender(voice.id, normalized);
  if (cached) {
    onProgress?.(1);
    yield cached;
    return;
  }

  const runtime = await getRuntime();
  const audio = await synthesizeText(runtime, normalized, voice.id);
  void savePiperRender(voice.id, normalized, audio).catch(() => undefined);
  onProgress?.(1);
  yield audio;
}
