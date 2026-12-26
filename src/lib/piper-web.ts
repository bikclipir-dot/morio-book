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

type WavFormat = { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number };
type ParsedWav = { format: WavFormat; data: Uint8Array };

// The bundled phonemizer aborts on long inputs, so text is synthesized sentence by sentence.
const MAX_SPEECH_CHUNK_CHARS = 260;
const MIN_RETRY_SPLIT_CHARS = 60;

function splitLongSentence(sentence: string, maxChars: number): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const word of sentence.split(/\s+/)) {
    if (word.length > maxChars) {
      if (current) {
        pieces.push(current);
        current = "";
      }
      for (let index = 0; index < word.length; index += maxChars) {
        pieces.push(word.slice(index, index + maxChars));
      }
      continue;
    }
    if (current && current.length + 1 + word.length > maxChars) {
      pieces.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

export function splitSpeechText(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  let current = "";
  const flush = () => {
    if (!current) return;
    chunks.push(current);
    current = "";
  };

  for (const sentence of normalized.match(/[^.!?؟…]+[.!?؟…]*/gu) ?? [normalized]) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_SPEECH_CHUNK_CHARS) {
      flush();
      chunks.push(...splitLongSentence(trimmed, MAX_SPEECH_CHUNK_CHARS));
      continue;
    }
    if (current && current.length + 1 + trimmed.length > MAX_SPEECH_CHUNK_CHARS) flush();
    current = current ? `${current} ${trimmed}` : trimmed;
  }
  flush();

  return chunks.filter((chunk) => /[\p{L}\p{N}]/u.test(chunk));
}

function parseWav(buffer: ArrayBuffer): ParsedWav {
  const view = new DataView(buffer);
  const readTag = (offset: number) =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
  if (buffer.byteLength < 44 || readTag(0) !== "RIFF" || readTag(8) !== "WAVE") {
    throw new Error("The generated audio is not a valid WAV file.");
  }

  let format: WavFormat | undefined;
  let data: Uint8Array | undefined;
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const chunkId = readTag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (chunkId === "fmt ") {
      format = {
        audioFormat: view.getUint16(chunkStart, true),
        channels: view.getUint16(chunkStart + 2, true),
        sampleRate: view.getUint32(chunkStart + 4, true),
        bitsPerSample: view.getUint16(chunkStart + 14, true),
      };
    } else if (chunkId === "data") {
      data = new Uint8Array(buffer, chunkStart, Math.min(chunkSize, view.byteLength - chunkStart));
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }
  if (!format || !data) throw new Error("The generated audio is missing WAV data.");
  return { format, data };
}

function mergeWavFiles(wavs: ParsedWav[]): Blob {
  const [first] = wavs;
  if (!first) throw new Error("No speech could be generated for this text.");
  const { format } = first;
  const formatsMatch = wavs.every(
    (wav) =>
      wav.format.audioFormat === format.audioFormat &&
      wav.format.channels === format.channels &&
      wav.format.sampleRate === format.sampleRate &&
      wav.format.bitsPerSample === format.bitsPerSample,
  );
  if (!formatsMatch) throw new Error("The generated audio chunks use different formats.");

  const blockAlign = (format.channels * format.bitsPerSample) / 8;
  const dataLength = wavs.reduce((sum, wav) => sum + wav.data.byteLength, 0);
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const writeTag = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format.audioFormat, true);
  view.setUint16(22, format.channels, true);
  view.setUint32(24, format.sampleRate, true);
  view.setUint32(28, format.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, format.bitsPerSample, true);
  writeTag(36, "data");
  view.setUint32(40, dataLength, true);

  const output = new Uint8Array(buffer, 44);
  let offset = 0;
  for (const wav of wavs) {
    output.set(wav.data, offset);
    offset += wav.data.byteLength;
  }
  return new Blob([buffer], { type: "audio/wav" });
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

function splitChunkForRetry(text: string): [string, string] {
  const midpoint = Math.floor(text.length / 2);
  const spaceIndex = text.lastIndexOf(" ", midpoint);
  const splitAt = spaceIndex > text.length * 0.25 ? spaceIndex : midpoint;
  return [text.slice(0, splitAt).trim(), text.slice(splitAt).trim()];
}

async function synthesizeChunk(
  runtime: PiperWebRuntime,
  text: string,
  voiceId: string,
  attempt = 0,
): Promise<Blob[]> {
  try {
    return [await runEngine(runtime, text, voiceId)];
  } catch (error) {
    if (text.length > MIN_RETRY_SPLIT_CHARS) {
      const [first, second] = splitChunkForRetry(text);
      if (first && second) {
        return [
          ...(await synthesizeChunk(runtime, first, voiceId)),
          ...(await synthesizeChunk(runtime, second, voiceId)),
        ];
      }
    }
    if (attempt < 1) return synthesizeChunk(runtime, text, voiceId, attempt + 1);
    throw new Error(`Could not generate speech: ${describeSpeechError(error)}`, { cause: error });
  }
}

export async function synthesizePiperWebSpeech(
  text: string,
  language: string,
  preferredVoiceId?: string,
  onProgress?: (fraction: number) => void,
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

  const chunks = splitSpeechText(text);
  if (!chunks.length) throw new Error("This text has nothing to read aloud.");

  const runtime = await getRuntime();
  const wavs: ParsedWav[] = [];
  for (let index = 0; index < chunks.length; index++) {
    const blobs = await synthesizeChunk(runtime, chunks[index], voice.id);
    for (const blob of blobs) wavs.push(parseWav(await blob.arrayBuffer()));
    onProgress?.((index + 1) / chunks.length);
  }
  return mergeWavFiles(wavs);
}
