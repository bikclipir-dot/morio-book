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

function distributeTranslationAcrossLines(
  text: string,
  lines: NonNullable<TextBlock["parts"]>,
) {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (!lines.length) return [];
  if (!words.length) return lines.map(() => "");

  const widths = lines.map((line) => Math.max(line.rect.width, 1));
  const result: string[] = [];
  let wordIndex = 0;
  let remainingWidth = widths.reduce((sum, width) => sum + width, 0);
  let remainingCharacters = words.join(" ").length;

  widths.forEach((width, lineIndex) => {
    if (lineIndex === widths.length - 1) {
      result.push(words.slice(wordIndex).join(" "));
      return;
    }
    const targetCharacters = remainingCharacters * (width / remainingWidth);
    const remainingLines = widths.length - lineIndex - 1;
    const lineWords: string[] = [];
    let lineCharacters = 0;

    while (wordIndex < words.length - remainingLines) {
      const nextWord = words[wordIndex];
      const nextLength = nextWord.length + (lineWords.length ? 1 : 0);
      if (lineWords.length && lineCharacters + nextLength > targetCharacters) break;
      lineWords.push(nextWord);
      lineCharacters += nextLength;
      wordIndex += 1;
      if (lineCharacters >= targetCharacters) break;
    }

    result.push(lineWords.join(" "));
    remainingCharacters -= lineCharacters;
    remainingWidth -= width;
  });

  return result;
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
  onPageImage?: (imageDataUrl: string, pageWidth: number, pageHeight: number, pageNumber: number) => void;
  onTextItems?: (items: string[]) => void;
  onTextBlocks?: (blocks: TextBlock[], pageNumber: number) => void;
  translatedBlocks?: Array<TextBlock & { translation: string }> | null;
  ocrBlocks?: TextBlock[];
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
  translatedBlocks,
  ocrBlocks = [],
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
  onNumPagesRef.current = onNumPages;
  onSelectionRef.current = onSelection;
  onBookmarksRef.current = onBookmarks;
  onPageTextRef.current = onPageText;
  onTextItemsRef.current = onTextItems;
  const onTextBlocksRef = useRef(onTextBlocks);
  onTextBlocksRef.current = onTextBlocks;

  const [status, setStatus] = useState<"empty" | "loading" | "ready" | "error">("empty");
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
      onPageImage?.(canvas.toDataURL("image/png"), viewport.width, viewport.height, page);
      type PdfLine = {
        text: string;
        rect: OverlayRect;
        baseline: number;
        fontSize: number;
        signature: string;
        fontFamily: string;
      };
      const lines: PdfLine[] = [];

      for (const item of textContent.items) {
        if (!("str" in item) || typeof item.str !== "string" || !item.str.trim()) continue;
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
        const rect = { left, top, width: right - left, height: Math.max(bottom - top, fontSize * 1.25) };
        const baseline = viewport.convertToViewportPoint(x, y)[1];
        const signature = `${style?.fontFamily ?? "sans-serif"}:${Math.round(fontSize)}`;
        const previousLine = lines.at(-1);
        const previousRight = previousLine ? previousLine.rect.left + previousLine.rect.width : 0;
        const sameLine = Boolean(
          previousLine &&
          Math.abs(previousLine.baseline - baseline) < fontSize * 0.35 &&
          left <= previousRight + fontSize * 2.2 &&
          right >= previousLine.rect.left - fontSize * 2.2,
        );

        if (sameLine && previousLine) {
          const gap = left - previousRight;
          const needsSpace = gap > fontSize * 0.18 && !/\s$/u.test(previousLine.text) && !/^\s/u.test(item.str);
          previousLine.text = `${previousLine.text}${needsSpace ? " " : ""}${item.str.trim()}`;
          const mergedLeft = Math.min(previousLine.rect.left, rect.left);
          const mergedTop = Math.min(previousLine.rect.top, rect.top);
          const mergedRight = Math.max(previousRight, right);
          const mergedBottom = Math.max(previousLine.rect.top + previousLine.rect.height, bottom);
          previousLine.rect = { left: mergedLeft, top: mergedTop, width: mergedRight - mergedLeft, height: mergedBottom - mergedTop };
        } else {
          lines.push({ text: item.str.trim(), rect, baseline, fontSize, signature, fontFamily: style?.fontFamily ?? "sans-serif" });
        }
      }

      const blocks: TextBlock[] = [];
      let paragraph: TextBlock | null = null;
      let paragraphLastSignature = "";
      let paragraphMaxRight = 0;
      for (const line of lines) {
        const lineRight = line.rect.left + line.rect.width;
        const previousLine = paragraph?.parts?.at(-1);
        const previousRect = previousLine?.rect;
        const verticalGap = previousRect ? line.rect.top - previousRect.top : Number.POSITIVE_INFINITY;
        const sameParagraph = Boolean(
          paragraph && previousRect &&
          line.signature === paragraphLastSignature &&
          verticalGap > line.fontSize * 0.55 && verticalGap < line.fontSize * 1.9 &&
          Math.abs(line.rect.left - previousRect.left) < line.fontSize * 4 &&
          line.rect.left < paragraphMaxRight + line.fontSize * 1.5,
        );

        if (sameParagraph && paragraph) {
          paragraph.text = `${paragraph.text} ${line.text}`.replace(/\s+/gu, " ").trim();
          paragraph.parts?.push({ text: line.text, rect: line.rect, fontSize: line.fontSize });
          const previousRight = paragraph.rect.left + paragraph.rect.width;
          const previousBottom = paragraph.rect.top + paragraph.rect.height;
          const mergedLeft = Math.min(paragraph.rect.left, line.rect.left);
          const mergedTop = Math.min(paragraph.rect.top, line.rect.top);
          paragraph.rect = {
            left: mergedLeft,
            top: mergedTop,
            width: Math.max(previousRight, lineRight) - mergedLeft,
            height: Math.max(previousBottom, line.rect.top + line.rect.height) - mergedTop,
          };
          paragraphMaxRight = Math.max(paragraphMaxRight, lineRight);
        } else {
          paragraph = {
            text: line.text,
            rect: line.rect,
            parts: [{ text: line.text, rect: line.rect, fontSize: line.fontSize }],
            paragraphSignature: line.signature,
            fontSize: line.fontSize,
            fontFamily: line.fontFamily,
            fontWeight: "400",
            fontStyle: "normal",
            color: "currentColor",
          };
          blocks.push(paragraph);
          paragraphMaxRight = lineRight;
        }
        paragraphLastSignature = line.signature;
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
        setStatus("ready");
      }
    }

    void renderPage(loaded);
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
    };
  }, [docGen, page, viewWidth]);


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
      (!textLayerRef.current?.contains(anchor) &&
        !ocrLayerRef.current?.contains(anchor) &&
        !((anchor instanceof Element ? anchor : anchor.parentElement)?.closest(".translated-paragraph")))
    ) {
      onSelectionRef.current(null);
      return;
    }
  const selectedText = sel.toString().replace(/\s+/g, " ").trim();
  const anchorElement = anchor instanceof Element ? anchor : anchor.parentElement;
  const translatedBlock = anchorElement?.closest<HTMLElement>(".translated-paragraph");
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
    handlePointerUp(event);
    scheduleSelectionCommit();
  }

  useEffect(() => {
    const handleSelectionChange = () => {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      if (
        anchor &&
        (textLayerRef.current?.contains(anchor) ||
          ocrLayerRef.current?.contains(anchor) ||
          (anchor instanceof Element ? anchor : anchor.parentElement)?.closest(".translated-paragraph"))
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

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    onZoomChange(zoom + (event.deltaY < 0 ? 0.1 : -0.1));
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    selectionPointRef.current = { x: event.clientX, y: event.clientY };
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
      style={{ touchAction: "pan-x pan-y", overscrollBehavior: "contain" }}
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
            className={cn("textLayer", translatedBlocks?.length && "translated-source-hidden")}
          />
          {translatedBlocks?.map((block, index) => {
            const lines = block.parts?.length
              ? block.parts
              : [{ text: block.text, rect: block.rect, fontSize: block.fontSize }];
            const lineTranslations = distributeTranslationAcrossLines(block.translation, lines);
            return (
              <div
                key={`${index}-${block.text.slice(0, 12)}`}
                className="translated-paragraph"
                dir="auto"
                aria-label={block.translation}
                data-translation={block.translation}
              >
                {lines.map((line, lineIndex) => {
                  const lineText = lineTranslations[lineIndex] ?? "";
                  const originalFontSize = Math.max(line.fontSize ?? block.fontSize, 8);
                  const usableWidth = Math.max(line.rect.width - originalFontSize * 0.56, 1);
                  const fittedFontSize = Math.max(
                    7,
                    Math.min(originalFontSize, usableWidth / Math.max(lineText.length * 0.56, 1)),
                  );
                  return (
                    <div
                      key={`${lineIndex}-${line.text.slice(0, 12)}`}
                      className="translated-line"
                      dir="auto"
                      style={{
                        left: line.rect.left,
                        top: line.rect.top,
                        width: Math.max(line.rect.width, 1),
                        height: Math.max(line.rect.height, originalFontSize * 1.1),
                        fontSize: fittedFontSize,
                        fontFamily: "Vazirmatn",
                        fontWeight: block.fontWeight,
                        fontStyle: block.fontStyle,
                      }}
                    >
                      {lineText}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {ocrBlocks.length ? (
            <div
              ref={ocrLayerRef}
              aria-hidden={!translatedBlocks?.length}
              className="absolute inset-0 z-[2]"
            >
              {ocrBlocks.flatMap((block, blockIndex) =>
                (block.parts?.length ? block.parts : [{ text: block.text, rect: block.rect, fontSize: block.fontSize }]).map((line, lineIndex) => (
                  <span
                    key={`${block.paragraphSignature ?? blockIndex}-${lineIndex}`}
                    dir="auto"
                    className="absolute select-text text-transparent"
                    style={{
                      left: line.rect.left,
                      top: line.rect.top,
                      width: Math.max(line.rect.width, 1),
                      height: Math.max(line.rect.height, 1),
                      fontSize: line.fontSize ?? block.fontSize,
                      lineHeight: 1.15,
                      whiteSpace: "pre",
                      cursor: "text",
                    }}
                  >
                    {line.text}{" "}
                  </span>
                )),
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
          </div>
        </div>
      </div>
    </div>
  );
}

