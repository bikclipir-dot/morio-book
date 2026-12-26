import { CapacitorHttp } from "@capacitor/core";
import { isAndroidApp } from "@/lib/native-offline";
import { streamPiperWebSpeech } from "@/lib/piper-web";
import {
  DEFAULT_CLOUD_ENGINE_ORDER,
  normalizeCloudEngineOrder,
  type CloudEnginePriority,
} from "@/lib/speech-engines";
import { splitSpeechText } from "@/lib/speech-text";

export type TtsTokenStatus = "ok" | "invalid" | "exhausted" | "rate_limited" | "error" | "unused";
export type CloudSpeechEngine = "fish" | "edge" | "google" | "cache";
export type SpeechChunkEngine = CloudSpeechEngine | "piper";
export type SpeechEnginePreference = "auto" | "piper";
export type { CloudEnginePriority };

export type TtsTokenReport = { index: number; status: TtsTokenStatus };
export type SpeechTokenOutcome = { value: string; status: TtsTokenStatus };

export type SpeechChunk = { url: string; engine: SpeechChunkEngine; model?: string };

export type SpeechStreamInput = {
  text: string;
  lang: string;
  engine: SpeechEnginePreference;
  tokens: string[];
  engineOrder?: CloudEnginePriority[];
  fishVoiceId?: string;
  piperLanguage: string;
  piperVoiceId?: string;
  onTokenOutcome?: (outcomes: SpeechTokenOutcome[]) => void;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

type CloudChunkInput = {
  text: string;
  lang: string;
  tokens: string[];
  engineOrder: CloudEnginePriority[];
  voiceId?: string;
};

type CloudChunkResult =
  | {
      ok: true;
      audioUrl: string;
      engine: CloudSpeechEngine;
      model?: string;
      cached: boolean;
      tokenStatus: TtsTokenReport[];
    }
  | { ok: false; error: string; tokenStatus: TtsTokenReport[] };

const FISH_TTS_URL = "https://api.fish.audio/v1/tts";
// Mirrors server/tts-service.ts: only free developer-tier models are used.
const FISH_MODELS = ["s3-pro-free", "s2.1-pro-free"] as const;
const GOOGLE_TTS_CHUNK_CHARS = 180;
const GOOGLE_TTS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
// Above this size a single cloud request gets slow to start; longer texts are split.
const MAX_CLOUD_CHUNK_CHARS = 900;
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i;

function normalizeLanguage(lang: string) {
  const trimmed = lang.trim().toLowerCase();
  return trimmed && trimmed !== "auto" && LANGUAGE_PATTERN.test(trimmed) ? trimmed : "en";
}

function decodeBase64(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToAudioUrl(bytes: Uint8Array, contentType = "audio/mpeg") {
  return URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: contentType }));
}

function base64ToAudioUrl(data: unknown) {
  if (typeof data !== "string" || !data) return null;
  try {
    return bytesToAudioUrl(decodeBase64(data));
  } catch {
    return null;
  }
}

function parseTokenReports(payload: unknown, tokens: string[]): TtsTokenReport[] {
  if (!Array.isArray(payload)) return [];
  return payload
    .filter(
      (entry): entry is { index: number; status: TtsTokenStatus } =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as { index?: unknown }).index === "number" &&
        typeof (entry as { status?: unknown }).status === "string" &&
        (entry as { index: number }).index >= 0 &&
        (entry as { index: number }).index < tokens.length,
    )
    .map((entry) => ({ index: entry.index, status: entry.status }));
}

// ---------------------------------------------------------------------------
// Web and packaged desktop: the Nitro route owns tokens, model rotation and caching.
// ---------------------------------------------------------------------------

async function requestServerSpeech(input: CloudChunkInput): Promise<CloudChunkResult> {
  const response = await fetch("/api/tts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: input.text,
      lang: input.lang,
      tokens: input.tokens,
      voiceId: input.voiceId,
      engineOrder: input.engineOrder,
    }),
  });
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    audioUrl?: string | null;
    audioBase64?: string | null;
    engine?: string;
    model?: string | null;
    cached?: boolean;
    error?: string;
    tokenStatus?: unknown;
  } | null;
  if (!payload || typeof payload !== "object") {
    throw new Error("The speech service returned an unreadable response.");
  }
  const tokenStatus = parseTokenReports(payload.tokenStatus, input.tokens);
  if (payload.ok !== true) {
    return {
      ok: false,
      error: typeof payload.error === "string" && payload.error ? payload.error : "Speech is unavailable.",
      tokenStatus,
    };
  }

  const audioUrl =
    typeof payload.audioUrl === "string" && payload.audioUrl
      ? payload.audioUrl
      : base64ToAudioUrl(payload.audioBase64);
  if (!audioUrl) throw new Error("The speech service returned no audio.");

  const engine: CloudSpeechEngine =
    payload.engine === "fish" || payload.engine === "edge" || payload.engine === "google"
      ? payload.engine
      : "cache";
  return {
    ok: true,
    audioUrl,
    engine,
    model: typeof payload.model === "string" ? payload.model : undefined,
    cached: payload.cached === true,
    tokenStatus,
  };
}

// ---------------------------------------------------------------------------
// Android app: the WebView has no server route, so requests go through native HTTP.
// ---------------------------------------------------------------------------

type NativeFishAttempt = { ok: true; audioUrl: string } | { ok: false; status: number };

async function requestNativeFish(
  input: CloudChunkInput,
  token: string,
  model: string,
  voiceId?: string,
): Promise<NativeFishAttempt> {
  try {
    const response = await CapacitorHttp.post({
      url: FISH_TTS_URL,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        model,
      },
      data: {
        text: input.text,
        format: "mp3",
        latency: "balanced",
        language: input.lang,
        ...(voiceId ? { reference_id: voiceId } : {}),
      },
      responseType: "arraybuffer",
      connectTimeout: 15_000,
      readTimeout: 45_000,
    });
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, status: response.status };
    }
    const audioUrl = base64ToAudioUrl(response.data);
    return audioUrl ? { ok: true, audioUrl } : { ok: false, status: 502 };
  } catch {
    return { ok: false, status: 0 };
  }
}

async function requestNativeGoogle(input: CloudChunkInput): Promise<string | null> {
  const googleLang = input.lang.split("-")[0] || "en";
  const parts: Uint8Array[] = [];
  try {
    for (const text of splitSpeechText(input.text, GOOGLE_TTS_CHUNK_CHARS)) {
      const params = new URLSearchParams({
        ie: "UTF-8",
        client: "tw-ob",
        tl: googleLang,
        q: text,
        total: "1",
        idx: "0",
        textlen: String(text.length),
        prev: "input",
      });
      const response = await CapacitorHttp.get({
        url: `https://translate.google.com/translate_tts?${params}`,
        headers: { "User-Agent": GOOGLE_TTS_USER_AGENT, Accept: "*/*" },
        responseType: "arraybuffer",
        connectTimeout: 15_000,
        readTimeout: 20_000,
      });
      if (response.status !== 200 || typeof response.data !== "string" || !response.data) {
        return null;
      }
      parts.push(decodeBase64(response.data));
    }
  } catch {
    return null;
  }
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  if (!total) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return bytesToAudioUrl(merged);
}

async function requestAndroidFish(
  input: CloudChunkInput,
  tokenStatus: TtsTokenReport[],
): Promise<CloudChunkResult | null> {
  for (const [tokenIndex, token] of input.tokens.entries()) {
    for (const model of FISH_MODELS) {
      let attempt = await requestNativeFish(input, token, model, input.voiceId);
      if (!attempt.ok && attempt.status === 400 && input.voiceId) {
        attempt = await requestNativeFish(input, token, model, undefined);
      }
      if (attempt.ok) {
        tokenStatus[tokenIndex] = { index: tokenIndex, status: "ok" };
        return {
          ok: true,
          audioUrl: attempt.audioUrl,
          engine: "fish",
          model,
          cached: false,
          tokenStatus,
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
  return null;
}

async function requestAndroidSpeech(input: CloudChunkInput): Promise<CloudChunkResult> {
  const tokenStatus: TtsTokenReport[] = input.tokens.map((_, index) => ({
    index,
    status: "unused",
  }));

  let fishAttempted = false;
  for (const engine of input.engineOrder) {
    // The Android WebView path only reaches Fish Audio and Google; Edge is
    // server-side, so it is skipped here and tried on the web/desktop route.
    if (engine === "fish") {
      if (!input.tokens.length) continue;
      fishAttempted = true;
      const fish = await requestAndroidFish(input, tokenStatus);
      if (fish?.ok) return fish;
      continue;
    }
    if (engine === "google") {
      const googleUrl = await requestNativeGoogle(input);
      if (googleUrl) {
        return {
          ok: true,
          audioUrl: googleUrl,
          engine: "google",
          cached: false,
          tokenStatus,
        };
      }
    }
  }

  return {
    ok: false,
    error: fishAttempted
      ? "Fish Audio did not answer: the saved tokens have no credit left and the free Google voice is unavailable."
      : "The free Google voice is unavailable for this language.",
    tokenStatus,
  };
}

function requestCloudSpeech(input: CloudChunkInput) {
  return isAndroidApp() ? requestAndroidSpeech(input) : requestServerSpeech(input);
}

// ---------------------------------------------------------------------------
// Speech stream: cloud voices first, offline Piper as the fallback
// ---------------------------------------------------------------------------

function reportTokenOutcomes(
  input: SpeechStreamInput,
  reports: TtsTokenReport[],
  requestedTokens: string[],
) {
  if (!input.onTokenOutcome || !reports.length) return;
  input.onTokenOutcome(
    reports.map((report) => ({ value: requestedTokens[report.index], status: report.status })),
  );
}

function tokensForChunk(tokens: string[], statuses: Map<string, TtsTokenStatus>) {
  const rank = (token: string) => {
    const status = statuses.get(token);
    if (!status || status === "ok") return 0;
    if (status === "rate_limited" || status === "error") return 1;
    return 2;
  };
  return tokens
    .map((token, index) => ({ token, index }))
    .sort((first, second) => rank(first.token) - rank(second.token) || first.index - second.index)
    .map((entry) => entry.token);
}

async function* streamPiper(input: SpeechStreamInput, text: string) {
  for await (const audio of streamPiperWebSpeech(
    text,
    input.piperLanguage,
    input.piperVoiceId,
    input.onProgress,
  )) {
    if (input.signal?.aborted) return;
    yield { url: URL.createObjectURL(audio), engine: "piper" as const };
  }
}

/**
 * Yields playable audio chunks as they become ready. Cloud voices are tried
 * first (Fish Audio with the saved tokens, then free neural voices); whatever
 * cannot be voiced there is rendered with the offline Piper voice.
 */
export async function* streamSpeechAudio(input: SpeechStreamInput): AsyncGenerator<SpeechChunk> {
  const text = input.text.trim();
  if (!text) throw new Error("This text has nothing to read aloud.");

  if (input.engine === "piper") {
    yield* streamPiper(input, text);
    return;
  }

  const lang = normalizeLanguage(input.lang);
  const engineOrder = normalizeCloudEngineOrder(input.engineOrder ?? DEFAULT_CLOUD_ENGINE_ORDER);
  const cloudChunks = splitSpeechText(text, MAX_CLOUD_CHUNK_CHARS);
  const tokenStatuses = new Map<string, TtsTokenStatus>();
  let failure: Error | null = null;
  let remainingText = "";

  for (const [index, chunk] of cloudChunks.entries()) {
    if (input.signal?.aborted) return;
    try {
      const requestedTokens = tokensForChunk(input.tokens, tokenStatuses);
      const result = await requestCloudSpeech({
        text: chunk,
        lang,
        tokens: requestedTokens,
        engineOrder,
        voiceId: input.fishVoiceId,
      });
      for (const report of result.tokenStatus) {
        const token = requestedTokens[report.index];
        if (token && report.status !== "unused") tokenStatuses.set(token, report.status);
      }
      reportTokenOutcomes(input, result.tokenStatus, requestedTokens);
      if (!result.ok) {
        failure = new Error(result.error);
        remainingText = cloudChunks.slice(index).join(" ");
        break;
      }
      yield { url: result.audioUrl, engine: result.engine, model: result.model };
    } catch (error) {
      failure = error instanceof Error ? error : new Error("Speech is unavailable.");
      remainingText = cloudChunks.slice(index).join(" ");
      break;
    }
  }

  if (!failure) return;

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
