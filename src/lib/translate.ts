import { isAndroidApp, translateOnline } from "@/lib/native-offline";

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
  { ok: true; blocks: TranslationBlock[]; detected?: string } | { ok: false; error: string };

async function requestTranslation(input: TranslateInput): Promise<TranslateResult> {
  if (isAndroidApp()) return translateOnline(input);

  try {
    const response = await fetch("/api/translate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const payload = (await response.json()) as {
      ok?: boolean;
      error?: string;
      blocks?: unknown;
      detected?: string;
    };
    if (!response.ok || payload.ok !== true || !Array.isArray(payload.blocks)) {
      return {
        ok: false,
        error: payload.error || "Translation is unavailable. Try again.",
      };
    }
    const blocks = payload.blocks.filter(
      (block): block is TranslationBlock =>
        Boolean(block) &&
        typeof block === "object" &&
        typeof (block as TranslationBlock).id === "string" &&
        typeof (block as TranslationBlock).text === "string" &&
        typeof (block as TranslationBlock).category === "string",
    );
    if (blocks.length !== input.blocks.length) {
      return { ok: false, error: "Invalid translation response." };
    }
    return { ok: true, blocks, detected: payload.detected };
  } catch {
    return { ok: false, error: "Could not reach the translation service. Check your connection." };
  }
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
