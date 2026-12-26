import { splitSpeechText } from "@/lib/speech-text";

export type TranslationCategory = "paragraph" | "selection";

export type TranslationBlock = {
  id: string;
  category: TranslationCategory;
  text: string;
};

export type TranslateInput = {
  blocks: TranslationBlock[];
  sourceLang: string;
  targetLang: string;
};

export type TranslateResult =
  | { ok: true; blocks: TranslationBlock[]; detected?: string }
  | { ok: false; error: string };

type NormalizedRequest = {
  blocks: TranslationBlock[];
  sourceLang: string;
  targetLang: string;
};

const MAX_BLOCKS = 250;
const MAX_BATCH_CHARACTERS = 30000;
const LANGUAGE_CODE = /^(?:auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/i;
const GOOGLE_TRANSLATE_URL = "https://translate.googleapis.com/translate_a/single";
const MYMEMORY_TRANSLATE_URL = "https://api.mymemory.translated.net/get";
const GOOGLE_TIMEOUT_MS = 20_000;
const MYMEMORY_TIMEOUT_MS = 20_000;
const MYMEMORY_MAX_CHARS = 450;
const MYMEMORY_CONCURRENCY = 4;

function normalizePersianUnicode(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ـ/g, "");
}

function normalizeRequest(input: TranslateInput): NormalizedRequest {
  const sourceLang = typeof input?.sourceLang === "string" ? input.sourceLang : "en";
  const targetLang = typeof input?.targetLang === "string" ? input.targetLang : "fa";
  const rawBlocks = Array.isArray(input?.blocks) ? input.blocks : [];

  if (!LANGUAGE_CODE.test(sourceLang) || !LANGUAGE_CODE.test(targetLang)) {
    throw new Error("Invalid source or target language.");
  }
  if (!rawBlocks.length || rawBlocks.length > MAX_BLOCKS) {
    throw new Error("Invalid number of segments.");
  }

  const ids = new Set<string>();
  const blocks = rawBlocks.map((value, index): TranslationBlock => {
    if (!value || typeof value !== "object") throw new Error("Invalid segment.");
    const item = value as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : String(index);
    const category = item.category === "selection" ? "selection" : "paragraph";
    const text = typeof item.text === "string" ? normalizePersianUnicode(item.text).trim() : "";
    if (!id || id.length > 80 || ids.has(id) || !text) {
      throw new Error("Invalid segment id or text.");
    }
    ids.add(id);
    return { id, category, text };
  });

  const characterCount = blocks.reduce((total, block) => total + block.text.length, 0);
  if (characterCount > MAX_BATCH_CHARACTERS) {
    throw new Error("Page text is too long for one request.");
  }

  return { blocks, sourceLang, targetLang };
}

function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// Google Translate (free, no token; the endpoint allows direct browser calls)
// ---------------------------------------------------------------------------

async function requestGoogleTranslation(text: string, sourceLang: string, targetLang: string) {
  const params = new URLSearchParams({
    client: "gtx",
    sl: sourceLang,
    tl: targetLang,
    dt: "t",
    q: text,
  });
  const response = await fetchWithTimeout(
    GOOGLE_TRANSLATE_URL,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: params,
    },
    GOOGLE_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`Google Translate is unavailable (${response.status}).`);

  const payload = (await response.json()) as unknown[];
  const segments = Array.isArray(payload?.[0]) ? payload[0] : [];
  const textResult = segments
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""))
    .join("")
    .trim();
  if (!textResult) throw new Error("Google Translate returned an empty response.");
  return { text: textResult, detected: typeof payload[2] === "string" ? payload[2] : undefined };
}

async function translateWithGoogle(input: NormalizedRequest) {
  const { blocks, sourceLang, targetLang } = input;
  const nonce = Math.random().toString(36).slice(2, 12).toUpperCase();
  const markers = blocks.map((_block, index) => ({
    start: `MORIO${nonce}BLOCKSTART${index}XQ`,
    end: `MORIO${nonce}BLOCKEND${index}XQ`,
  }));
  const markedText = blocks
    .map((block, index) => `${markers[index].start}\n${block.text}\n${markers[index].end}`)
    .join("\n\n");

  const result = await requestGoogleTranslation(markedText, sourceLang, targetLang);
  let cursor = 0;
  const translatedBlocks: TranslationBlock[] = [];
  let markersPreserved = true;
  for (const [index, block] of blocks.entries()) {
    const startIndex = result.text.indexOf(markers[index].start, cursor);
    if (startIndex < 0) {
      markersPreserved = false;
      break;
    }
    const contentStart = startIndex + markers[index].start.length;
    const endIndex = result.text.indexOf(markers[index].end, contentStart);
    if (endIndex < 0) {
      markersPreserved = false;
      break;
    }
    cursor = endIndex + markers[index].end.length;
    translatedBlocks.push({ ...block, text: result.text.slice(contentStart, endIndex).trim() });
  }

  if (!markersPreserved) {
    const markerPattern = /MORIO\w*BLOCK(?:START|END)\d+XQ/g;
    const paragraphs = result.text
      .replace(markerPattern, "")
      .split(/\n\s*\n/)
      .map((text) => text.trim())
      .filter(Boolean);
    if (paragraphs.length !== blocks.length) {
      throw new Error("Google Translate returned an incomplete response.");
    }
    return {
      blocks: blocks.map((block, index) => ({ ...block, text: paragraphs[index] })),
      detected: result.detected,
    };
  }

  return { blocks: translatedBlocks, detected: result.detected };
}

// ---------------------------------------------------------------------------
// MyMemory (free, no token, no signup) — fallback when Google is unreachable
// ---------------------------------------------------------------------------

function decodeHtmlEntities(text: string) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)));
}

async function requestMyMemoryPart(text: string, source: string, target: string) {
  const params = new URLSearchParams({ q: text, langpair: `${source}|${target}` });
  const response = await fetchWithTimeout(
    `${MYMEMORY_TRANSLATE_URL}?${params}`,
    { headers: { Accept: "application/json" } },
    MYMEMORY_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`MyMemory is unavailable (${response.status}).`);
  const payload = (await response.json()) as {
    responseData?: { translatedText?: unknown };
    responseStatus?: unknown;
    quotaFinished?: unknown;
  };
  const raw =
    typeof payload?.responseData?.translatedText === "string"
      ? payload.responseData.translatedText
      : "";
  const translated = decodeHtmlEntities(raw).trim();
  if (
    !translated ||
    payload.quotaFinished === true ||
    (typeof payload.responseStatus === "number" && payload.responseStatus !== 200) ||
    /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(translated)
  ) {
    throw new Error("MyMemory has no translation for this text.");
  }
  return translated;
}

async function translateWithMyMemory(input: NormalizedRequest) {
  const { blocks, sourceLang, targetLang } = input;
  if (sourceLang === "auto") throw new Error("MyMemory needs a known source language.");
  const source = sourceLang.split("-")[0] || "en";
  const target = targetLang.split("-")[0] || "fa";

  const tasks: Array<{ key: string; text: string }> = [];
  for (const [blockIndex, block] of blocks.entries()) {
    for (const [partIndex, text] of splitSpeechText(block.text, MYMEMORY_MAX_CHARS).entries()) {
      tasks.push({ key: `${blockIndex}:${partIndex}`, text });
    }
  }
  const parts = new Map<string, string>();
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(MYMEMORY_CONCURRENCY, tasks.length) },
    async () => {
      while (cursor < tasks.length) {
        const task = tasks[cursor];
        cursor += 1;
        parts.set(task.key, await requestMyMemoryPart(task.text, source, target));
      }
    },
  );
  await Promise.all(workers);

  return {
    blocks: blocks.map((block, blockIndex) => {
      const pieces = splitSpeechText(block.text, MYMEMORY_MAX_CHARS);
      const text = pieces
        .map((_piece, partIndex) => parts.get(`${blockIndex}:${partIndex}`) ?? "")
        .filter(Boolean)
        .join(" ");
      if (!text) throw new Error("MyMemory returned an empty response.");
      return { ...block, text };
    }),
  };
}

// ---------------------------------------------------------------------------
// Public API: Google first, MyMemory as the free fallback
// ---------------------------------------------------------------------------

async function requestTranslation(input: TranslateInput): Promise<TranslateResult> {
  let normalized: NormalizedRequest;
  try {
    normalized = normalizeRequest(input);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid translation request.",
    };
  }

  const failures: string[] = [];
  try {
    return { ok: true, ...(await translateWithGoogle(normalized)) };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : "Google Translate failed.");
  }
  try {
    return { ok: true, ...(await translateWithMyMemory(normalized)) };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : "MyMemory failed.");
  }

  return {
    ok: false,
    error: `Translation is unavailable right now. ${failures[failures.length - 1] ?? "Check your connection."}`,
  };
}

export function translateBatchText(input: TranslateInput) {
  return requestTranslation(input);
}

export async function translateText(input: {
  text: string;
  sourceLang: string;
  targetLang: string;
}) {
  const result = await requestTranslation({
    sourceLang: input.sourceLang,
    targetLang: input.targetLang,
    blocks: [{ id: "selection", category: "selection", text: input.text }],
  });
  if (!result.ok) return result;
  const translated = result.blocks[0]?.text;
  if (!translated) return { ok: false as const, error: "Translation was empty." };
  return { ok: true as const, text: translated, detected: result.detected };
}
