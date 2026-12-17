import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type WheelEvent } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { cn } from "@/lib/utils";

export type OverlayRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type SelectionPayload = {
  text: string;
  mouseX: number;
  mouseY: number;
  rects: OverlayRect[];
};

export type PdfBookmark = {
  title: string;
  page: number | null;
  children: PdfBookmark[];
};

export type TextBlock = {
  text: string;
  rect: OverlayRect;
  parts?: Array<{ text: string; rect: OverlayRect; fontSize?: number }>;
  paragraphSignature?: string;

  fontSize: number;
  fontFamily: string;
  fontWeight: string;
  fontStyle: string;
  color: string;
};

const MONO_OCR_FONT = '"Kawkab Mono", "roboto", "Noto Sans Mono", monospace';
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function countGraphemes(text: string) {
  return Array.from(graphemeSegmenter.segment(text)).length;
}

function distributeTranslationByLine(translation: string, sourceWeights: number[]) {
  if (!sourceWeights.length) return [];
  const tokens = translation.match(/\S+\s*/gu) ?? [translation];
  const chunks = sourceWeights.map(() => "");
  const totalWeight = sourceWeights.reduce((sum, weight) => sum + weight, 0);
  const translationLength = Math.max(1, countGraphemes(translation));
  let consumedLength = 0;

  for (const token of tokens) {
    const tokenLength = countGraphemes(token);
    const midpoint = (consumedLength + tokenLength / 2) / translationLength;
    let cumulativeWeight = 0;
    let targetIndex = sourceWeights.length - 1;
    for (let index = 0; index < sourceWeights.length; index += 1) {
      cumulativeWeight += sourceWeights[index];
      if (midpoint <= cumulativeWeight / totalWeight) {
        targetIndex = index;
        break;
      }
    }
    chunks[targetIndex] += token;
    consumedLength += tokenLength;
  }

  return chunks;
}

function fitFontSize(text: string, width: number, height: number, fontFamily: string, fitHeight = true) {
  const context = document.createElement("canvas").getContext("2d");
  if (context) context.font = `100px ${fontFamily}`;
  const fontSize = context
    ? width / Math.max(context.measureText(text).width / 100, 0.01)
    : width / Math.max(1, countGraphemes(text));
  return fitHeight ? Math.min(height, fontSize) : fontSize;
}

type PdfViewerProps = {
  source: string | ArrayBuffer | null;
  page: number;
  zoom: number;
  pdfDarkMode: boolean;
  onZoomChange: (zoom: number) => void;
  onNumPages: (n: number) => void;
  onBookmarks?: (bookmarks: PdfBookmark[]) => void;
  onSelection: (payload: SelectionPayload | null) => void;
  onPageText?: (text: string) => void;
  onPageImage?: (image: Blob, pageWidth: number, pageHeight: number, pageNumber: number) => void;
  onTextItems?: (items: string[]) => void;
  onTextBlocks?: (blocks: TextBlock[], pageNumber: number) => void;
  onSwipePage?: (direction: "previous" | "next") => void;
  translatedBlocks?: Array<TextBlock & { translation: string }> | null;
  ocrBlocks?: TextBlock[];
  ocrRunning?: boolean;
  className?: string;
};

export function PdfViewer({
  source,
  page,
  zoom,
  pdfDarkMode,
  onZoomChange,
  onNumPages,
  onBookmarks,
  onSelection,
  onPageText,
  onPageImage,
  onTextItems,
  onTextBlocks,
  onSwipePage,
  translatedBlocks,
  ocrBlocks = [],
  ocrRunning = false,
  className,
}: PdfViewerProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const ocrLayerRef = useRef<HTMLDivElement>(null);
  const pdfRef = useRef<PDFDocumentProxy | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const onNumPagesRef = useRef(onNumPages);
  const onSelectionRef = useRef(onSelection);
  const onBookmarksRef = useRef(onBookmarks);
  const onPageTextRef = useRef(onPageText);
  const onTextItemsRef = useRef(onTextItems);
  const onPageImageRef = useRef(onPageImage);
  onPageImageRef.current = onPageImage;
  onNumPagesRef.current = onNumPages;
  onSelectionRef.current = onSelection;
  onBookmarksRef.current = onBookmarks;
  onPageTextRef.current = onPageText;
  onTextItemsRef.current = onTextItems;
  const onTextBlocksRef = useRef(onTextBlocks);
  onTextBlocksRef.current = onTextBlocks;

  const [status, setStatus] = useState<"empty" | "loading" | "ready" | "error">("empty");
  const [textLayerRevision, setTextLayerRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState({ width: 396, height: 612 });
  const [fitScale, setFitScale] = useState(1);
  const [viewWidth, setViewWidth] = useState(0);
  const [docGen, setDocGen] = useState(0);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      setViewWidth(Math.round(width));
    });
    ro.observe(el);
    setViewWidth(Math.round(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!source) {
      setStatus("empty");
      setError(null);
      pdfRef.current = null;
      return;
    }
    const src = source;
    let cancelled = false;
    let destroy: (() => void) | undefined;

    async function loadDoc() {
      setStatus("loading");
      setError(null);
      pdfRef.current = null;
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      const payload =
        typeof src === "string"
          ? { url: src }
          : { data: new Uint8Array(src.slice(0)) };
      const task = pdfjs.getDocument({
        ...payload,
        cMapUrl: "/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: "/standard_fonts/",
      });
      destroy = () => {
        void task.destroy();
      };
      try {
        const pdf = await task.promise;
        if (cancelled) return;
        pdfRef.current = pdf;
        onNumPagesRef.current(pdf.numPages);
        const outline = await pdf.getOutline();
        const resolveBookmarks = async (items: any[]): Promise<PdfBookmark[]> => Promise.all((items ?? []).map(async (item) => {
          let bookmarkPage: number | null = null;
          if (item.dest) {
            try {
              const destination = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
              const ref = destination?.[0];
              if (ref) bookmarkPage = (await pdf.getPageIndex(ref)) + 1;
            } catch {
              bookmarkPage = null;
            }
          }
          return { title: String(item.title ?? "Untitled"), page: bookmarkPage, children: await resolveBookmarks(item.items) };
        }));
        onBookmarksRef.current?.(await resolveBookmarks(outline ?? []));
        setDocGen((n) => n + 1);
      } catch {
        if (cancelled) return;
        setStatus("error");
        setError("We could not open this file");
      }
    }

    void loadDoc();
    return () => {
      cancelled = true;
      destroy?.();
      pdfRef.current = null;
    };
  }, [source]);

  useEffect(() => {
    const loaded = pdfRef.current;
    if (!loaded || viewWidth < 80) return;
    let cancelled = false;
    let ocrRenderTask: RenderTask | null = null;

    async function renderPage(doc: PDFDocumentProxy) {
      setStatus("loading");
      const pdfjs = await import("pdfjs-dist");
      const pageNum = Math.min(Math.max(1, page), doc.numPages);
      let pdfPage: PDFPageProxy;
      try {
        pdfPage = await doc.getPage(pageNum);
      } catch {
        if (!cancelled) {
          setStatus("error");
          setError("This page is unavailable");
        }
        return;
      }
      if (cancelled) return;

      const available = Math.max(260, viewWidth - 40);
      const fitScale = available / pdfPage.getViewport({ scale: 1 }).width;
      const viewport = pdfPage.getViewport({ scale: 1 });
      setFitScale(fitScale);
      setPageSize({ width: viewport.width, height: viewport.height });

      const canvas = canvasRef.current;
      const textLayerDiv = textLayerRef.current;
      const pageEl = pageRef.current;
      if (!canvas || !textLayerDiv || !pageEl) return;

      const outputScale = (window.devicePixelRatio || 1) * fitScale;
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      pageEl.style.setProperty("--total-scale-factor", "1");
      pageEl.style.width = `${Math.floor(viewport.width)}px`;
      pageEl.style.height = `${Math.floor(viewport.height)}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      renderTaskRef.current?.cancel();
      const transform =
        outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
  const renderTask = pdfPage.render({
  canvas,
  canvasContext: ctx,
  viewport,
  transform,
  });
  renderTaskRef.current = renderTask;

  try {
  await renderTask.promise;
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "RenderingCancelledException" || cancelled) return;
        setStatus("error");
        setError("The page could not be rendered");
        return;
      }
      if (cancelled) return;

      const textContent = await pdfPage.getTextContent();
      if (cancelled) return;
      const pageText = textContent.items
        .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      onPageTextRef.current?.(pageText);
      onTextItemsRef.current?.(
        textContent.items
          .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
          .filter(Boolean),
      );
      const ocrScale = Math.min(1.25, 1400 / Math.max(viewport.width, viewport.height));
      const ocrViewport = pdfPage.getViewport({ scale: ocrScale });
      const ocrCanvas = document.createElement("canvas");
      ocrCanvas.width = Math.max(1, Math.round(ocrViewport.width));
      ocrCanvas.height = Math.max(1, Math.round(ocrViewport.height));
      const ocrContext = ocrCanvas.getContext("2d");
      if (ocrContext) {
        const ocrTask = pdfPage.render({ canvas: ocrCanvas, canvasContext: ocrContext, viewport: ocrViewport });
        ocrRenderTask = ocrTask;
        try {
          await ocrTask.promise;
          if (!cancelled) {
            const image = await new Promise<Blob | null>((resolve) => ocrCanvas.toBlob(resolve, "image/png"));
            if (image && !cancelled) onPageImageRef.current?.(image, viewport.width, viewport.height, page);
          }
        } catch {
          // Keep the visible PDF usable when its dedicated OCR raster cannot be prepared.
        } finally {
          ocrCanvas.width = 0;
          ocrCanvas.height = 0;
        }
      }
      const blocks: TextBlock[] = [];
      let pendingLineBreak = false;
      for (const item of textContent.items) {
        const hasText = "str" in item && typeof item.str === "string" && Boolean(item.str.trim());
        if (!hasText) {
          pendingLineBreak ||= "hasEOL" in item && item.hasEOL === true;
          continue;
        }
        const style = textContent.styles[item.fontName];
        const [, , , scaleY, x, y] = item.transform;
        const fontSize = Math.max(8, Math.abs(scaleY));
        const itemBottom = y - (item.height || Math.abs(scaleY));
        const itemRight = x + item.width;
        const points = [
          viewport.convertToViewportPoint(x, itemBottom),
          viewport.convertToViewportPoint(itemRight, itemBottom),
          viewport.convertToViewportPoint(x, y),
          viewport.convertToViewportPoint(itemRight, y),
        ];
        const xs = points.map(([pointX]) => pointX);
        const ys = points.map(([, pointY]) => pointY);
        const left = Math.min(...xs);
        const top = Math.min(...ys);
        const right = Math.max(...xs);
        const bottom = Math.max(...ys);
        const rect = {
          left,
          top,
          width: right - left,
          height: Math.max(bottom - top, fontSize * 1.25),
        };
        const previous = blocks[blocks.length - 1];
        const currentSignature = `${item.fontName}:${style?.fontFamily ?? "sans-serif"}:${Math.round(fontSize)}`;
        const styleMatches = previous?.paragraphSignature === currentSignature;
        const previousLine = previous?.parts?.at(-1);
        const previousLineCenter = previousLine ? previousLine.rect.top + previousLine.rect.height / 2 : 0;
        const currentLineCenter = rect.top + rect.height / 2;
        const lineDistance = previousLine ? Math.abs(currentLineCenter - previousLineCenter) : 0;
        const sameLine = Boolean(previousLine && lineDistance <= Math.max(fontSize, previous?.fontSize ?? fontSize) * 0.55);
        const previousRight = previousLine ? previousLine.rect.left + previousLine.rect.width : 0;
        const currentRight = rect.left + rect.width;
        const horizontalGap = previousLine
          ? Math.max(0, rect.left - previousRight, previousLine.rect.left - currentRight)
          : 0;
        const previousBottom = previousLine ? previousLine.rect.top + previousLine.rect.height : 0;
        const verticalGap = previousLine
          ? Math.max(0, rect.top - previousBottom, previousLine.rect.top - (rect.top + rect.height))
          : 0;
        const distantText = Boolean(previousLine && (
          (sameLine && horizontalGap > Math.max(fontSize * 1.5, 10)) ||
          (!sameLine && verticalGap > Math.max(fontSize * 0.65, 6))
        ));
        const paragraphBoundary = Boolean(previous && ((!styleMatches && pendingLineBreak) || distantText));
        const sameParagraph = previous && !paragraphBoundary;
        if (sameParagraph) {
          previous.text = `${previous.text} ${item.str}`.replace(/\s+/g, " ").trim();
          const previousRight = previous.rect.left + previous.rect.width;
          const previousBottom = previous.rect.top + previous.rect.height;
          const currentRight = rect.left + rect.width;
          const currentBottom = rect.top + rect.height;
          const mergedLeft = Math.min(previous.rect.left, rect.left);
          const mergedTop = Math.min(previous.rect.top, rect.top);
          previous.rect = {
            left: mergedLeft,
            top: mergedTop,
            width: Math.max(previousRight, currentRight) - mergedLeft,
            height: Math.max(previousBottom, currentBottom) - mergedTop,
          };
          previous.parts ??= [{ text: previous.text, rect: previous.rect }];
          const lastPart = previous.parts.at(-1);
          if (pendingLineBreak || !sameLine || !lastPart) {
            previous.parts.push({ text: item.str.trim(), rect });
          } else {
            lastPart.text = `${lastPart.text} ${item.str}`.replace(/\s+/g, " ").trim();
            const right = Math.max(lastPart.rect.left + lastPart.rect.width, rect.left + rect.width);
            const bottom = Math.max(lastPart.rect.top + lastPart.rect.height, rect.top + rect.height);
            const left = Math.min(lastPart.rect.left, rect.left);
            const top = Math.min(lastPart.rect.top, rect.top);
            lastPart.rect = { left, top, width: right - left, height: bottom - top };
          }
        } else {
          blocks.push({
            text: item.str.trim(),
            rect,
            parts: [{ text: item.str.trim(), rect }],
            paragraphSignature: currentSignature,
            fontSize,
            fontFamily: style?.fontFamily ?? "sans-serif",
            fontWeight: "400",
            fontStyle: "normal",
            color: "currentColor",
          });
        }
        pendingLineBreak = "hasEOL" in item && item.hasEOL === true;
      }
      onTextBlocksRef.current?.(blocks, page);
      textLayerDiv.innerHTML = "";
      textLayerDiv.style.width = `${viewport.width}px`;
      textLayerDiv.style.height = `${viewport.height}px`;
      const textLayer = new pdfjs.TextLayer({
        textContentSource: textContent,
        container: textLayerDiv,
        viewport,
      });
      await textLayer.render();
      if (!cancelled) {
        setTextLayerRevision((revision) => revision + 1);
        setStatus("ready");
      }
    }

    void renderPage(loaded);
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      ocrRenderTask?.cancel();
    };
  }, [docGen, page, viewWidth]);


  useEffect(() => {
    const textLayer = textLayerRef.current;
    const pageElement = pageRef.current;
    if (!textLayer || !pageElement) return;

    textLayer.querySelectorAll(".translated-text-line").forEach((line) => line.remove());
    const sourceSpans = Array.from(textLayer.querySelectorAll<HTMLElement>("span"));
    for (const span of sourceSpans) {
      const originalText = span.dataset.originalText;
      const originalStyle = span.dataset.originalStyle;
      if (originalText !== undefined) span.textContent = originalText;
      if (originalStyle !== undefined) {
        if (originalStyle) span.setAttribute("style", originalStyle);
        else span.removeAttribute("style");
      }
      delete span.dataset.originalText;
      delete span.dataset.originalStyle;
      span.classList.remove("translated-text-span");
      span.removeAttribute("aria-label");
      span.removeAttribute("dir");
    }
    textLayer.classList.remove("native-translation-active");

    if (!translatedBlocks?.length || ocrBlocks.length) return;

    let cancelled = false;
    const applyTranslations = async () => {
      await document.fonts.load('100px "Vazirmatn"');
      if (cancelled) return;

      const spans = Array.from(textLayer.querySelectorAll<HTMLElement>("span"));
      const pageBounds = pageElement.getBoundingClientRect();
      const scale = pageBounds.width / Math.max(pageSize.width, 1);
      const assignedSpans = new Set<HTMLElement>();
      const sourceTexts = spans.map((span) => span.textContent ?? "");
      const normalizeSource = (text: string) => text.normalize("NFKC").replace(/\s/gu, "");
      let sourceSpanCursor = 0;

      for (const block of translatedBlocks) {
        const translationTokens = block.translation.match(/\S+\s*/gu) ?? [];
        if (!translationTokens.length) continue;

        let matchingSpans: HTMLElement[] = [];
        const targetSource = normalizeSource(block.text);
        for (let start = sourceSpanCursor; start < spans.length && targetSource; start += 1) {
          let accumulatedSource = "";
          for (let end = start; end < spans.length; end += 1) {
            accumulatedSource += normalizeSource(sourceTexts[end]);
            if (accumulatedSource === targetSource) {
              matchingSpans = spans.slice(start, end + 1).filter((span) => !assignedSpans.has(span));
              sourceSpanCursor = end + 1;
              break;
            }
            if (accumulatedSource.length >= targetSource.length) break;
          }
          if (matchingSpans.length) break;
        }

        if (!matchingSpans.length) {
          const left = pageBounds.left + block.rect.left * scale;
          const top = pageBounds.top + block.rect.top * scale;
          const right = left + block.rect.width * scale;
          const bottom = top + block.rect.height * scale;
          matchingSpans = spans.filter((span) => {
            if (assignedSpans.has(span)) return false;
            const bounds = span.getBoundingClientRect();
            const centerX = bounds.left + bounds.width / 2;
            const centerY = bounds.top + bounds.height / 2;
            return centerX >= left - scale && centerX <= right + scale && centerY >= top - scale && centerY <= bottom + scale;
          });
        }
        if (!matchingSpans.length) continue;

        const lineGroups: Array<{ spans: HTMLElement[]; bounds: DOMRect; centerY: number }> = [];
        for (const span of matchingSpans) {
          const bounds = span.getBoundingClientRect();
          const centerY = bounds.top + bounds.height / 2;
          const line = lineGroups.find((candidate) => Math.abs(candidate.centerY - centerY) <= Math.max(2, scale * 2));
          if (line) {
            line.spans.push(span);
            const left = Math.min(line.bounds.left, bounds.left);
            const top = Math.min(line.bounds.top, bounds.top);
            const right = Math.max(line.bounds.right, bounds.right);
            const bottom = Math.max(line.bounds.bottom, bounds.bottom);
            line.bounds = new DOMRect(left, top, right - left, bottom - top);
          } else {
            lineGroups.push({ spans: [span], bounds, centerY });
          }
        }

        const lineWeights = lineGroups.map((line) => Math.max(1, countGraphemes(
          line.spans.map((span) => span.textContent ?? "").join("").replace(/\s/gu, ""),
        )));
        const chunks = distributeTranslationByLine(block.translation, lineWeights);
        textLayer.classList.add("native-translation-active");

        lineGroups.forEach((line, index) => {
          const text = chunks[index];
          if (!text.trim()) return;
          line.spans.forEach((span) => assignedSpans.add(span));
          const lineWidth = line.bounds.width / scale;
          const lineHeight = line.bounds.height / scale;
          const fontSize = fitFontSize(text, lineWidth, lineHeight, '"Vazirmatn", sans-serif');
          const translatedLine = document.createElement("span");
          translatedLine.className = "translated-text-span translated-text-line";
          translatedLine.textContent = text;
          translatedLine.setAttribute("aria-label", text);
          translatedLine.setAttribute("dir", "auto");
          Object.assign(translatedLine.style, {
            left: `${(line.bounds.left - pageBounds.left) / scale}px`,
            top: `${(line.bounds.top - pageBounds.top) / scale}px`,
            width: `${lineWidth}px`,
            height: `${lineHeight}px`,
            fontSize: `${fontSize}px`,
            lineHeight: `${lineHeight}px`,
            fontFamily: '"Vazirmatn", sans-serif',
            whiteSpace: "pre",
            overflow: "hidden",
            transform: "none",
          });
          textLayer.appendChild(translatedLine);
        });
      }
    };

    void applyTranslations();
    return () => {
      cancelled = true;
    };
  }, [ocrBlocks.length, pageSize, textLayerRevision, translatedBlocks]);

  const selectionPointRef = useRef({ x: 0, y: 0 });
  const selectionFrameRef = useRef<number | null>(null);

  function scheduleSelectionCommit() {
    if (selectionFrameRef.current !== null) cancelAnimationFrame(selectionFrameRef.current);
    selectionFrameRef.current = requestAnimationFrame(() => {
      selectionFrameRef.current = null;
      const point = selectionPointRef.current;
      commitSelection(point.x, point.y);
    });
  }

  function commitSelection(x: number, y: number) {
    const pageEl = pageRef.current;
    if (!pageEl) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      onSelectionRef.current(null);
      return;
    }
    const anchor = sel.anchorNode;
    if (
      !anchor ||
      (!textLayerRef.current?.contains(anchor) && !ocrLayerRef.current?.contains(anchor))
    ) {
      onSelectionRef.current(null);
      return;
    }
  const selectedText = sel.toString().replace(/\s+/g, " ").trim();
  const anchorElement = anchor instanceof Element ? anchor : anchor.parentElement;
  const translatedBlock = anchorElement?.closest<HTMLElement>(".translated-inline");
  const translatedText = translatedBlock?.getAttribute("aria-label")?.trim();
  const selectionMatchesTranslation = Boolean(
    translatedBlock &&
      selectedText.replace(/\s/gu, "") ===
        (translatedBlock.textContent ?? "").replace(/\s/gu, ""),
  );
  const text = selectionMatchesTranslation && translatedText ? translatedText : selectedText;
  if (!text) {
      onSelectionRef.current(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const pageBox = pageEl.getBoundingClientRect();
    const coordinateScale = pageBox.width / Math.max(pageSize.width, 1);
    const rects: OverlayRect[] = [...range.getClientRects()]
      .filter((rect) => rect.width > 1 && rect.height > 1)
      .map((rect) => ({
        left: (rect.left - pageBox.left) / coordinateScale,
        top: (rect.top - pageBox.top) / coordinateScale,
        width: rect.width / coordinateScale,
        height: rect.height / coordinateScale,
      }));
    onSelectionRef.current({
      text,
      mouseX: x,
      mouseY: y,
      rects,
    });
  }

  function handleMouseUp(event: MouseEvent<HTMLDivElement>) {
    selectionPointRef.current = { x: event.clientX, y: event.clientY };
    scheduleSelectionCommit();
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    selectionPointRef.current = { x: event.clientX, y: event.clientY };
    const swipe = swipeStartRef.current;
    const target = event.target as HTMLElement | null;
    handlePointerUp(event);
    if (event.pointerType === "touch" && swipe?.pointerId === event.pointerId && pointersRef.current.size === 0) {
      swipeStartRef.current = null;
      const deltaX = event.clientX - swipe.x;
      const deltaY = event.clientY - swipe.y;
      const startsOnControl = Boolean(target?.closest("button, input, select, textarea, [data-no-page-swipe]"));
      if (!startsOnControl && Math.abs(deltaX) >= 64 && Math.abs(deltaX) > Math.abs(deltaY) * 1.3) {
        onSwipePage?.(deltaX < 0 ? "next" : "previous");
      }
    }
    if (pointersRef.current.size === 0) swipeStartRef.current = null;
    scheduleSelectionCommit();
  }

  useEffect(() => {
    const handleSelectionChange = () => {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      if (
        anchor &&
        (textLayerRef.current?.contains(anchor) || ocrLayerRef.current?.contains(anchor))
      ) {
        scheduleSelectionCommit();
      }
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (selectionFrameRef.current !== null) cancelAnimationFrame(selectionFrameRef.current);
    };
  }, []);

  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const swipeStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    onZoomChange(zoom + (event.deltaY < 0 ? 0.1 : -0.1));
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    selectionPointRef.current = { x: event.clientX, y: event.clientY };
    if (event.pointerType === "touch" && pointersRef.current.size === 0) {
      swipeStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2) {
      const points = [...pointersRef.current.values()];
      pinchRef.current = {
        distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
        zoom,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size !== 2 || !pinchRef.current) return;
    event.preventDefault();
    const points = [...pointersRef.current.values()];
    const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    onZoomChange(pinchRef.current.zoom * (distance / pinchRef.current.distance));
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
  }

  return (
    <div
      ref={scrollerRef}
      dir="ltr"
      className={cn("relative min-h-0 flex-1 overflow-auto bg-bg-subtle", className)}
      style={{ touchAction: "pan-y", overscrollBehavior: "contain" }}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onSelect={scheduleSelectionCommit}
    >
      <div className="flex min-h-full justify-start p-4 sm:p-6">
        <div
          className="relative mx-auto shrink-0"
          style={{
            width: pageSize.width * fitScale * zoom,
            height: pageSize.height * fitScale * zoom,
          }}
        >
          <div
            ref={pageRef}
            className={cn("pdf-page absolute left-0 top-0 bg-paper shadow-[var(--shadow-page)]", pdfDarkMode && "pdf-page-dark")}
            style={{
              width: pageSize.width,
              height: pageSize.height,
              transform: `scale(${fitScale * zoom})`,
              transformOrigin: "top left",
              ["--scale-round-x" as string]: "1px",
              ["--scale-round-y" as string]: "1px",
            }}
          >
          <canvas ref={canvasRef} className={cn("pdf-canvas block h-full w-full", pdfDarkMode && "pdf-canvas-dark")} />
          <div
            ref={textLayerRef}
            className={cn("textLayer", translatedBlocks?.length && ocrBlocks.length > 0 && "translated-source-hidden")}
          />
          {ocrBlocks.length > 0 && translatedBlocks?.flatMap((block, blockIndex) => {
            const lines = block.parts?.length
              ? block.parts
              : [{ text: block.text, rect: block.rect, fontSize: block.fontSize }];
            const chunks = distributeTranslationByLine(
              block.translation,
              lines.map((line) => Math.max(1, countGraphemes(line.text.replace(/\s/gu, "")))),
            );

            return lines.map((line, lineIndex) => {
              const text = chunks[lineIndex] ?? "";
              if (!text.trim()) return null;
              const width = Math.max(line.rect.width, 1);
              const height = Math.max(line.rect.height, 1);
              const fontSize = fitFontSize(text, width, height, '"Vazirmatn", sans-serif', false);

              return (
                <span
                  key={`${blockIndex}-${lineIndex}-${block.text.slice(0, 12)}`}
                  className="translated-block"
                  dir="auto"
                  aria-label={text}
                  style={{
                    left: line.rect.left,
                    top: line.rect.top,
                    width,
                    height,
                    lineHeight: `${height}px`,
                    fontSize,
                    fontFamily: '"Vazirmatn", sans-serif',
                  }}
                >
                  {text}
                </span>
              );
            });
          })}
          {ocrBlocks.length ? (
            <div
              ref={ocrLayerRef}
              aria-hidden={Boolean(translatedBlocks?.length)}
              className="absolute inset-0 z-[2]"
            >
              {ocrBlocks.flatMap((block, blockIndex) =>
                (block.parts?.length ? block.parts : [{ text: block.text, rect: block.rect, fontSize: block.fontSize }]).map((line, lineIndex) => {
                  const lineText = line.text.trim();
                  const lineWidth = Math.max(line.rect.width, 1);
                  const lineHeight = Math.max(line.rect.height, 1);
                  const fittedFontSize = fitFontSize(lineText, lineWidth, lineHeight, MONO_OCR_FONT, false);
                  return (
                    <span
                      key={`${block.paragraphSignature ?? blockIndex}-${lineIndex}`}
                      dir="auto"
                      className={cn("ocr-text-block", translatedBlocks?.length && "ocr-text-transparent")}
                      aria-label={lineText}
                      style={{
                        left: line.rect.left,
                        top: line.rect.top,
                        width: lineWidth,
                        height: lineHeight,
                        fontSize: fittedFontSize,
                        lineHeight: lineHeight+"px",
                        whiteSpace: "pre",
                        cursor: "text",
                      }}
                    >
                      {lineText}
                    </span>
                  );
                }),
              )}
            </div>
          ) : null}

{status === "loading" ? (
  <div className="absolute inset-0 z-10 flex items-center justify-center bg-paper/80 text-sm text-muted">
  Opening page…
  </div>
  ) : status === "empty" ? (
  <div className="absolute inset-0 z-10 flex items-center justify-center bg-paper p-6 text-center text-sm text-muted">
  Open a PDF to start reading
  </div>
  ) : null}
          {status === "error" ? (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-paper p-6 text-center text-sm text-muted">
              {error}
            </div>
          ) : null}
          {ocrRunning ? (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-bg/65 p-4 backdrop-blur-[2px]" role="status" aria-live="polite" aria-label="Recognizing text">
              <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-xl border border-border bg-bg/95 px-5 py-4 text-center shadow-lg">
                <span className="size-6 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden="true" />
                <span className="text-sm font-medium text-fg">Recognizing text…</span>
                <span className="h-1 w-full animate-pulse rounded-full bg-primary/70" aria-hidden="true" />
              </div>
            </div>
          ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

