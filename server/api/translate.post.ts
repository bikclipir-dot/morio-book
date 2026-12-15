import { defineEventHandler, readBody, setResponseStatus } from "h3";

type TranslationCategory = "paragraph" | "selection";
type TranslationBlock = { id: string; category: TranslationCategory; text: string };
type TranslationRequest = {
  blocks?: unknown;
  text?: unknown;
  sourceLang?: unknown;
  targetLang?: unknown;
};

const MAX_BLOCKS = 250;
const MAX_BATCH_CHARACTERS = 30000;
const LANGUAGE_CODE = /^(?:auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/i;

function normalizePersianUnicode(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ـ/g, "");
}

function normalizeRequest(body: TranslationRequest) {
  const sourceLang = typeof body?.sourceLang === "string" ? body.sourceLang : "en";
  const targetLang = typeof body?.targetLang === "string" ? body.targetLang : "fa";
  const rawBlocks = Array.isArray(body?.blocks)
    ? body.blocks
    : typeof body?.text === "string"
      ? [{ id: "selection", category: "selection", text: body.text }]
      : [];

  if (!LANGUAGE_CODE.test(sourceLang) || !LANGUAGE_CODE.test(targetLang)) {
    throw new Error("زبان مبدا یا مقصد معتبر نیست.");
  }
  if (!rawBlocks.length || rawBlocks.length > MAX_BLOCKS) {
    throw new Error("تعداد بخش‌های ترجمه معتبر نیست.");
  }

  const ids = new Set<string>();
  const blocks = rawBlocks.map((value, index): TranslationBlock => {
    if (!value || typeof value !== "object") throw new Error("ساختار بخش ترجمه معتبر نیست.");
    const item = value as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : String(index);
    const category = item.category === "selection" ? "selection" : "paragraph";
    const text = typeof item.text === "string" ? normalizePersianUnicode(item.text).trim() : "";
    if (!id || id.length > 80 || ids.has(id) || !text) {
      throw new Error("شناسه یا متن یکی از بخش‌های ترجمه معتبر نیست.");
    }
    ids.add(id);
    return { id, category, text };
  });

  const characterCount = blocks.reduce((total, block) => total + block.text.length, 0);
  if (characterCount > MAX_BATCH_CHARACTERS) {
    throw new Error("متن صفحه از سقف یک درخواست ترجمه بیشتر است.");
  }

  return { blocks, sourceLang, targetLang };
}

async function requestGoogleTranslation(text: string, sourceLang: string, targetLang: string) {
  const params = new URLSearchParams({
    client: "gtx",
    sl: sourceLang,
    tl: targetLang,
    dt: "t",
    q: text,
  });
  const response = await fetch("https://translate.googleapis.com/translate_a/single", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: params,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("سرویس ترجمه گوگل در دسترس نیست.");

  const payload = await response.json() as unknown[];
  const segments = Array.isArray(payload[0]) ? payload[0] : [];
  const textResult = segments
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""))
    .join("")
    .trim();
  if (!textResult) throw new Error("پاسخ ترجمه گوگل خالی بود.");
  return { text: textResult, detected: typeof payload[2] === "string" ? payload[2] : undefined };
}

export async function translateRequest(body: TranslationRequest) {
  const { blocks, sourceLang, targetLang } = normalizeRequest(body);
  const nonce = Math.random().toString(36).slice(2, 12).toUpperCase();
  const markers = blocks.map((_block, index) => ({
    start: `MORIO${nonce}BLOCKSTART${index}XQ`,
    end: `MORIO${nonce}BLOCKEND${index}XQ`,
  }));
  const markedText = blocks.map((block, index) =>
    `${markers[index].start}\n${block.text}\n${markers[index].end}`,
  ).join("\n\n");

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
      throw new Error("ترجمه دریافت شد اما دسته‌بندی بخش‌های آن کامل نیست.");
    }
    return {
      blocks: blocks.map((block, index) => ({ ...block, text: paragraphs[index] })),
      detected: result.detected,
    };
  }

  return { blocks: translatedBlocks, detected: result.detected };
}

export default defineEventHandler(async (event) => {
  try {
    const body = await readBody<TranslationRequest>(event) ?? {};
    const result = await translateRequest(body);
    return { ok: true, ...result };
  } catch (error) {
    setResponseStatus(event, 502);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "ترجمه در حال حاضر در دسترس نیست.",
    };
  }
});
