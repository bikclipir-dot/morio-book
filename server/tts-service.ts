import { createHash } from "node:crypto";
import { head, put } from "@vercel/blob";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export type TtsTokenStatus = "ok" | "invalid" | "exhausted" | "rate_limited" | "error" | "unused";
export type TtsEngine = "fish" | "edge" | "google" | "cache";
export type TtsTokenReport = { index: number; status: TtsTokenStatus };

export type TtsResult =
  | {
      ok: true;
      audioUrl: string | null;
      audio: Uint8Array | null;
      contentType: string;
      engine: TtsEngine;
      model?: string;
      cached: boolean;
      tokenStatus: TtsTokenReport[];
    }
  | { ok: false; status: number; error: string; tokenStatus: TtsTokenReport[] };

type TtsRequestBody = {
  text?: unknown;
  lang?: unknown;
  tokens?: unknown;
  voiceId?: unknown;
  speed?: unknown;
  engineOrder?: unknown;
};

type NormalizedRequest = {
  text: string;
  lang: string;
  tokens: string[];
  voiceId?: string;
  speed: number;
  engineOrder: CloudEnginePriority[];
};

type AudioResult = { audio: Uint8Array; contentType: string; engine: TtsEngine; model?: string };

const FISH_TTS_URL = "https://api.fish.audio/v1/tts";
// Only the free developer-tier models are ever called; paid models are not used
// so a saved token can never be billed. An unknown model name would silently be
// billed as s3-pro, so only documented free ids appear here.
const FISH_MODELS = ["s3-pro-free", "s2.1-pro-free"] as const;
export type CloudEnginePriority = "fish" | "edge" | "google";
const DEFAULT_ENGINE_ORDER: CloudEnginePriority[] = ["fish", "edge", "google"];
const MAX_TEXT_LENGTH = 2000;
const MAX_TOKENS = 10;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const FISH_TIMEOUT_MS = 45_000;
const EDGE_TIMEOUT_MS = 30_000;
const GOOGLE_TIMEOUT_MS = 20_000;
const GOOGLE_TTS_CHUNK_CHARS = 180;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i;
const FISH_VOICE_PATTERN = /^[a-f0-9]{32}$/i;
const SHORT_TOKEN_PATTERN = /^[A-Za-z0-9._-]{6,256}$/;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_REQUESTS = 120;
const RATE_LIMIT_KEYS = 2000;
const GOOGLE_TTS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const EDGE_AUDIO_FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;

const rateWindows = new Map<string, { startedAt: number; count: number }>();

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function normalizeLanguage(value: unknown) {
  if (typeof value !== "string") return "en";
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === "auto" || !LANGUAGE_PATTERN.test(trimmed)) return "en";
  return trimmed;
}

function normalizeRequest(body: TtsRequestBody): NormalizedRequest {
  const text =
    typeof body.text === "string"
      ? body.text.replace(/\s+/g, " ").trim()
      : "";
  if (!text) throw new Error("There is no text to read aloud.");
  if (text.length > MAX_TEXT_LENGTH) {
    throw new Error(`Text is too long for one speech request (maximum ${MAX_TEXT_LENGTH} characters).`);
  }

  const rawTokens = Array.isArray(body.tokens) ? body.tokens : [];
  const tokens: string[] = [];
  for (const value of rawTokens) {
    if (typeof value !== "string") continue;
    const token = value.trim();
    if (!SHORT_TOKEN_PATTERN.test(token) || tokens.includes(token)) continue;
    tokens.push(token);
    if (tokens.length >= MAX_TOKENS) break;
  }

  const voiceId =
    typeof body.voiceId === "string" && FISH_VOICE_PATTERN.test(body.voiceId.trim())
      ? body.voiceId.trim().toLowerCase()
      : undefined;
  const speed =
    typeof body.speed === "number" && Number.isFinite(body.speed)
      ? Math.round(clamp(body.speed, 0.5, 2) * 100) / 100
      : 1;

  return {
    text,
    lang: normalizeLanguage(body.lang),
    tokens,
    voiceId,
    speed,
    engineOrder: normalizeEngineOrder(body.engineOrder),
  };
}

function normalizeEngineOrder(value: unknown): CloudEnginePriority[] {
  const order: CloudEnginePriority[] = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      if ((entry === "fish" || entry === "edge" || entry === "google") && !order.includes(entry)) {
        order.push(entry);
      }
    }
  }
  for (const engine of DEFAULT_ENGINE_ORDER) {
    if (!order.includes(engine)) order.push(engine);
  }
  return order;
}

function allowRequest(clientKey: string) {
  const now = Date.now();
  const entry = rateWindows.get(clientKey);
  if (!entry || now - entry.startedAt >= RATE_WINDOW_MS) {
    if (rateWindows.size >= RATE_LIMIT_KEYS) {
      for (const [key, window] of rateWindows) {
        if (now - window.startedAt >= RATE_WINDOW_MS) rateWindows.delete(key);
      }
    }
    rateWindows.set(clientKey, { startedAt: now, count: 1 });
    return true;
  }
  if (entry.count >= RATE_LIMIT_REQUESTS) return false;
  entry.count += 1;
  return true;
}

function blobConfigured() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function audioCachePath(request: NormalizedRequest, scope: "fish" | "free") {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([1, scope, request.lang, request.voiceId ?? "", request.speed, request.text]),
    )
    .digest("hex")
    .slice(0, 48);
  return `tts/${hash}.mp3`;
}

async function readCachedAudio(pathname: string) {
  if (!blobConfigured()) return null;
  try {
    const blob = await head(pathname);
    return blob?.url ?? null;
  } catch {
    return null;
  }
}

async function writeCachedAudio(pathname: string, audio: Uint8Array, contentType: string) {
  if (!blobConfigured()) return null;
  try {
    const blob = await put(pathname, Buffer.from(audio), {
      access: "public",
      contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 60 * 60 * 24 * 30,
    });
    return blob.url;
  } catch (error) {
    console.error(
      "[tts] Could not cache audio in Blob storage:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// Fish Audio
// ---------------------------------------------------------------------------

type FishAttempt = { ok: true; audio: Uint8Array } | { ok: false; status: number };

async function requestFishAudio(
  request: NormalizedRequest,
  token: string,
  model: string,
  voiceId: string | undefined,
): Promise<FishAttempt> {
  try {
    const response = await fetch(FISH_TTS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        model,
      },
      body: JSON.stringify({
        text: request.text,
        format: "mp3",
        latency: "balanced",
        language: request.lang,
        ...(voiceId ? { reference_id: voiceId } : {}),
        ...(request.speed !== 1 ? { prosody: { speed: request.speed } } : {}),
      }),
      signal: AbortSignal.timeout(FISH_TIMEOUT_MS),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith("audio/")) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, status: 502 };
    }
    const audio = new Uint8Array(await response.arrayBuffer());
    if (!audio.byteLength || audio.byteLength > MAX_AUDIO_BYTES) return { ok: false, status: 502 };
    return { ok: true, audio };
  } catch {
    return { ok: false, status: 0 };
  }
}

async function synthesizeWithFish(
  request: NormalizedRequest,
  tokenStatus: TtsTokenReport[],
): Promise<AudioResult | null> {
  for (const [tokenIndex, token] of request.tokens.entries()) {
    for (const model of FISH_MODELS) {
      let attempt = await requestFishAudio(request, token, model, request.voiceId);
      if (!attempt.ok && attempt.status === 400 && request.voiceId) {
        // A stale reference voice should not block the token: retry with the default voice.
        attempt = await requestFishAudio(request, token, model, undefined);
      }

      if (attempt.ok) {
        tokenStatus[tokenIndex] = { index: tokenIndex, status: "ok" };
        return { audio: attempt.audio, contentType: "audio/mpeg", engine: "fish", model };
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
      // A bad model/voice request may succeed with the next model; keep the last status as error.
      tokenStatus[tokenIndex] = { index: tokenIndex, status: "error" };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Microsoft Edge neural voices (free, no API key)
// ---------------------------------------------------------------------------

type EdgeVoice = { ShortName: string; Locale: string; Status?: string };

let edgeVoicesPromise: Promise<EdgeVoice[]> | null = null;

async function loadEdgeVoices() {
  if (!edgeVoicesPromise) {
    const client = new MsEdgeTTS();
    edgeVoicesPromise = client
      .getVoices()
      .then((voices) => voices as EdgeVoice[])
      .catch((error: unknown) => {
        edgeVoicesPromise = null;
        throw error;
      })
      .finally(() => client.close());
  }
  return edgeVoicesPromise;
}

const DEFAULT_EDGE_REGIONS: Record<string, string> = {
  ar: "SA",
  cs: "CZ",
  da: "DK",
  de: "DE",
  el: "GR",
  en: "US",
  es: "ES",
  fa: "IR",
  fi: "FI",
  fr: "FR",
  he: "IL",
  hi: "IN",
  hu: "HU",
  id: "ID",
  it: "IT",
  ja: "JP",
  ko: "KR",
  ms: "MY",
  nl: "NL",
  no: "NO",
  pl: "PL",
  pt: "BR",
  ro: "RO",
  ru: "RU",
  sk: "SK",
  sv: "SE",
  th: "TH",
  tr: "TR",
  uk: "UA",
  ur: "PK",
  vi: "VN",
  zh: "CN",
};

async function resolveEdgeVoice(language: string) {
  const voices = await loadEdgeVoices();
  const lower = language.toLowerCase();
  const [base, region] = lower.split("-");
  // "Multilingual" voices are listed as GA but close the socket without audio far
  // too often, so only dedicated single-language voices are used here.
  const usable = voices.filter(
    (voice) => voice.Status !== "Deprecated" && !/Multilingual/i.test(voice.ShortName),
  );
  const find = (locale: string) =>
    usable.find((voice) => voice.Locale.toLowerCase() === locale)?.ShortName;

  const preferred = [region ? `${base}-${region}` : undefined, DEFAULT_EDGE_REGIONS[base] ? `${base}-${DEFAULT_EDGE_REGIONS[base]}` : undefined];
  for (const locale of preferred) {
    if (!locale) continue;
    const voice = find(locale);
    if (voice) return voice;
  }
  const regional = usable.find((voice) => voice.Locale.toLowerCase().startsWith(`${base}-`));
  if (regional) return regional.ShortName;
  throw new Error(`Edge speech does not support the language "${language}".`);
}

type AudioStream = {
  on(event: "data", listener: (chunk: Buffer | Uint8Array) => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  destroy?: () => void;
};

function collectAudioStream(stream: AudioStream): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      finish(() => {
        stream.destroy?.();
        reject(new Error("Edge speech timed out."));
      });
    }, EDGE_TIMEOUT_MS);

    stream.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    stream.on("error", (error) => finish(() => reject(error)));
    stream.on("close", () => {
      const audio = Buffer.concat(chunks);
      if (!audio.byteLength) finish(() => reject(new Error("Edge speech returned no audio.")));
      else finish(() => resolve(new Uint8Array(audio)));
    });
  });
}

function escapeXml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function edgeRate(speed: number) {
  const percent = Math.round((speed - 1) * 100);
  return `${percent >= 0 ? "+" : "-"}${Math.abs(percent)}%`;
}

async function synthesizeWithEdge(request: NormalizedRequest): Promise<Uint8Array> {
  const voice = await resolveEdgeVoice(request.lang);
  const client = new MsEdgeTTS({ connectionTimeoutMs: 8_000, synthesisTimeoutMs: EDGE_TIMEOUT_MS });
  try {
    await client.setMetadata(voice, EDGE_AUDIO_FORMAT);
    const { audioStream } = client.toStream(
      escapeXml(request.text),
      request.speed === 1 ? undefined : { rate: edgeRate(request.speed) },
    );
    return await collectAudioStream(audioStream as unknown as AudioStream);
  } finally {
    client.close();
  }
}

// ---------------------------------------------------------------------------
// Google Translate voice (free, no API key, short phrases only)
// ---------------------------------------------------------------------------

function splitForGoogle(text: string, maxChars: number) {
  const parts: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    if (word.length > maxChars) {
      if (current) {
        parts.push(current);
        current = "";
      }
      for (let index = 0; index < word.length; index += maxChars) {
        parts.push(word.slice(index, index + maxChars));
      }
      continue;
    }
    if (current && current.length + 1 + word.length > maxChars) {
      parts.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) parts.push(current);
  return parts;
}

async function synthesizeWithGoogle(request: NormalizedRequest): Promise<Uint8Array> {
  const googleLang = request.lang.split("-")[0] || "en";
  const buffers: Buffer[] = [];
  for (const part of splitForGoogle(request.text, GOOGLE_TTS_CHUNK_CHARS)) {
    const params = new URLSearchParams({
      ie: "UTF-8",
      client: "tw-ob",
      tl: googleLang,
      q: part,
      total: "1",
      idx: "0",
      textlen: String(part.length),
      prev: "input",
    });
    const response = await fetch(`https://translate.google.com/translate_tts?${params}`, {
      headers: { "user-agent": GOOGLE_TTS_USER_AGENT, accept: "*/*" },
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Google speech is unavailable.");
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.byteLength) throw new Error("Google speech returned no audio.");
    buffers.push(buffer);
  }
  return new Uint8Array(Buffer.concat(buffers));
}

// ---------------------------------------------------------------------------
// Request orchestration
// ---------------------------------------------------------------------------

async function storeAndRespond(
  request: NormalizedRequest,
  scope: "fish" | "free",
  result: AudioResult,
  tokenStatus: TtsTokenReport[],
): Promise<TtsResult> {
  const audioUrl = await writeCachedAudio(
    audioCachePath(request, scope),
    result.audio,
    result.contentType,
  );
  return {
    ok: true,
    audioUrl,
    audio: audioUrl ? null : result.audio,
    contentType: result.contentType,
    engine: result.engine,
    model: result.model,
    cached: false,
    tokenStatus,
  };
}

function cachedResponse(audioUrl: string, tokenStatus: TtsTokenReport[]): TtsResult {
  return {
    ok: true,
    audioUrl,
    audio: null,
    contentType: "audio/mpeg",
    engine: "cache",
    cached: true,
    tokenStatus,
  };
}

export async function synthesizeSpeech(
  body: unknown,
  options: { clientKey?: string } = {},
): Promise<TtsResult> {
  let request: NormalizedRequest;
  try {
    request = normalizeRequest((body ?? {}) as TtsRequestBody);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : "Invalid speech request.",
      tokenStatus: [],
    };
  }
  if (options.clientKey && !allowRequest(options.clientKey)) {
    return {
      ok: false,
      status: 429,
      error: "Too many speech requests. Please wait a moment and try again.",
      tokenStatus: [],
    };
  }

  const tokenStatus: TtsTokenReport[] = request.tokens.map((_, index) => ({
    index,
    status: "unused",
  }));

  // Cached audio costs no provider credits, so reuse it before calling out.
  const freeCached = await readCachedAudio(audioCachePath(request, "free"));
  if (freeCached) return cachedResponse(freeCached, tokenStatus);
  if (request.tokens.length) {
    const fishCached = await readCachedAudio(audioCachePath(request, "fish"));
    if (fishCached) return cachedResponse(fishCached, tokenStatus);
  }

  let fishAttempted = false;
  let edgeError: unknown;
  let googleError: unknown;

  for (const engine of request.engineOrder) {
    if (engine === "fish") {
      if (!request.tokens.length) continue;
      fishAttempted = true;
      const fish = await synthesizeWithFish(request, tokenStatus);
      if (fish) return storeAndRespond(request, "fish", fish, tokenStatus);
      continue;
    }
    if (engine === "edge") {
      try {
        const audio = await synthesizeWithEdge(request);
        return await storeAndRespond(
          request,
          "free",
          { audio, contentType: "audio/mpeg", engine: "edge" },
          tokenStatus,
        );
      } catch (error) {
        edgeError = error;
        continue;
      }
    }
    if (engine === "google") {
      try {
        const audio = await synthesizeWithGoogle(request);
        return await storeAndRespond(
          request,
          "free",
          { audio, contentType: "audio/mpeg", engine: "google" },
          tokenStatus,
        );
      } catch (error) {
        googleError = error;
      }
    }
  }

  if (edgeError) {
    console.error(
      "[tts] Edge speech failed:",
      edgeError instanceof Error ? edgeError.message : edgeError,
    );
  }
  if (googleError) {
    console.error(
      "[tts] Google speech failed:",
      googleError instanceof Error ? googleError.message : googleError,
    );
  }
  return {
    ok: false,
    status: 502,
    error: fishAttempted
      ? "Speech is unavailable: the saved Fish Audio tokens have no credit left and the free voices could not be reached."
      : "Speech is unavailable right now. The free voices could not be reached; an offline Piper voice will be used instead when one is downloaded.",
    tokenStatus,
  };
}
