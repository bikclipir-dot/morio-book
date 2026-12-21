import { getRecommendedPiperVoice } from "@/lib/piper-voices";
import type { OfflineDownloadProgress, PiperVoice } from "@/lib/desktop-translation";
import {
  getDownloadedPiperVoiceIds,
  getPiperVoiceAssetUrls,
  isPiperVoiceDownloaded,
  markPiperVoiceDownloaded,
  PIPER_VOICE_BASE_URL,
  readPiperAsset,
  savePiperAsset,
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
const voiceCatalogUrl = `${PIPER_VOICE_BASE_URL}voices.json`;

async function readPiperVoiceCatalog(): Promise<Record<string, PiperVoiceInfo>> {
  const response = await fetch("/piper/models/voices.json", { cache: "no-store" });
  if (!response.ok) throw new Error(`Could not load Piper voice catalog (${response.status}).`);
  return response.json() as Promise<Record<string, PiperVoiceInfo>>;
}

function createPiperAssetProvider(): PiperAssetProvider {
  const objectUrls = new Map<string, string>();

  return {
    async fetch(url) {
      if (url === voiceCatalogUrl) return readPiperVoiceCatalog();

      const blob = await readPiperAsset(url);
      if (!blob) throw new Error("Download this Piper voice first to use it offline.");
      if (url.endsWith(".json")) return JSON.parse(await blob.text()) as unknown;

      let objectUrl = objectUrls.get(url);
      if (!objectUrl) {
        objectUrl = URL.createObjectURL(blob);
        objectUrls.set(url, objectUrl);
      }
      return objectUrl;
    },
    destroy() {
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
    },
  };
}

async function getRuntime(): Promise<PiperWebRuntime> {
  runtimePromise ??= import("piper-tts-web").then(
    ({ HuggingFaceVoiceProvider, PiperWebEngine, PhonemizeWebRuntime }) => {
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

      return {
        provider,
        createEngine: () =>
          new PiperWebEngine({
            voiceProvider: provider,
            phonemizeRuntime: new CompatiblePhonemizeRuntime(),
          }),
      };
    },
  );
  return runtimePromise;
}

export async function getPiperWebVoices(): Promise<PiperVoice[]> {
  const [voices, downloadedVoiceIds] = await Promise.all([
    readPiperVoiceCatalog(),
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

export async function synthesizePiperWebSpeech(
  text: string,
  language: string,
  preferredVoiceId?: string,
): Promise<Blob> {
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

  const runtime = await getRuntime();
  runtime.engine ??= runtime.createEngine();
  const audio = await runtime.engine.generate(text, voice.id, 0);
  return audio.file;
}
