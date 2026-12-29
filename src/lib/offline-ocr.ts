import initWasm, { LiteParse, OcriaNano } from "@llamaindex/liteparse-wasm";
import wasmUrl from "@llamaindex/liteparse-wasm/liteparse_wasm_bg.wasm?url";
import { invoke, isTauriRuntime } from "@/lib/native/tauri";

// Tune the OCR overlay here: a font-size multiplier and a page-coordinate pixel offset.
const OCR_FONT_SIZE_RATIO = 0.8;
const OCR_TOP_OFFSET_PX = 0;

let modelPromise: Promise<OcriaNano> | null = null;
let wasmPromise: Promise<unknown> | null = null;
let imageParserPromise: Promise<LiteParse> | null = null;

async function getOcrModel() {
  wasmPromise ??= initWasm({ module_or_path: wasmUrl });
  await wasmPromise;
  modelPromise ??= OcriaNano.fromUrl({
    baseUrl: "/ocria-nano",
    scripts: ["latin", "rtl"],
    layout: true,
    verify: false,
  }).catch((error: unknown) => {
    modelPromise = null;
    throw error;
  });
  return modelPromise;
}

async function getImageParser() {
  imageParserPromise ??= getOcrModel().then((model) => LiteParse.withOcriaNano({
    ocrEnabled: true,
    ocrLanguage: "eng",
    outputFormat: "json",
    extractBlocks: true,
    quiet: true,
    dpi: 120,
  }, model)).catch((error: unknown) => {
    imageParserPromise = null;
    throw error;
  });
  return imageParserPromise;
}

type OfflineOcrPart = {
  text: string;
  rect: { left: number; top: number; width: number; height: number };
  fontSize: number;
};

type OfflineOcrItem = {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  parts: OfflineOcrPart[];
};

type OfflineOcrResult = {
  text: string;
  items: OfflineOcrItem[];
};

export async function recognizePageImage(image: Blob, pageWidth: number, pageHeight: number): Promise<OfflineOcrResult> {
  const parser = await getImageParser();
  const bytes = new Uint8Array(await image.arrayBuffer());
  const result = await parser.parse(bytes);
  const parsedPage = result.pages[0];
  if (!parsedPage) return { text: "", items: [] };

  // Native builds group text items in Rust (src-tauri/crates/morio-core/src/ocr/layout.rs).
  // OCRia Nano inference itself stays in the shared WASM engine on every target.
  if (isTauriRuntime()) {
    const rawBlocks = (parsedPage as typeof parsedPage & {
      blocks?: Array<Record<string, unknown>>;
    }).blocks ?? [];
    return invoke<OfflineOcrResult>("ocr_group_layout", {
      page: {
        width: parsedPage.width,
        height: parsedPage.height,
        textItems: parsedPage.textItems.map((item) => ({
          text: item.text,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          fontSize: item.fontSize ?? null,
        })),
        blocks: rawBlocks.map((block) => {
          const indices = block.textItemIndices ?? (block as unknown as Record<string, unknown>).text_item_indices;
          return {
            kind: typeof block.kind === "string" ? block.kind : null,
            textItemIndices: Array.isArray(indices) ? indices : null,
          };
        }),
      },
      pageWidth,
      pageHeight,
      fontSizeRatio: OCR_FONT_SIZE_RATIO,
      topOffsetPx: OCR_TOP_OFFSET_PX,
    });
  }

  const scaleX = pageWidth / Math.max(parsedPage.width, 1);
  const scaleY = pageHeight / Math.max(parsedPage.height, 1);
  const lines = parsedPage.textItems.map((item) => {
    const detectedFontSize = (item.fontSize ?? item.height ?? 12) * scaleY;
    return {
      text: item.text.replace(/\s+/g, " ").trim(),
      left: item.x * scaleX,
      top: item.y * scaleY + OCR_TOP_OFFSET_PX,
      width: item.width * scaleX,
      height: item.height * scaleY,
      fontSize: Math.max(detectedFontSize * OCR_FONT_SIZE_RATIO, 5),
    };
  });
  const layoutBlocks = (parsedPage as typeof parsedPage & {
    blocks?: Array<Record<string, unknown>>;
  }).blocks ?? [];
  const groups: number[][] = [];
  const used = new Set<number>();

  for (const block of layoutBlocks) {
    if (block.kind === "figure" || block.kind === "rule") continue;
    const indices = block.textItemIndices ?? block.text_item_indices;
    if (!Array.isArray(indices)) continue;
    const seen = new Set<number>();
    const group = indices.filter((index): index is number => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= lines.length ||
        !lines[index]?.text ||
        used.has(index) ||
        seen.has(index)
      ) {
        return false;
      }
      seen.add(index);
      return true;
    });
    if (group.length) {
      group.forEach((index) => used.add(index));
      groups.push(group);
    }
  }
  lines.forEach((line, index) => {
    if (line.text && !used.has(index)) groups.push([index]);
  });

  const items: OfflineOcrItem[] = groups.map((indices) => {
    const rtl = indices.filter((index) => /[\u0600-\u06ff]/.test(lines[index].text)).length * 2 >= indices.length;
    const ordered = indices.map((index) => ({ ...lines[index], index })).sort((left, right) => {
      const verticalDifference = left.top - right.top;
      if (Math.abs(verticalDifference) > 0.5 * Math.min(left.height, right.height)) return verticalDifference;
      return rtl ? right.left - left.left : left.left - right.left;
    });
    let text = "";
    for (const line of ordered) {
      if (!text) text = line.text;
      else if (/[A-Za-z]-$/.test(text) && /^[a-z]/.test(line.text)) text = text.slice(0, -1) + line.text;
      else text += ` ${line.text}`;
    }
    const left = Math.min(...ordered.map((line) => line.left));
    const top = Math.min(...ordered.map((line) => line.top));
    const right = Math.max(...ordered.map((line) => line.left + line.width));
    const bottom = Math.max(...ordered.map((line) => line.top + line.height));
    return {
      text,
      left,
      top,
      width: right - left,
      height: bottom - top,
      fontSize: Math.max(5, Math.min(...ordered.map((line) => line.fontSize))),
      parts: ordered.map((line) => ({
        text: line.text,
        rect: { left: line.left, top: line.top, width: line.width, height: line.height },
        fontSize: line.fontSize,
      })),
    };
  });
  return { text: items.map((item) => item.text).join("\n\n"), items };
}
