import { getPiperVoices, isDesktopApp, synthesizeSpeech } from "@/lib/native-offline";
import { getRecommendedPiperVoice } from "@/lib/piper-voices";
import {
  DEFAULT_CLOUD_ENGINE_ORDER,
  normalizeCloudEngineOrder,
  type CloudEnginePriority,
} from "@/lib/speech-engines";
import { splitSpeechText } from "@/lib/speech-text";
import { readVoiceClip, saveVoiceClip } from "@/lib/voice-cache";

export type TtsTokenStatus = "ok" | "invalid" | "exhausted" | "rate_limited" | "error" | "unused";
export type CloudSpeechEngine = "fish" | "freeapi" | "google" | "cache";
export type SpeechChunkEngine = CloudSpeechEngine | "piper";
export type { CloudEnginePriority };

export type TtsTokenReport = { index: number; status: TtsTokenStatus };
export type SpeechTokenOutcome = { value: string; status: TtsTokenStatus };

export type SpeechChunk = { url: string; engine: SpeechChunkEngine; model?: string };

export type SpeechStreamInput = {
  text: string;
  lang: string;
  tokens: string[];
  engineOrder?: CloudEnginePriority[];
  fishVoiceId?: string;
  piperLanguage: string;
  piperVoiceId?: string;
  onTokenOutcome?: (outcomes: SpeechTokenOutcome[]) => void;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

type ChunkContext = {
  lang: string;
  languageBase: string;
  tokens: string[];
  fishVoiceId?: string;
};

type EngineAttempt =
  | { ok: true; chunks: SpeechChunk[]; tokenReports?: TtsTokenReport[]; requestedTokens?: string[] }
  | { ok: false; error: string; tokenReports?: TtsTokenReport[]; requestedTokens?: string[] };

type FreeApiVoice = {
  index: number;
  id?: string;
  name?: string;
  gender?: string;
  edgeVoice?: string;
};

const FISH_TTS_URL = "https://api.fish.audio/v1/tts";
// Only free developer-tier models are ever called; paid models are not used
// so a saved token can never be billed.
const FISH_MODELS = ["s3-pro-free", "s2.1-pro-free"] as const;
const FREEAPI_TTS_URL = "https://freeapi.pro/api/tts";
const FREEAPI_VOICES_URL = "https://freeapi.pro/api/voices";
const FREEAPI_MAX_CHARS = 280;
// Free CORS-friendly Google Translate voice proxy (tts-api.netlify.app). The raw
// translate_tts endpoint refuses browser requests, so this is the browser route.
const GOOGLE_TTS_URL = "https://tts-api.netlify.app/";
const GOOGLE_TTS_CHUNK_CHARS = 180;
// Google Translate has no voice for these languages (the proxy answers 500).
const GOOGLE_TTS_UNSUPPORTED = new Set(["fa", "ku", "az"]);
// Above this size a single cloud request gets slow to start; longer texts are split.
const MAX_CLOUD_CHUNK_CHARS = 900;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const FISH_TIMEOUT_MS = 45_000;
const FREEAPI_TIMEOUT_MS = 45_000;
const GOOGLE_TIMEOUT_MS = 40_000;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i;

const FREEAPI_PREFERRED_LOCALES: Record<string, string> = {
  en: "en-US",
  fa: "fa-IR",
  ar: "ar-SA",
  tr: "tr-TR",
  fr: "fr-FR",
  de: "de-DE",
  es: "es-ES",
  ru: "ru-RU",
  zh: "zh-CN",
  ja: "ja-JP",
  ko: "ko-KR",
  it: "it-IT",
  pt: "pt-BR",
  hi: "hi-IN",
  ur: "ur-PK",
  az: "az-AZ",
  nl: "nl-NL",
  pl: "pl-PL",
};

const FREEAPI_PREFERRED_NAMES: Record<string, string[]> = {
  en: ["Aria", "Jenny", "Ava"],
  fa: ["Dilara", "Farid"],
  ar: ["Zariyah", "Amal"],
  tr: ["Emel", "Ahmet"],
  ru: ["Svetlana", "Dmitry"],
  zh: ["Xiaoxiao", "Xiaoyi"],
  ja: ["Nanami", "Keita"],
  ko: ["SunHi", "InJoon"],
  pt: ["Francisca", "Antonio"],
  hi: ["Swara", "Madhur"],
  ur: ["Uzma", "Asad"],
  pl: ["Zofia", "Marek"],
  nl: ["Colette", "Fenna"],
};

function normalizeLanguage(lang: string) {
  const trimmed = lang.trim().toLowerCase();
  return trimmed && trimmed !== "auto" && LANGUAGE_PATTERN.test(trimmed) ? trimmed : "en";
}

function revokeChunks(chunks: SpeechChunk[]) {
  for (const chunk of chunks) {
    if (chunk.url.startsWith("blob:")) URL.revokeObjectURL(chunk.url);
  }
}

function blobChunk(blob: Blob, engine: CloudSpeechEngine, model?: string): SpeechChunk {
  return { url: URL.createObjectURL(blob), engine, model };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromOuter = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener("abort", abortFromOuter, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", abortFromOuter);
  }
}

function reportTokenOutcomes(
  input: SpeechStreamInput,
  reports: TtsTokenReport[],
  requestedTokens: string[],
) {
  if (!input.onTokenOutcome || !reports.length) return;
  input.onTokenOutcome(
    reports
      .filter((report) => requestedTokens[report.index])
      .map((report) => ({ value: requestedTokens[report.index], status: report.status })),
  );
}

// ---------------------------------------------------------------------------
// Fish Audio (optional user tokens, free models only)
// ---------------------------------------------------------------------------

type FishAttempt = { ok: true; blob: Blob } | { ok: false; status: number };

async function requestFishAudio(
  context: ChunkContext,
  text: string,
  token: string,
  model: string,
  voiceId: string | undefined,
  signal?: AbortSignal,
): Promise<FishAttempt> {
  try {
    const response = await fetchWithTimeout(
      FISH_TTS_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          model,
        },
        body: JSON.stringify({
          text,
          format: "mp3",
          latency: "balanced",
          language: context.lang,
          ...(voiceId ? { reference_id: voiceId } : {}),
        }),
      },
      FISH_TIMEOUT_MS,
      signal,
    );
    if (!response.ok) return { ok: false, status: response.status };
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith("audio/")) return { ok: false, status: 502 };
    const blob = await response.blob();
    if (!blob.size || blob.size > MAX_AUDIO_BYTES) return { ok: false, status: 502 };
    return { ok: true, blob };
  } catch {
    return { ok: false, status: 0 };
  }
}

async function synthesizeFishChunk(
  input: SpeechStreamInput,
  context: ChunkContext,
  text: string,
): Promise<EngineAttempt> {
  const requestedTokens = context.tokens;
  const cacheKey = {
    engine: "fish",
    lang: context.lang,
    voice: context.fishVoiceId ?? "default",
    text,
  };
  const cached = await readVoiceClip(cacheKey);
  if (cached) return { ok: true, chunks: [blobChunk(cached, "cache")] };

  const tokenStatus: TtsTokenReport[] = requestedTokens.map((_, index) => ({
    index,
    status: "unused",
  }));

  for (const [tokenIndex, token] of requestedTokens.entries()) {
    for (const model of FISH_MODELS) {
      let attempt = await requestFishAudio(
        context,
        text,
        token,
        model,
        context.fishVoiceId,
        input.signal,
      );
      if (!attempt.ok && attempt.status === 400 && context.fishVoiceId) {
        // A stale reference voice should not block the token: retry with the default voice.
        attempt = await requestFishAudio(context, text, token, model, undefined, input.signal);
      }
      if (attempt.ok) {
        tokenStatus[tokenIndex] = { index: tokenIndex, status: "ok" };
        void saveVoiceClip(cacheKey, attempt.blob).catch(() => undefined);
        return {
          ok: true,
          chunks: [blobChunk(attempt.blob, "fish", model)],
          tokenReports: tokenStatus,
          requestedTokens,
        };
      }
      if (attempt.status === 401 || attempt.status === 403) {
        tokenStatus[tokenIndex] = { index: tokenIndex, status: "invalid" };
        break;
      }
      if (attempt.status === 402) {
        tokenStatus[tokenIndex] = { index: tokenIndex, status: "exhausted" };
        break;
      }
      if (attempt.status === 429) {
        tokenStatus[tokenIndex] = { index: tokenIndex, status: "rate_limited" };
        continue;
      }
      tokenStatus[tokenIndex] = { index: tokenIndex, status: "error" };
    }
  }

  return {
    ok: false,
    error: "Fish Audio did not answer: the saved tokens have no credit left or were rejected.",
    tokenReports: tokenStatus,
    requestedTokens,
  };
}

// ---------------------------------------------------------------------------
// FreeApi SpeechSter (free, no token, 580+ neural voices incl. Persian)
// ---------------------------------------------------------------------------

let freeApiVoicesPromise: Promise<FreeApiVoice[]> | null = null;

function isFreeApiVoice(value: unknown): value is FreeApiVoice {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as FreeApiVoice).index === "number"
  );
}

function loadFreeApiVoices(): Promise<FreeApiVoice[]> {
  freeApiVoicesPromise ??= fetchWithTimeout(
    FREEAPI_VOICES_URL,
    { headers: { Accept: "application/json" } },
    15_000,
  )
    .then(async (response) => {
      if (!response.ok) throw new Error(`FreeApi voices are unavailable (${response.status}).`);
      const payload = (await response.json()) as { voices?: unknown };
      const voices = Array.isArray(payload.voices) ? payload.voices.filter(isFreeApiVoice) : [];
      if (!voices.length) throw new Error("FreeApi returned no voices.");
      return voices;
    })
    .catch((error: unknown) => {
      freeApiVoicesPromise = null;
      throw error;
    });
  return freeApiVoicesPromise;
}

function pickFreeApiVoice(voices: FreeApiVoice[], lang: string): FreeApiVoice | null {
  const base = (lang.split("-")[0] ?? lang).toLowerCase();
  const usable = voices.filter(
    (voice) =>
      typeof voice.edgeVoice === "string" &&
      voice.edgeVoice.toLowerCase().startsWith(`${base}-`) &&
      !/multilingual/i.test(voice.edgeVoice),
  );
  if (!usable.length) return null;

  const locale = FREEAPI_PREFERRED_LOCALES[base] ?? (lang.includes("-") ? lang : undefined);
  const localeMatches = locale
    ? usable.filter((voice) => voice.edgeVoice!.toLowerCase().startsWith(`${locale.toLowerCase()}-`))
    : [];
  const pool = localeMatches.length ? localeMatches : usable;
  const cleanNames = pool.filter((voice) => voice.name && !voice.name.includes(" "));
  const candidates = cleanNames.length ? cleanNames : pool;

  for (const name of FREEAPI_PREFERRED_NAMES[base] ?? []) {
    const named = candidates.find((voice) => voice.name === name);
    if (named) return named;
  }
  return (
    candidates.find((voice) => voice.gender === "Female") ??
    candidates.find((voice) => voice.gender === "Male") ??
    candidates[0]
  );
}

async function requestFreeApiPart(
  text: string,
  voice: FreeApiVoice,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetchWithTimeout(
    FREEAPI_TTS_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, voiceIndex: voice.index }),
    },
    FREEAPI_TIMEOUT_MS,
    signal,
  );
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.startsWith("audio/")) {
    const detail = await response
      .text()
      .then((body) => {
        try {
          const parsed = JSON.parse(body) as { error?: unknown };
          return typeof parsed.error === "string" ? parsed.error : "";
        } catch {
          return "";
        }
      })
      .catch(() => "");
    throw new Error(detail || `FreeApi voice failed (${response.status}).`);
  }
  const blob = await response.blob();
  if (!blob.size || blob.size > MAX_AUDIO_BYTES) throw new Error("FreeApi voice returned no audio.");
  return blob;
}

async function synthesizeFreeApiChunk(
  input: SpeechStreamInput,
  context: ChunkContext,
  text: string,
): Promise<EngineAttempt> {
  let voices: FreeApiVoice[];
  try {
    voices = await loadFreeApiVoices();
  } catch {
    return { ok: false, error: "FreeApi voices could not be loaded." };
  }
  const voice = pickFreeApiVoice(voices, context.lang);
  if (!voice) return { ok: false, error: `FreeApi has no voice for "${context.lang}".` };

  const voiceTag = voice.id ?? String(voice.index);
  const chunks: SpeechChunk[] = [];
  for (const part of splitSpeechText(text, FREEAPI_MAX_CHARS)) {
    if (input.signal?.aborted) {
      revokeChunks(chunks);
      return { ok: false, error: "Speech was cancelled." };
    }
    const cacheKey = { engine: "freeapi", lang: context.lang, voice: voiceTag, text: part };
    const cached = await readVoiceClip(cacheKey);
    if (cached) {
      chunks.push(blobChunk(cached, "cache", voice.name));
      continue;
    }
    try {
      const blob = await requestFreeApiPart(part, voice, input.signal);
      void saveVoiceClip(cacheKey, blob).catch(() => undefined);
      chunks.push(blobChunk(blob, "freeapi", voice.name));
    } catch (error) {
      revokeChunks(chunks);
      return {
        ok: false,
        error: error instanceof Error ? error.message : "FreeApi voice is unavailable.",
      };
    }
  }
  return { ok: true, chunks };
}

// ---------------------------------------------------------------------------
// Google Translate voice (free, no token, through a CORS-friendly proxy)
// ---------------------------------------------------------------------------

function googleTtsUrl(text: string, languageBase: string) {
  const params = new URLSearchParams({ text, lang: languageBase, speed: "1", pitch: "1" });
  return `${GOOGLE_TTS_URL}?${params}`;
}

async function requestGooglePart(
  text: string,
  languageBase: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetchWithTimeout(
    googleTtsUrl(text, languageBase),
    { headers: { Accept: "audio/mpeg" } },
    GOOGLE_TIMEOUT_MS,
    signal,
  );
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok || !contentType.startsWith("audio/")) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      detail.trim().slice(0, 120) || `Google voice failed (${response.status}).`,
    );
  }
  const blob = await response.blob();
  if (!blob.size || blob.size > MAX_AUDIO_BYTES) throw new Error("Google voice returned no audio.");
  return blob;
}

async function synthesizeGoogleChunk(
  input: SpeechStreamInput,
  context: ChunkContext,
  text: string,
): Promise<EngineAttempt> {
  if (GOOGLE_TTS_UNSUPPORTED.has(context.languageBase)) {
    return { ok: false, error: `Google voice does not speak "${context.lang}".` };
  }

  const chunks: SpeechChunk[] = [];
  for (const part of splitSpeechText(text, GOOGLE_TTS_CHUNK_CHARS)) {
    if (input.signal?.aborted) {
      revokeChunks(chunks);
      return { ok: false, error: "Speech was cancelled." };
    }
    const cacheKey = { engine: "google", lang: context.lang, voice: "default", text: part };
    const cached = await readVoiceClip(cacheKey);
    if (cached) {
      chunks.push(blobChunk(cached, "cache"));
      continue;
    }
    try {
      const blob = await requestGooglePart(part, context.languageBase, input.signal);
      void saveVoiceClip(cacheKey, blob).catch(() => undefined);
      chunks.push(blobChunk(blob, "google"));
    } catch (error) {
      revokeChunks(chunks);
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Google voice is unavailable.",
      };
    }
  }
  return { ok: true, chunks };
}

// ---------------------------------------------------------------------------
// Speech stream: cloud voices first, offline Piper as the fallback
// ---------------------------------------------------------------------------

async function synthesizeCloudChunk(
  input: SpeechStreamInput,
  engineOrder: CloudEnginePriority[],
  lang: string,
  text: string,
): Promise<EngineAttempt> {
  const context: ChunkContext = {
    lang,
    languageBase: lang.split("-")[0] || "en",
    tokens: input.tokens.filter(Boolean),
    fishVoiceId: input.fishVoiceId || undefined,
  };

  let lastError = "Speech is unavailable.";
  for (const engine of engineOrder) {
    if (input.signal?.aborted) return { ok: false, error: "Speech was cancelled." };

    let attempt: EngineAttempt;
    if (engine === "fish") {
      if (!context.tokens.length) continue;
      attempt = await synthesizeFishChunk(input, context, text);
    } else if (engine === "freeapi") {
      attempt = await synthesizeFreeApiChunk(input, context, text);
    } else {
      attempt = await synthesizeGoogleChunk(input, context, text);
    }

    if (attempt.tokenReports && attempt.requestedTokens) {
      reportTokenOutcomes(input, attempt.tokenReports, attempt.requestedTokens);
    }
    if (attempt.ok) return attempt;
    lastError = attempt.error;
  }

  return { ok: false, error: lastError };
}

const DESKTOP_PIPER_CHUNK_CHARS = 900;

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Desktop Piper: the bundled Python helper (piper-tts, the same engine the
 * desktop app has always used) synthesizes each chunk and returns WAV bytes.
 * Chunks stream one at a time so a whole book is never held in memory.
 */
async function* streamDesktopPiper(
  input: SpeechStreamInput,
  text: string,
): AsyncGenerator<SpeechChunk> {
  const voices = await getPiperVoices();
  const languageVoices = voices.filter((voice) => voice.code === input.piperLanguage);
  const voice =
    languageVoices.find((item) => item.id === input.piperVoiceId) ??
    getRecommendedPiperVoice(languageVoices, input.piperLanguage) ??
    getRecommendedPiperVoice(voices, "en");
  if (!voice) throw new Error(`No Piper voice is available for ${input.piperLanguage}.`);
  if (!voice.installed) {
    throw new Error("Download this Piper voice in Voice library before using it.");
  }

  const chunks = splitSpeechText(text, DESKTOP_PIPER_CHUNK_CHARS);
  if (!chunks.length) throw new Error("This text has nothing to read aloud.");

  for (const [index, chunk] of chunks.entries()) {
    if (input.signal?.aborted) return;
    input.onProgress?.(index / chunks.length);
    let audio: { audioBase64: string; mimeType: string };
    try {
      audio = await synthesizeSpeech({
        text: chunk,
        language: input.piperLanguage,
        voiceId: voice.id,
        speed: 1,
      });
    } catch (error) {
      if (input.signal?.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not generate speech: ${message}`, { cause: error });
    }
    if (input.signal?.aborted) return;
    const blob = new Blob([base64ToBytes(audio.audioBase64)], {
      type: audio.mimeType || "audio/wav",
    });
    yield { url: URL.createObjectURL(blob), engine: "piper" as const };
  }
  input.onProgress?.(1);
}

async function* streamPiper(input: SpeechStreamInput, text: string) {
  if (!isDesktopApp()) {
    throw new Error("Offline Piper voices are available in the desktop app only.");
  }
  yield* streamDesktopPiper(input, text);
}

/**
 * Yields playable audio chunks as they become ready. Cloud voices are always
 * tried first: Fish Audio tokens when saved, then the free FreeApi and Google
 * voices, and every downloaded clip is cached on this device. On the desktop
 * app a cloud failure falls back to the offline Piper voice; the web and
 * Android builds have no Piper engine and surface the cloud error instead.
 */
export async function* streamSpeechAudio(input: SpeechStreamInput): AsyncGenerator<SpeechChunk> {
  const text = input.text.trim();
  if (!text) throw new Error("This text has nothing to read aloud.");

  const lang = normalizeLanguage(input.lang);
  const engineOrder = normalizeCloudEngineOrder(input.engineOrder ?? DEFAULT_CLOUD_ENGINE_ORDER);
  const cloudChunks = splitSpeechText(text, MAX_CLOUD_CHUNK_CHARS);
  let failure: Error | null = null;
  let remainingText = "";

  for (const [index, chunk] of cloudChunks.entries()) {
    if (input.signal?.aborted) return;
    try {
      const result = await synthesizeCloudChunk(input, engineOrder, lang, chunk);
      if (!result.ok) {
        failure = new Error(result.error);
        remainingText = cloudChunks.slice(index).join(" ");
        break;
      }
      for (const part of result.chunks) {
        if (input.signal?.aborted) {
          if (part.url.startsWith("blob:")) URL.revokeObjectURL(part.url);
          return;
        }
        yield part;
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error("Speech is unavailable.");
      remainingText = cloudChunks.slice(index).join(" ");
      break;
    }
  }

  if (!failure) return;
  if (!isDesktopApp()) throw failure;

  let piperChunks = 0;
  try {
    for await (const chunk of streamPiper(input, remainingText || text)) {
      piperChunks += 1;
      yield chunk;
    }
  } catch (piperError) {
    if (piperChunks > 0) return;
    const piperMessage = piperError instanceof Error ? piperError.message : "";
    throw new Error(
      piperMessage ? `${failure.message} ${piperMessage}` : failure.message,
      { cause: piperError },
    );
  }
}
