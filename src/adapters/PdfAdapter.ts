import { Notice, Platform } from "obsidian";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerSource from "pdfjs-worker-source";
import {
  resolveActivePalette,
  resolveEffectiveFontSizePx,
  resolveFontStack,
} from "../ergonomics/palettes";
import {
  buildLiquidPageModel,
  detectRepeatingHeadersFooters,
  LiquidBlock,
  LiquidPageModel,
  PdfRawTextItem,
  PdfStructNode,
} from "../pdf/liquidReflow";
import {
  applyImageSafeLutToBuffer,
  buildLuminanceLut,
  extractImageRegionsFromOperatorList,
  OperatorImageAnalysis,
} from "../pdf/lut";
import {
  computeTextItemsBoundingBox,
  DEFAULT_CROP_BOX,
  detectInkBoundingBoxFromPixels,
  isCropBoxActive,
  unionCropBoxes,
} from "../pdf/marginCropper";
import { buildTextQuoteSelector, matchTextQuoteSelector } from "../persistence/anchorMatcher";
import {
  BookAnchor,
  BookLocation,
  BookMetadata,
  BookReaderSettings,
  ColumnOverride,
  CropBox,
  CropBoxPair,
  FitMode,
  LayoutMode,
  NormalizedRect,
  SearchMatch,
  SelectionInfo,
  TocEntry,
  ViewMode,
} from "../types";
import { WORKER_POLYFILL_PREAMBLE } from "../utils/polyfills";
import { AdapterRenderSettings, BookDocumentAdapter } from "./BookDocumentAdapter";

let workerBlobUrl: string | null = null;

export function ensurePdfWorkerInitialized(): void {
  if (workerBlobUrl) return;
  const fullSource = `${WORKER_POLYFILL_PREAMBLE}\n${pdfWorkerSource}`;
  const blob = new Blob([fullSource], { type: "application/javascript" });
  workerBlobUrl = URL.createObjectURL(blob);
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerBlobUrl;
}

export interface PdfAdapterOptions {
  containerEl: HTMLElement;
  loadBinary: () => Promise<ArrayBuffer>;
  getResourceUrl?: () => string;
  fileName: string;
  getSettings: () => BookReaderSettings;
  onSnipRequest?: (snip: {
    page: number;
    rect: NormalizedRect;
    pngBytes: ArrayBuffer;
  }) => Promise<void>;
  onAnchorClick?: (anchorId: string, event: MouseEvent) => void;
  onImageLightbox?: (dataUrl: string, caption: string) => void;
  onAutoFallbackFixed?: (reason: string) => void;
}

interface PageTextIndexEntry {
  pageNumber: number;
  fullText: string;
  items: PdfRawTextItem[];
  itemOffsets: Array<{ start: number; end: number; itemIndex: number }>;
  pageWidth: number;
  pageHeight: number;
}

interface RenderedFixedPage {
  pageNumber: number;
  slotEl: HTMLElement;
  frameEl: HTMLElement;
  stageEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  textLayerEl: HTMLElement;
  annotationLayerEl: HTMLElement;
  linkLayerEl: HTMLElement;
  snipOverlayEl: HTMLElement;
  renderTask?: { cancel: () => void };
  pageWidth: number;
  pageHeight: number;
  scale: number;
  cropBox: CropBox;
}

export class PdfAdapter implements BookDocumentAdapter {
  readonly format = "pdf" as const;

  private opts: PdfAdapterOptions;
  private pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private metadata: BookMetadata = { title: "", author: "", totalPages: 0 };
  private rawBinaryCache: ArrayBuffer | null = null;

  private scrollContainer: HTMLElement;
  private pagesHost: HTMLElement;

  private viewMode: ViewMode = "fixed";
  private layoutMode: LayoutMode = "single-scroll";
  private fitMode: FitMode = "width";
  private zoomLevel = 1.0;
  private autoCrop = true;
  private cropBox: CropBoxPair | null = null;
  private columnOverride: ColumnOverride = "auto";

  private currentPage = 1;
  private currentScrollRatio = 0;
  private anchors: BookAnchor[] = [];

  private fixedSlots = new Map<number, HTMLElement>();
  private renderedPages = new Map<number, RenderedFixedPage>();
  private pageDimensions = new Map<number, { width: number; height: number }>();
  private pageTextCache = new Map<number, PageTextIndexEntry>();
  private liquidModelCache = new Map<number, LiquidPageModel>();
  private repeatingHeadersFooters: Set<string> | null = null;

  private snipModeActive = false;
  private navHistory: BookLocation[] = [];
  private navHistoryIdx = -1;

  private locationListeners = new Set<(loc: BookLocation) => void>();
  private selectionListeners = new Set<(sel: SelectionInfo | null) => void>();
  private resizeObserver: ResizeObserver | null = null;
  private scrollRaf: number | null = null;
  private resizeDebounceTimer: number | null = null;
  private prewarmTimer: number | null = null;
  private renderGeneration = 0;
  private isDestroyed = false;
  private isTaggedPdf = false;
  private isRebuilding = false;
  private isProgrammaticScroll = false;
  private isUpdatingVisible = false;
  private needsVisibleUpdate = false;

  constructor(opts: PdfAdapterOptions) {
    this.opts = opts;
    this.scrollContainer = opts.containerEl.createDiv({
      cls: "br-pdf-scroll-container",
    });
    this.pagesHost = this.scrollContainer.createDiv({
      cls: "br-pdf-pages-host",
    });
  }

  async open(options?: {
    initialLocation?: Partial<BookLocation>;
    render?: Partial<AdapterRenderSettings>;
  }): Promise<void> {
    ensurePdfWorkerInitialized();

    if (options?.render) {
      if (options.render.viewMode) this.viewMode = options.render.viewMode;
      if (options.render.layoutMode) this.layoutMode = options.render.layoutMode;
      if (options.render.fitMode) this.fitMode = options.render.fitMode;
      if (options.render.zoomLevel) this.zoomLevel = options.render.zoomLevel;
      if (options.render.autoCrop !== undefined) this.autoCrop = options.render.autoCrop;
      if (options.render.cropBox !== undefined) this.cropBox = options.render.cropBox;
      if (options.render.columnOverride) {
        this.columnOverride = options.render.columnOverride;
      }
    }

    this.pdfDoc = await this.loadPdfDocument();
    const meta = await this.pdfDoc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    const rawTitle = typeof info.Title === "string" ? info.Title.trim() : "";
    const rawAuthor = typeof info.Author === "string" ? info.Author.trim() : "";

    this.metadata = {
      title: rawTitle || this.opts.fileName.replace(/\.pdf$/i, ""),
      author: rawAuthor || "",
      totalPages: this.pdfDoc.numPages,
      pdfFingerprint: this.pdfDoc.fingerprints?.[0] ?? undefined,
    };

    const page1 = await this.pdfDoc.getPage(1);
    const vp1 = page1.getViewport({ scale: 1 });
    this.pageDimensions.set(1, { width: vp1.width, height: vp1.height });

    const markInfo = await this.pdfDoc.getMarkInfo().catch(() => null);
    this.isTaggedPdf = Boolean(markInfo?.Marked);

    if (this.autoCrop) {
      const safeCrop = await this.computeBookAutoCropBox();
      if (safeCrop) {
        this.cropBox = this.cropBox
          ? {
              odd: unionCropBoxes(this.cropBox.odd, safeCrop.odd),
              even: unionCropBoxes(this.cropBox.even, safeCrop.even),
            }
          : safeCrop;
      }
    }

    if (options?.initialLocation?.page) {
      this.currentPage = Math.max(
        1,
        Math.min(this.pdfDoc.numPages, options.initialLocation.page)
      );
    }
    if (options?.initialLocation?.scrollRatio !== undefined) {
      this.currentScrollRatio = options.initialLocation.scrollRatio;
    }

    // Detect if whole book is scanned/image-only when opening directly in Liquid Mode
    if (this.viewMode === "liquid") {
      const hasExtractableText = await this.checkBookHasExtractableText();
      if (!hasExtractableText) {
        this.viewMode = "fixed";
        this.opts.onAutoFallbackFixed?.(
          "PDF appears scanned / image-only. Switched to Auto-Cropped Fixed Mode."
        );
      }
    }

    this.bindEvents();
    await this.rebuildLayout();

    if (this.currentPage > 1 || this.currentScrollRatio > 0) {
      await this.goToLocation({
        page: this.currentPage,
        scrollRatio: this.currentScrollRatio,
      });
    } else {
      await this.updateVisiblePages();
      this.pushHistory(this.getCurrentLocation());
    }
  }

  private async loadPdfDocument(): Promise<pdfjsLib.PDFDocumentProxy> {
    // Try streamed range fetch via resource URL on desktop when supported
    if (!Platform.isMobile && this.opts.getResourceUrl) {
      const resourceUrl = this.opts.getResourceUrl();
      if (resourceUrl && /^https?:|^app:/i.test(resourceUrl)) {
        try {
          const loadingTask = pdfjsLib.getDocument({
            url: resourceUrl,
            rangeChunkSize: 65536,
            disableAutoFetch: false,
            useSystemFonts: true,
          });
          return await loadingTask.promise;
        } catch {
          // Fall back cleanly to Vault readBinary
        }
      }
    }

    const buf = await this.getBinaryBuffer();
    // Copy slice so PDF.js worker transferring doesn't detach our cached buffer
    const copy = new Uint8Array(buf.slice(0));
    const loadingTask = pdfjsLib.getDocument({
      data: copy,
      useSystemFonts: true,
    });
    return await loadingTask.promise;
  }

  private async getBinaryBuffer(): Promise<ArrayBuffer> {
    if (!this.rawBinaryCache) {
      this.rawBinaryCache = await this.opts.loadBinary();
    }
    return this.rawBinaryCache;
  }

  async close(): Promise<void> {
    this.isDestroyed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.scrollRaf !== null) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = null;
    }
    if (this.resizeDebounceTimer !== null) {
      window.clearTimeout(this.resizeDebounceTimer);
      this.resizeDebounceTimer = null;
    }
    if (this.prewarmTimer !== null) {
      window.clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    this.clearRenderedFixedPages();
    this.locationListeners.clear();
    this.selectionListeners.clear();
    this.pageTextCache.clear();
    this.liquidModelCache.clear();
    this.rawBinaryCache = null;

    if (this.pdfDoc) {
      try {
        await this.pdfDoc.cleanup();
        await this.pdfDoc.loadingTask.destroy();
      } catch {
        // Ignore cleanup errors
      }
      this.pdfDoc = null;
    }
  }

  getMetadata(): BookMetadata {
    return this.metadata;
  }

  getNumPages(): number {
    return this.pdfDoc?.numPages ?? 0;
  }

  getCropBox(): CropBoxPair | null {
    return this.cropBox;
  }

  async setCropBox(cropBox: CropBoxPair | null, autoCrop = false): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    this.cropBox = cropBox;
    this.autoCrop = autoCrop;
    await this.rebuildLayout();
    await this.goToLocation({ page: savedPage, scrollRatio: savedRatio });
  }

  async setColumnOverride(override: ColumnOverride): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    this.columnOverride = override;
    this.liquidModelCache.clear();
    if (this.viewMode === "liquid") {
      await this.rebuildLayout();
      await this.goToLocation({ page: savedPage, scrollRatio: savedRatio });
    }
  }

  setSnipMode(enabled: boolean): void {
    this.snipModeActive = enabled;
    this.scrollContainer.classList.toggle("br-snip-mode", enabled);
  }

  isSnipMode(): boolean {
    return this.snipModeActive;
  }

  async getToc(): Promise<TocEntry[]> {
    if (!this.pdfDoc) return [];
    const outline = await this.pdfDoc.getOutline().catch(() => null);
    if (!outline || outline.length === 0) return [];

    let counter = 0;
    const convertNode = async (
      node: {
        title: string;
        dest: string | unknown[] | null;
        items?: unknown[];
      },
      level: number
    ): Promise<TocEntry> => {
      const page = await this.resolveDestToPage(node.dest);
      const children: TocEntry[] = [];
      if (Array.isArray(node.items)) {
        for (const child of node.items) {
          children.push(
            await convertNode(
              child as { title: string; dest: string | unknown[] | null; items?: unknown[] },
              level + 1
            )
          );
        }
      }
      return {
        id: `toc-${++counter}`,
        label: node.title || `Section ${counter}`,
        page: page ?? undefined,
        level,
        children: children.length > 0 ? children : undefined,
      };
    };

    const result: TocEntry[] = [];
    for (const item of outline) {
      result.push(await convertNode(item, 1));
    }
    return result;
  }

  private async resolveDestToPage(
    dest: string | unknown[] | null | undefined
  ): Promise<number | null> {
    if (!this.pdfDoc || !dest) return null;
    try {
      const explicit =
        typeof dest === "string" ? await this.pdfDoc.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || explicit.length === 0) return null;
      const ref = explicit[0];
      if (typeof ref === "number") return ref + 1;
      if (ref && typeof ref === "object") {
        const pageIndex = await this.pdfDoc.getPageIndex(
          ref as Parameters<pdfjsLib.PDFDocumentProxy["getPageIndex"]>[0]
        );
        return pageIndex + 1;
      }
    } catch {
      return null;
    }
    return null;
  }

  getCurrentLocation(): BookLocation {
    const total = this.pdfDoc?.numPages ?? 1;
    const fraction = total > 1 ? (this.currentPage - 1) / (total - 1) : 1;
    return {
      format: "pdf",
      page: this.currentPage,
      totalPages: total,
      cfi: null,
      scrollRatio: this.currentScrollRatio,
      fraction: Number(Math.max(0, Math.min(1, fraction)).toFixed(4)),
      label: `Page ${this.currentPage} / ${total}`,
    };
  }

  async goToLocation(target: {
    page?: number;
    cfi?: string;
    scrollRatio?: number;
    fraction?: number;
    selector?: { exact: string; prefix: string; suffix: string };
    pulseAnchorId?: string;
    recordHistory?: boolean;
  }): Promise<void> {
    if (!this.pdfDoc) return;
    if (target.recordHistory) {
      this.pushHistory(this.getCurrentLocation());
    }

    let targetPage = target.page ?? this.currentPage;
    if (target.fraction !== undefined && target.page === undefined) {
      targetPage = Math.max(
        1,
        Math.min(
          this.pdfDoc.numPages,
          Math.round(target.fraction * (this.pdfDoc.numPages - 1)) + 1
        )
      );
    }

    targetPage = Math.max(1, Math.min(this.pdfDoc.numPages, targetPage));
    this.currentPage = targetPage;
    if (target.scrollRatio !== undefined) {
      this.currentScrollRatio = Math.max(0, Math.min(1, target.scrollRatio));
    } else if (target.page !== undefined) {
      this.currentScrollRatio = 0;
    }

    this.isProgrammaticScroll = true;
    try {
      if (
        this.layoutMode === "single-snap" ||
        this.layoutMode === "two-page-spread"
      ) {
        await this.updateVisiblePages();
        this.scrollContainer.scrollTop = 0;
      } else {
        // Render target page & preceding buffer FIRST so slot.offsetTop reflects real heights
        await this.updateVisiblePages();
        const slot = this.fixedSlots.get(targetPage);
        if (slot) {
          const offset =
            this.currentScrollRatio > 0
              ? slot.offsetTop + slot.offsetHeight * this.currentScrollRatio
              : targetPage === 1
              ? 0
              : slot.offsetTop;
          this.scrollContainer.scrollTop = offset;
        }
      }

      if (target.selector && this.viewMode === "liquid") {
        this.scrollToTextSelectorInLiquid(targetPage, target.selector);
      }

      if (target.pulseAnchorId) {
        window.setTimeout(() => this.pulseAnchor(target.pulseAnchorId!), 120);
      }
    } finally {
      requestAnimationFrame(() => {
        this.isProgrammaticScroll = false;
      });
    }

    this.emitLocationChange();
  }

  canGoHistoryBack(): boolean {
    return this.navHistoryIdx > 0;
  }

  canGoHistoryForward(): boolean {
    return this.navHistoryIdx < this.navHistory.length - 1;
  }

  async historyBack(): Promise<void> {
    if (this.navHistoryIdx <= 0) return;
    this.navHistoryIdx--;
    const loc = this.navHistory[this.navHistoryIdx];
    await this.goToLocation({
      page: loc.page,
      scrollRatio: loc.scrollRatio,
      recordHistory: false,
    });
  }

  async historyForward(): Promise<void> {
    if (this.navHistoryIdx >= this.navHistory.length - 1) return;
    this.navHistoryIdx++;
    const loc = this.navHistory[this.navHistoryIdx];
    await this.goToLocation({
      page: loc.page,
      scrollRatio: loc.scrollRatio,
      recordHistory: false,
    });
  }

  private pushHistory(loc: BookLocation): void {
    const prev = this.navHistory[this.navHistoryIdx];
    if (prev && prev.page === loc.page) return;
    this.navHistory = this.navHistory.slice(0, this.navHistoryIdx + 1);
    this.navHistory.push(loc);
    this.navHistoryIdx = this.navHistory.length - 1;
  }

  async nextPage(): Promise<void> {
    if (!this.pdfDoc) return;
    const step = this.layoutMode === "two-page-spread" ? 2 : 1;
    const next = Math.min(this.pdfDoc.numPages, this.currentPage + step);
    if (next !== this.currentPage) {
      await this.goToLocation({ page: next });
    }
  }

  async prevPage(): Promise<void> {
    if (!this.pdfDoc) return;
    const step = this.layoutMode === "two-page-spread" ? 2 : 1;
    const prev = Math.max(1, this.currentPage - step);
    if (
      prev !== this.currentPage ||
      (this.layoutMode === "single-scroll" && this.currentScrollRatio > 0.02)
    ) {
      await this.goToLocation({ page: prev });
    }
  }

  scrollByDelta(deltaY: number): void {
    if (
      this.layoutMode === "single-snap" ||
      this.layoutMode === "two-page-spread"
    ) {
      if (deltaY > 40) void this.nextPage();
      else if (deltaY < -40) void this.prevPage();
      return;
    }
    this.scrollContainer.scrollBy({ top: deltaY, behavior: "auto" });
  }

  async setViewMode(mode: ViewMode): Promise<void> {
    if (this.viewMode === mode) return;

    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    const anchorSelector = this.captureVisibleContextSelector();

    if (mode === "liquid") {
      const hasText = await this.checkBookHasExtractableText();
      if (!hasText) {
        new Notice(
          "Liquid Mode unavailable: this PDF appears to be scanned / image-only. Staying in Fixed Mode."
        );
        return;
      }
    }

    this.viewMode = mode;
    this.currentPage = savedPage;
    await this.rebuildLayout();
    await this.goToLocation({
      page: savedPage,
      scrollRatio: savedRatio,
      selector: anchorSelector ?? undefined,
    });
  }

  getViewMode(): ViewMode {
    return this.viewMode;
  }

  async setLayoutMode(mode: LayoutMode): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    this.layoutMode = mode;
    await this.rebuildLayout();
    await this.goToLocation({ page: savedPage, scrollRatio: savedRatio });
  }

  getLayoutMode(): LayoutMode {
    return this.layoutMode;
  }

  async setFitMode(fit: FitMode, zoom?: number): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    this.fitMode = fit;
    if (zoom !== undefined) this.zoomLevel = zoom;
    await this.rebuildLayout();
    await this.goToLocation({ page: savedPage, scrollRatio: savedRatio });
  }

  async setZoom(zoom: number): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    this.fitMode = "custom";
    this.zoomLevel = Math.max(0.4, Math.min(3.5, zoom));
    if (this.viewMode === "liquid") {
      this.applyLiquidStyleAndPreservePosition(savedPage, savedRatio);
      return;
    }
    await this.rebuildLayout();
    await this.goToLocation({ page: savedPage, scrollRatio: savedRatio });
  }

  getZoom(): number {
    return this.zoomLevel;
  }

  async refreshTheme(): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    if (this.viewMode === "liquid") {
      this.applyLiquidStyleAndPreservePosition(savedPage, savedRatio);
      return;
    }
    this.isProgrammaticScroll = true;
    try {
      this.clearRenderedFixedPages();
      await this.updateVisiblePages();
      const slot = this.fixedSlots.get(savedPage);
      if (slot && this.layoutMode === "single-scroll") {
        this.scrollContainer.scrollTop =
          slot.offsetTop + slot.offsetHeight * savedRatio;
      }
      this.renderAnnotationLayer(this.anchors);
    } finally {
      requestAnimationFrame(() => {
        this.isProgrammaticScroll = false;
      });
    }
  }

  async search(
    query: string,
    options?: { caseSensitive?: boolean; regex?: boolean }
  ): Promise<SearchMatch[]> {
    if (!this.pdfDoc || !query.trim()) return [];
    const results: SearchMatch[] = [];
    const numPages = this.pdfDoc.numPages;

    let pattern: RegExp | null = null;
    if (options?.regex) {
      try {
        pattern = new RegExp(query, options.caseSensitive ? "g" : "gi");
      } catch {
        return [];
      }
    }

    const needle = options?.caseSensitive ? query : query.toLowerCase();

    for (let p = 1; p <= numPages; p++) {
      const idx = await this.ensurePageTextIndex(p);
      const hay = idx.fullText;
      if (!hay) continue;

      if (pattern) {
        pattern.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = pattern.exec(hay)) !== null) {
          if (m[0].length === 0) break;
          results.push({
            id: `sr-${p}-${m.index}`,
            page: p,
            matchText: m[0],
            snippet: buildSnippet(hay, m.index, m[0].length),
            range: [m.index, m.index + m[0].length],
          });
          if (results.length >= 250) return results;
        }
      } else {
        const searchHay = options?.caseSensitive ? hay : hay.toLowerCase();
        let pos = 0;
        while ((pos = searchHay.indexOf(needle, pos)) !== -1) {
          results.push({
            id: `sr-${p}-${pos}`,
            page: p,
            matchText: hay.slice(pos, pos + query.length),
            snippet: buildSnippet(hay, pos, query.length),
            range: [pos, pos + query.length],
          });
          pos += Math.max(1, query.length);
          if (results.length >= 250) return results;
        }
      }
    }

    return results;
  }

  async goToSearchMatch(match: SearchMatch): Promise<void> {
    if (!match.page) return;
    await this.goToLocation({ page: match.page, recordHistory: true });
    if (match.range && this.viewMode === "fixed") {
      const pageEntry = this.renderedPages.get(match.page);
      const textIdx = this.pageTextCache.get(match.page);
      if (pageEntry && textIdx) {
        const rects = this.computeNormalizedRectsForCharRange(
          textIdx,
          match.range[0],
          match.range[1]
        );
        this.flashTempRects(pageEntry, rects);
      }
    }
  }

  extractSelection(): SelectionInfo | null {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const rawText = sel.toString().trim();
    if (!rawText) return null;

    const range = sel.getRangeAt(0);
    const startEl =
      range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : (range.startContainer as HTMLElement);
    const pageHolder = startEl?.closest("[data-page-number]");
    const pageNum = pageHolder
      ? Number(pageHolder.getAttribute("data-page-number"))
      : this.currentPage;

    if (this.viewMode === "liquid") {
      return this.extractLiquidSelection(range, pageNum, rawText);
    }
    return this.extractFixedSelection(range, pageNum, rawText);
  }

  private extractFixedSelection(
    range: Range,
    pageNum: number,
    rawText: string
  ): SelectionInfo | null {
    const rendered = this.renderedPages.get(pageNum);
    if (!rendered) {
      return {
        text: rawText,
        page: pageNum,
        selector: { exact: rawText, prefix: "", suffix: "" },
      };
    }

    const stageRect = rendered.stageEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return null;

    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1
    );
    const rects: NormalizedRect[] = clientRects.map((r) => [
      clamp01((r.left - stageRect.left) / stageRect.width),
      clamp01((r.top - stageRect.top) / stageRect.height),
      clamp01((r.right - stageRect.left) / stageRect.width),
      clamp01((r.bottom - stageRect.top) / stageRect.height),
    ]);

    const mergedRects = mergeLineRects(rects);
    const textIdx = this.pageTextCache.get(pageNum);
    let selector = { exact: rawText, prefix: "", suffix: "" };
    let textRange: [number, number] | undefined;

    if (textIdx) {
      const match = matchTextQuoteSelector(textIdx.fullText, selector);
      if (match) {
        selector = buildTextQuoteSelector(textIdx.fullText, match.start, match.end);
        const overlapping = textIdx.itemOffsets.filter(
          (o) => o.end > match.start && o.start < match.end
        );
        if (overlapping.length > 0) {
          textRange = [
            overlapping[0].itemIndex,
            overlapping[overlapping.length - 1].itemIndex,
          ];
        }
      }
    }

    return {
      text: rawText,
      page: pageNum,
      rects: mergedRects,
      textRange,
      selector,
    };
  }

  private extractLiquidSelection(
    range: Range,
    pageNum: number,
    rawText: string
  ): SelectionInfo | null {
    const runs = Array.from(
      this.pagesHost.querySelectorAll<HTMLElement>(
        `[data-page-number="${pageNum}"] .br-liquid-run`
      )
    ).filter((el) => range.intersectsNode(el));

    let itemStart: number | undefined;
    let itemEnd: number | undefined;
    for (const el of runs) {
      const s = Number(el.getAttribute("data-item-start"));
      const e = Number(el.getAttribute("data-item-end"));
      if (!Number.isNaN(s)) {
        itemStart = itemStart === undefined ? s : Math.min(itemStart, s);
      }
      if (!Number.isNaN(e)) {
        itemEnd = itemEnd === undefined ? e : Math.max(itemEnd, e);
      }
    }

    const textIdx = this.pageTextCache.get(pageNum);
    let selector = { exact: rawText, prefix: "", suffix: "" };
    let rects: NormalizedRect[] | undefined;

    if (textIdx) {
      const match = matchTextQuoteSelector(textIdx.fullText, selector);
      if (match) {
        selector = buildTextQuoteSelector(textIdx.fullText, match.start, match.end);
        rects = this.computeNormalizedRectsForCharRange(
          textIdx,
          match.start,
          match.end
        );
      } else if (itemStart !== undefined && itemEnd !== undefined) {
        rects = this.computeNormalizedRectsForItemRange(
          textIdx,
          itemStart,
          itemEnd
        );
      }
    }

    return {
      text: rawText,
      page: pageNum,
      rects,
      textRange:
        itemStart !== undefined && itemEnd !== undefined
          ? [itemStart, itemEnd]
          : undefined,
      selector,
    };
  }

  renderAnnotationLayer(anchors: BookAnchor[]): void {
    this.anchors = anchors;
    const settings = this.opts.getSettings();
    const palette = resolveActivePalette(settings);
    const catColors = new Map(
      settings.highlightCategories.map((c) => [
        c.id,
        palette.isDark ? c.darkColor : c.color,
      ])
    );

    if (this.viewMode === "fixed") {
      for (const [pageNum, rendered] of this.renderedPages.entries()) {
        this.renderFixedPageAnnotations(pageNum, rendered, catColors, palette.isDark);
      }
    } else {
      this.renderLiquidAnnotations(catColors, palette.isDark);
    }
  }

  private renderFixedPageAnnotations(
    pageNum: number,
    rendered: RenderedFixedPage,
    catColors: Map<string, string>,
    isDark: boolean
  ): void {
    const layer = rendered.annotationLayerEl;
    layer.empty();

    const pageAnchors = this.anchors.filter((a) => a.page === pageNum);
    for (const anchor of pageAnchors) {
      const color = catColors.get(anchor.category) ?? "#E7B416";
      let rects = anchor.rects;

      // Cross-mode / fuzzy fallback when structural rects aren't yet resolved
      if ((!rects || rects.length === 0) && anchor.selector) {
        const textIdx = this.pageTextCache.get(pageNum);
        if (textIdx) {
          if (anchor.textRange) {
            rects = this.computeNormalizedRectsForItemRange(
              textIdx,
              anchor.textRange[0],
              anchor.textRange[1]
            );
          } else {
            const m = matchTextQuoteSelector(textIdx.fullText, anchor.selector);
            if (m) {
              rects = this.computeNormalizedRectsForCharRange(
                textIdx,
                m.start,
                m.end
              );
            }
          }
        }
      }

      if (!rects || rects.length === 0) continue;

      if (anchor.type === "snip") {
        const [l, t, r, b] = rects[0];
        const box = layer.createDiv({ cls: "br-snip-box" });
        box.dataset.anchorId = anchor.id;
        box.style.left = `${l * 100}%`;
        box.style.top = `${t * 100}%`;
        box.style.width = `${Math.max(0.005, r - l) * 100}%`;
        box.style.height = `${Math.max(0.005, b - t) * 100}%`;
        box.style.borderColor = color;
        box.addEventListener("click", (e) => {
          e.stopPropagation();
          this.opts.onAnchorClick?.(anchor.id, e);
        });
        continue;
      }

      for (const [l, t, r, b] of rects) {
        const mark = layer.createDiv({
          cls: isDark ? "br-pdf-hl br-pdf-hl-dark" : "br-pdf-hl br-pdf-hl-light",
        });
        mark.dataset.anchorId = anchor.id;
        mark.style.left = `${l * 100}%`;
        mark.style.top = `${t * 100}%`;
        mark.style.width = `${Math.max(0.003, r - l) * 100}%`;
        mark.style.height = `${Math.max(0.006, b - t) * 100}%`;
        mark.style.backgroundColor = color;
        mark.addEventListener("click", (e) => {
          e.stopPropagation();
          this.opts.onAnchorClick?.(anchor.id, e);
        });
      }
    }
  }

  private renderLiquidAnnotations(
    catColors: Map<string, string>,
    isDark: boolean
  ): void {
    // Clear existing inline mark highlights while preserving DOM text
    const existingMarks = Array.from(
      this.pagesHost.querySelectorAll<HTMLElement>(".br-liquid-hl")
    );
    for (const mark of existingMarks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      mark.remove();
      parent.normalize();
    }

    for (const anchor of this.anchors) {
      if (anchor.page === undefined || !anchor.selector?.exact) continue;
      const pageEl = this.pagesHost.querySelector<HTMLElement>(
        `.br-liquid-page[data-page-number="${anchor.page}"]`
      );
      if (!pageEl) continue;

      const color = catColors.get(anchor.category) ?? "#E7B416";
      this.highlightSelectorInElement(
        pageEl,
        anchor.id,
        anchor.selector,
        color,
        isDark
      );
    }
  }

  private highlightSelectorInElement(
    root: HTMLElement,
    anchorId: string,
    selector: { exact: string; prefix: string; suffix: string },
    color: string,
    isDark: boolean
  ): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let full = "";
    const offsets: Array<{ node: Text; start: number; end: number }> = [];
    let lastBlock: Element | null = null;

    let cur = walker.nextNode();
    while (cur) {
      const t = cur as Text;
      const val = t.textContent ?? "";
      if (
        val.length > 0 &&
        !t.parentElement?.closest(".br-liquid-page-badge, .br-liquid-figure")
      ) {
        const block = t.parentElement?.closest(".br-liquid-block") ?? null;
        if (lastBlock && block && block !== lastBlock && !full.endsWith("\n")) {
          full += "\n";
        }
        lastBlock = block;
        const start = full.length;
        full += val;
        offsets.push({ node: t, start, end: full.length });
      }
      cur = walker.nextNode();
    }

    const match = matchTextQuoteSelector(full, selector);
    if (!match) return;

    // Wrap each overlapping Text node slice from end-to-start so DOM splits stay valid
    for (let i = offsets.length - 1; i >= 0; i--) {
      const span = offsets[i];
      const ovStart = Math.max(match.start, span.start);
      const ovEnd = Math.min(match.end, span.end);
      if (ovStart >= ovEnd) continue;

      const localStart = ovStart - span.start;
      const localEnd = ovEnd - span.start;
      const targetNode = span.node;
      if (!targetNode.isConnected) continue;

      const range = document.createRange();
      range.setStart(targetNode, localStart);
      range.setEnd(targetNode, localEnd);

      const mark = document.createElement("mark");
      mark.className = isDark ? "br-liquid-hl br-liquid-hl-dark" : "br-liquid-hl";
      mark.dataset.anchorId = anchorId;
      mark.style.setProperty("--br-hl-color", color);
      mark.addEventListener("click", (e) => {
        e.stopPropagation();
        this.opts.onAnchorClick?.(anchorId, e);
      });

      try {
        range.surroundContents(mark);
      } catch {
        // Fallback if text node was partially split by an overlapping mark
        try {
          const frag = range.extractContents();
          mark.appendChild(frag);
          range.insertNode(mark);
        } catch {
          // Ignore unrecoverable DOM mutation conflict
        }
      }
    }
  }

  pulseAnchor(anchorId: string): void {
    const els = Array.from(
      this.pagesHost.querySelectorAll<HTMLElement>(`[data-anchor-id="${anchorId}"]`)
    );
    if (els.length === 0) return;
    els[0].scrollIntoView({ block: "center", behavior: "smooth" });
    for (const el of els) {
      el.classList.add("br-anchor-pulse");
      window.setTimeout(() => el.classList.remove("br-anchor-pulse"), 1800);
    }
  }

  onLocationChange(cb: (loc: BookLocation) => void): () => void {
    this.locationListeners.add(cb);
    return () => this.locationListeners.delete(cb);
  }

  onSelectionChange(cb: (sel: SelectionInfo | null) => void): () => void {
    this.selectionListeners.add(cb);
    return () => this.selectionListeners.delete(cb);
  }

  getActiveTextRoot(): HTMLElement | null {
    if (this.viewMode === "liquid") {
      return (
        this.pagesHost.querySelector<HTMLElement>(
          `.br-liquid-page[data-page-number="${this.currentPage}"]`
        ) ?? this.pagesHost
      );
    }
    return this.renderedPages.get(this.currentPage)?.textLayerEl ?? null;
  }

  getScrollContainer(): HTMLElement {
    return this.scrollContainer;
  }

  /**
   * Generates a cover thumbnail PNG/JPEG data URL from page 1 for the Library View.
   */
  static async renderCoverThumbnail(
    buffer: ArrayBuffer,
    maxWidth = 240
  ): Promise<string | null> {
    ensurePdfWorkerInitialized();
    const copy = new Uint8Array(buffer.slice(0));
    const task = pdfjsLib.getDocument({ data: copy, useSystemFonts: true });
    let doc: pdfjsLib.PDFDocumentProxy | null = null;
    try {
      doc = await task.promise;
      const page = await doc.getPage(1);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(1, maxWidth / Math.max(1, vp1.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      await page.render({ canvas, viewport: vp }).promise;
      const url = canvas.toDataURL("image/jpeg", 0.82);
      canvas.width = 0;
      canvas.height = 0;
      return url;
    } catch {
      return null;
    } finally {
      await doc?.cleanup().catch(() => {});
      await doc?.loadingTask.destroy().catch(() => {});
    }
  }

  // ---- Internal layout & rendering machinery ----

  private bindEvents(): void {
    this.scrollContainer.addEventListener(
      "scroll",
      () => {
        if (this.isRebuilding || this.isProgrammaticScroll || this.isDestroyed) return;
        if (this.scrollRaf !== null) return;
        this.scrollRaf = requestAnimationFrame(() => {
          this.scrollRaf = null;
          if (this.isRebuilding || this.isProgrammaticScroll || this.isDestroyed) {
            return;
          }
          this.syncCurrentPageFromScroll();
          void this.updateVisiblePages();
        });
      },
      { passive: true }
    );

    document.addEventListener("selectionchange", this.handleDocSelectionChange);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.isDestroyed || this.isRebuilding) return;
      // Liquid Mode reflows natively via CSS without tearing down DOM
      if (this.viewMode !== "fixed") return;
      if (this.resizeDebounceTimer !== null) {
        window.clearTimeout(this.resizeDebounceTimer);
      }
      this.resizeDebounceTimer = window.setTimeout(() => {
        this.resizeDebounceTimer = null;
        if (!this.isDestroyed && this.viewMode === "fixed") {
          void this.rebuildLayoutPreservePage();
        }
      }, 180);
    });
    this.resizeObserver.observe(this.scrollContainer);
  }

  private handleDocSelectionChange = (): void => {
    if (this.isDestroyed) return;
    const sel = this.extractSelection();
    for (const cb of this.selectionListeners) {
      cb(sel);
    }
  };

  private async rebuildLayoutPreservePage(): Promise<void> {
    const savedPage = this.currentPage;
    const savedRatio = this.currentScrollRatio;
    await this.rebuildLayout();
    await this.goToLocation({ page: savedPage, scrollRatio: savedRatio });
  }

  private async rebuildLayout(): Promise<void> {
    if (!this.pdfDoc) return;
    this.isRebuilding = true;
    this.renderGeneration++;
    try {
      this.clearRenderedFixedPages();
      this.fixedSlots.clear();
      this.pagesHost.empty();

      this.pagesHost.className = "br-pdf-pages-host";
      if (this.viewMode === "liquid") {
        this.pagesHost.addClass("br-mode-liquid");
        this.applyLiquidTypographyStyles();
        await this.buildLiquidSlots();
        return;
      }

      this.pagesHost.addClass("br-mode-fixed");
      this.pagesHost.addClass(`br-layout-${this.layoutMode}`);

      const total = this.pdfDoc.numPages;
      const firstDim = this.pageDimensions.get(1) ?? { width: 612, height: 792 };
      const sampleCrop = this.getEffectiveCropForPage(Math.min(total, 5));
      const defaultScale = this.computeDisplayScale(
        firstDim.width,
        firstDim.height,
        sampleCrop
      );
      const slotW = Math.round(
        Math.max(0.25, sampleCrop[2] - sampleCrop[0]) * firstDim.width * defaultScale
      );
      const slotH = Math.round(
        Math.max(0.25, sampleCrop[3] - sampleCrop[1]) * firstDim.height * defaultScale
      );

      if (this.layoutMode === "two-page-spread") {
        const settings = this.opts.getSettings();
        const spreadGroups = buildSpreadGroups(total, settings.twoPageCoverOffset);
        for (const group of spreadGroups) {
          const spreadEl = this.pagesHost.createDiv({ cls: "br-pdf-spread" });
          for (const pNum of group) {
            const slot = spreadEl.createDiv({ cls: "br-pdf-page-slot" });
            slot.dataset.pageNumber = String(pNum);
            slot.style.width = `${slotW}px`;
            slot.style.height = `${slotH}px`;
            this.fixedSlots.set(pNum, slot);
          }
        }
      } else {
        for (let p = 1; p <= total; p++) {
          const dim = this.pageDimensions.get(p) ?? firstDim;
          const pCrop = this.getEffectiveCropForPage(p);
          const pScale = this.computeDisplayScale(dim.width, dim.height, pCrop);
          const slot = this.pagesHost.createDiv({ cls: "br-pdf-page-slot" });
          slot.dataset.pageNumber = String(p);
          slot.style.width = `${Math.round(
            Math.max(0.25, pCrop[2] - pCrop[0]) * dim.width * pScale
          )}px`;
          slot.style.height = `${Math.round(
            Math.max(0.25, pCrop[3] - pCrop[1]) * dim.height * pScale
          )}px`;
          this.fixedSlots.set(p, slot);
        }
      }

      await this.updateVisiblePages();
    } finally {
      this.isRebuilding = false;
    }
  }

  private applyLiquidStyleAndPreservePosition(
    savedPage: number,
    savedRatio: number
  ): void {
    this.isProgrammaticScroll = true;
    this.applyLiquidTypographyStyles();
    const slot = this.fixedSlots.get(savedPage);
    if (slot) {
      this.scrollContainer.scrollTop =
        slot.offsetTop + slot.offsetHeight * savedRatio;
    }
    this.renderAnnotationLayer(this.anchors);
    requestAnimationFrame(() => {
      this.isProgrammaticScroll = false;
    });
  }

  private applyLiquidTypographyStyles(): void {
    const settings = this.opts.getSettings();
    const palette = resolveActivePalette(settings);
    const darkComp = settings.darkModeOpticalCompensation && palette.isDark;
    const isNarrow = Platform.isMobile || window.innerWidth < 720;
    const measure =
      isNarrow || settings.lineMeasureCh >= 100
        ? "100%"
        : `${settings.lineMeasureCh}ch`;
    const effectiveFontPx = resolveEffectiveFontSizePx(
      settings.fontSizePx,
      this.zoomLevel
    );

    this.pagesHost.style.setProperty("--br-liquid-measure", measure);
    this.pagesHost.style.setProperty("--br-liquid-line-height", String(settings.lineHeight));
    this.pagesHost.style.setProperty(
      "--br-liquid-para-space",
      `${settings.paragraphSpacingEm}em`
    );
    this.pagesHost.style.setProperty("--br-liquid-align", settings.textAlign);
    this.pagesHost.style.setProperty(
      "--br-liquid-hyphens",
      settings.hyphenation ? "auto" : "none"
    );
    this.pagesHost.style.setProperty(
      "--br-liquid-font",
      resolveFontStack(settings.fontFamily)
    );
    this.pagesHost.style.setProperty("--br-liquid-size", `${effectiveFontPx}px`);
    this.pagesHost.style.setProperty(
      "--br-liquid-weight",
      darkComp ? "350" : "400"
    );
    this.pagesHost.style.setProperty(
      "--br-liquid-spacing",
      darkComp ? "0.015em" : "normal"
    );
  }

  private async buildLiquidSlots(): Promise<void> {
    if (!this.pdfDoc) return;
    const total = this.pdfDoc.numPages;

    if (!this.repeatingHeadersFooters) {
      this.repeatingHeadersFooters = await this.computeRepeatingHeadersFooters();
    }

    for (let p = 1; p <= total; p++) {
      const slot = this.pagesHost.createDiv({
        cls: "br-liquid-page br-liquid-placeholder",
      });
      slot.dataset.pageNumber = String(p);
      this.fixedSlots.set(p, slot);
    }

    await this.updateVisiblePages();
  }

  private async computeRepeatingHeadersFooters(): Promise<Set<string>> {
    if (!this.pdfDoc) return new Set();
    const total = this.pdfDoc.numPages;
    const step = Math.max(1, Math.floor(total / 10));
    const samples: Array<{ pageWidth: number; pageHeight: number; items: PdfRawTextItem[] }> = [];

    for (let p = 1; p <= total && samples.length < 10; p += step) {
      const page = await this.pdfDoc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      samples.push({
        pageWidth: vp.width,
        pageHeight: vp.height,
        items: tc.items as PdfRawTextItem[],
      });
    }

    return detectRepeatingHeadersFooters(samples);
  }

  private async checkBookHasExtractableText(): Promise<boolean> {
    if (!this.pdfDoc) return false;
    const threshold = this.opts.getSettings().scannedPageThresholdChars;
    const total = this.pdfDoc.numPages;
    const samplePages = new Set<number>();
    for (let i = 1; i <= Math.min(total, 10); i++) {
      samplePages.add(i);
    }
    if (total > 10) {
      samplePages.add(Math.floor(total * 0.25));
      samplePages.add(Math.floor(total * 0.5));
      samplePages.add(Math.floor(total * 0.75));
    }

    let textPages = 0;
    for (const p of samplePages) {
      const page = await this.pdfDoc.getPage(p);
      const tc = await page.getTextContent();
      const chars = (tc.items as PdfRawTextItem[]).reduce(
        (sum, it) => sum + (it.str ? it.str.replace(/\s+/g, "").length : 0),
        0
      );
      if (chars >= threshold) textPages++;
    }
    return textPages > 0;
  }

  private syncCurrentPageFromScroll(): void {
    if (
      this.isRebuilding ||
      this.isProgrammaticScroll ||
      this.layoutMode === "single-snap" ||
      this.layoutMode === "two-page-spread"
    ) {
      return;
    }

    const containerTop = this.scrollContainer.scrollTop;
    const viewMid = containerTop + this.scrollContainer.clientHeight * 0.35;

    let bestPage = this.currentPage;
    for (const [pageNum, slot] of this.fixedSlots.entries()) {
      // Skip collapsed or hidden slots (offsetHeight <= 0) so page index never jumps to the end
      if (slot.offsetHeight <= 0) continue;
      if (slot.offsetTop <= viewMid && slot.offsetTop + slot.offsetHeight >= containerTop) {
        bestPage = pageNum;
        if (slot.offsetTop + slot.offsetHeight >= viewMid) break;
      }
    }

    const activeSlot = this.fixedSlots.get(bestPage);
    if (activeSlot && activeSlot.offsetHeight > 0) {
      this.currentScrollRatio = Math.max(
        0,
        Math.min(
          1,
          (containerTop - activeSlot.offsetTop) / activeSlot.offsetHeight
        )
      );
    }

    if (bestPage !== this.currentPage) {
      this.currentPage = bestPage;
      this.emitLocationChange();
    }
  }

  private async updateVisiblePages(): Promise<void> {
    if (!this.pdfDoc || this.isDestroyed) return;
    if (this.isUpdatingVisible) {
      this.needsVisibleUpdate = true;
      return;
    }

    this.isUpdatingVisible = true;
    try {
      do {
        this.needsVisibleUpdate = false;
        await this.performVisiblePagesUpdate();
      } while (this.needsVisibleUpdate && !this.isDestroyed);
    } finally {
      this.isUpdatingVisible = false;
    }
  }

  private async performVisiblePagesUpdate(): Promise<void> {
    if (!this.pdfDoc || this.isDestroyed) return;
    const settings = this.opts.getSettings();
    const buffer = Platform.isMobile
      ? settings.mobilePageBuffer
      : settings.desktopPageBuffer;
    const total = this.pdfDoc.numPages;

    const visibleRange = new Set<number>();
    if (this.layoutMode === "two-page-spread") {
      const groups = buildSpreadGroups(total, settings.twoPageCoverOffset);
      const activeIdx = groups.findIndex((g) => g.includes(this.currentPage));
      const idx = activeIdx >= 0 ? activeIdx : 0;
      for (let g = Math.max(0, idx - 1); g <= Math.min(groups.length - 1, idx + 1); g++) {
        for (const p of groups[g]) visibleRange.add(p);
      }
      this.pagesHost
        .querySelectorAll<HTMLElement>(".br-pdf-spread")
        .forEach((el, sIdx) => {
          el.classList.toggle("is-active", sIdx === idx);
        });
    } else if (this.layoutMode === "single-snap") {
      for (
        let p = Math.max(1, this.currentPage - buffer);
        p <= Math.min(total, this.currentPage + buffer);
        p++
      ) {
        visibleRange.add(p);
      }
      for (const [pNum, slot] of this.fixedSlots.entries()) {
        slot.classList.toggle("is-active", pNum === this.currentPage);
      }
    } else if (this.viewMode === "liquid") {
      // Include all slots physically overlapping an extended viewport window + currentPage buffer
      const scrollTop = this.scrollContainer.scrollTop;
      const viewH = Math.max(400, this.scrollContainer.clientHeight);
      const minTop = scrollTop - viewH * 1.2;
      const maxBottom = scrollTop + viewH * 2.4;

      for (const [pNum, slot] of this.fixedSlots.entries()) {
        const sTop = slot.offsetTop;
        const sBot = sTop + slot.offsetHeight;
        if (sBot >= minTop && sTop <= maxBottom) {
          visibleRange.add(pNum);
        }
      }
      for (
        let p = Math.max(1, this.currentPage - 4);
        p <= Math.min(total, this.currentPage + 5);
        p++
      ) {
        visibleRange.add(p);
      }
    } else {
      for (
        let p = Math.max(1, this.currentPage - buffer);
        p <= Math.min(total, this.currentPage + buffer);
        p++
      ) {
        visibleRange.add(p);
      }
    }

    if (this.viewMode === "liquid") {
      const gen = this.renderGeneration;
      const toRender: Array<{ pNum: number; slot: HTMLElement }> = [];
      for (const pNum of Array.from(visibleRange).sort((a, b) => a - b)) {
        const slot = this.fixedSlots.get(pNum);
        if (slot && !slot.hasChildNodes()) {
          toRender.push({ pNum, slot });
        }
      }

      if (toRender.length > 0) {
        const scrollTopBefore = this.scrollContainer.scrollTop;
        const aboveSlots = toRender
          .filter(
            ({ slot }) =>
              !this.isProgrammaticScroll &&
              slot.offsetTop + slot.offsetHeight <= scrollTopBefore + 4
          )
          .map(({ slot }) => ({ slot, prevH: slot.offsetHeight }));

        // Render missing visible Liquid pages concurrently for snappy fast scrolling
        await Promise.all(
          toRender.map(({ pNum, slot }) => this.renderLiquidPage(pNum, slot, gen))
        );

        if (this.isDestroyed || gen !== this.renderGeneration) return;
        for (const { slot } of toRender) {
          slot.removeClass("br-liquid-placeholder");
        }

        if (!this.isProgrammaticScroll && aboveSlots.length > 0) {
          let totalDelta = 0;
          for (const item of aboveSlots) {
            totalDelta += item.slot.offsetHeight - item.prevH;
          }
          if (totalDelta !== 0) {
            this.isProgrammaticScroll = true;
            this.scrollContainer.scrollTop += totalDelta;
            requestAnimationFrame(() => {
              this.isProgrammaticScroll = false;
            });
          }
        }
      }

      this.renderAnnotationLayer(this.anchors);
      this.scheduleLiquidPrewarm(total, gen);
      return;
    }

    // Unmount canvases outside active buffer to free GPU/WebView memory
    for (const [pNum, rendered] of Array.from(this.renderedPages.entries())) {
      if (!visibleRange.has(pNum)) {
        rendered.renderTask?.cancel();
        rendered.canvasEl.width = 0;
        rendered.canvasEl.height = 0;
        rendered.slotEl.empty();
        this.renderedPages.delete(pNum);
      }
    }

    const gen = this.renderGeneration;
    if (visibleRange.has(this.currentPage) && !this.renderedPages.has(this.currentPage)) {
      await this.renderFixedPage(this.currentPage, gen);
    }

    for (const pNum of visibleRange) {
      if (this.isDestroyed || gen !== this.renderGeneration) return;
      if (!this.renderedPages.has(pNum)) {
        await this.renderFixedPage(pNum, gen);
      }
    }
  }

  private scheduleLiquidPrewarm(total: number, generation: number): void {
    if (this.prewarmTimer !== null) {
      window.clearTimeout(this.prewarmTimer);
    }
    this.prewarmTimer = window.setTimeout(() => {
      this.prewarmTimer = null;
      if (
        this.isDestroyed ||
        this.viewMode !== "liquid" ||
        generation !== this.renderGeneration
      ) {
        return;
      }
      const nextToWarm: Array<{ pNum: number; slot: HTMLElement }> = [];
      for (
        let p = Math.max(1, this.currentPage - 2);
        p <= Math.min(total, this.currentPage + 8) && nextToWarm.length < 3;
        p++
      ) {
        const slot = this.fixedSlots.get(p);
        if (slot && !slot.hasChildNodes()) {
          nextToWarm.push({ pNum: p, slot });
        }
      }
      if (nextToWarm.length === 0) return;
      void Promise.all(
        nextToWarm.map(async ({ pNum, slot }) => {
          await this.renderLiquidPage(pNum, slot, generation);
          if (generation === this.renderGeneration) {
            slot.removeClass("br-liquid-placeholder");
          }
        })
      ).then(() => {
        if (!this.isDestroyed && generation === this.renderGeneration) {
          this.renderAnnotationLayer(this.anchors);
        }
      });
    }, 60);
  }

  private computeDisplayScale(
    pageWidth: number,
    pageHeight: number,
    crop: CropBox
  ): number {
    const padX = Platform.isMobile || window.innerWidth < 720 ? 12 : 28;
    const containerW = Math.max(240, this.scrollContainer.clientWidth - padX);
    const containerH = Math.max(300, this.scrollContainer.clientHeight - 24);
    const spreadMultiplier = this.layoutMode === "two-page-spread" ? 0.48 : 1.0;

    const croppedW = Math.max(pageWidth * 0.48, (crop[2] - crop[0]) * pageWidth);
    const croppedH = Math.max(pageHeight * 0.35, (crop[3] - crop[1]) * pageHeight);

    switch (this.fitMode) {
      case "height":
        return Math.max(0.3, (containerH / croppedH) * 0.96);
      case "content-width":
        return Math.max(0.3, (containerW * spreadMultiplier) / croppedW);
      case "custom":
        return Math.max(0.3, this.zoomLevel);
      case "width":
      default:
        return this.autoCrop && isCropBoxActive(crop)
          ? Math.max(0.3, (containerW * spreadMultiplier) / croppedW)
          : Math.max(0.3, (containerW * spreadMultiplier) / pageWidth);
    }
  }

  private getEffectiveCropForPage(pageNum: number): CropBox {
    if (!this.cropBox) return DEFAULT_CROP_BOX;
    return pageNum % 2 === 1 ? this.cropBox.odd : this.cropBox.even;
  }

  private async computeBookAutoCropBox(): Promise<CropBoxPair | null> {
    if (!this.pdfDoc) return null;
    const total = this.pdfDoc.numPages;
    const padding = this.opts.getSettings().cropPadding;
    const samplePages = new Set<number>();
    const startPage = Math.min(total, 4);
    const step = Math.max(1, Math.floor((total - startPage + 1) / 8));
    for (let p = startPage; p <= total && samplePages.size < 8; p += step) {
      samplePages.add(p);
    }
    if (samplePages.size === 0) samplePages.add(1);

    let oddBox: CropBox | null = null;
    let evenBox: CropBox | null = null;

    for (const p of samplePages) {
      try {
        const page = await this.pdfDoc.getPage(p);
        const vp = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent();
        const bounds = computeTextItemsBoundingBox(
          tc.items as PdfRawTextItem[],
          vp.width,
          vp.height,
          padding
        );
        if (bounds.charCount < 80) continue;
        if (p % 2 === 1) {
          oddBox = oddBox ? unionCropBoxes(oddBox, bounds.box) : bounds.box;
        } else {
          evenBox = evenBox ? unionCropBoxes(evenBox, bounds.box) : bounds.box;
        }
      } catch {
        // Ignore individual page probe failure
      }
    }

    if (!oddBox && !evenBox) return null;
    const fallback = oddBox ?? evenBox ?? DEFAULT_CROP_BOX;
    return {
      odd: oddBox ?? fallback,
      even: evenBox ?? fallback,
    };
  }

  private async renderFixedPage(pageNum: number, generation: number): Promise<void> {
    if (!this.pdfDoc || this.isDestroyed || generation !== this.renderGeneration) return;
    const slotEl = this.fixedSlots.get(pageNum);
    if (!slotEl) return;

    const page = await this.pdfDoc.getPage(pageNum);
    if (this.isDestroyed || generation !== this.renderGeneration) return;

    const baseVp = page.getViewport({ scale: 1 });
    this.pageDimensions.set(pageNum, { width: baseVp.width, height: baseVp.height });

    const settings = this.opts.getSettings();
    const tc = await page.getTextContent();
    if (this.isDestroyed || generation !== this.renderGeneration) return;

    const textBounds = computeTextItemsBoundingBox(
      tc.items as PdfRawTextItem[],
      baseVp.width,
      baseVp.height,
      settings.cropPadding
    );

    let crop = this.getEffectiveCropForPage(pageNum);
    if (this.autoCrop) {
      if (textBounds.charCount < settings.scannedPageThresholdChars) {
        // Cover / illustration / scanned page: check pixel ink box on page itself, never use another page's narrow box
        crop = await this.detectPageCropBox(page, settings.cropPadding);
        if (this.isDestroyed || generation !== this.renderGeneration) return;
      } else {
        crop = isCropBoxActive(crop)
          ? unionCropBoxes(crop, textBounds.box)
          : textBounds.box;
        const prevPair = this.cropBox ?? {
          odd: [...crop] as CropBox,
          even: [...crop] as CropBox,
        };
        if (pageNum % 2 === 1) prevPair.odd = unionCropBoxes(prevPair.odd, crop);
        else prevPair.even = unionCropBoxes(prevPair.even, crop);
        this.cropBox = prevPair;
      }
    }

    const scale = this.computeDisplayScale(baseVp.width, baseVp.height, crop);
    const displayVp = page.getViewport({ scale });

    const rawDpr = window.devicePixelRatio || 1;
    const dpr = Platform.isMobile
      ? Math.min(rawDpr, settings.mobileMaxDpr)
      : rawDpr;
    const renderVp = page.getViewport({ scale: scale * dpr });

    slotEl.empty();

    const cropLeftPx = crop[0] * displayVp.width;
    const cropTopPx = crop[1] * displayVp.height;
    const cropW = Math.max(40, (crop[2] - crop[0]) * displayVp.width);
    const cropH = Math.max(40, (crop[3] - crop[1]) * displayVp.height);

    slotEl.style.width = `${Math.round(cropW)}px`;
    slotEl.style.height = `${Math.round(cropH)}px`;

    const frameEl = slotEl.createDiv({ cls: "br-pdf-frame" });
    frameEl.style.width = `${Math.round(cropW)}px`;
    frameEl.style.height = `${Math.round(cropH)}px`;

    const stageEl = frameEl.createDiv({ cls: "br-pdf-stage" });
    stageEl.style.width = `${Math.round(displayVp.width)}px`;
    stageEl.style.height = `${Math.round(displayVp.height)}px`;
    stageEl.style.transform = `translate(${-Math.round(cropLeftPx)}px, ${-Math.round(
      cropTopPx
    )}px)`;

    const canvasEl = stageEl.createEl("canvas", { cls: "br-pdf-canvas" });
    canvasEl.width = Math.max(1, Math.round(renderVp.width));
    canvasEl.height = Math.max(1, Math.round(renderVp.height));
    canvasEl.style.width = `${Math.round(displayVp.width)}px`;
    canvasEl.style.height = `${Math.round(displayVp.height)}px`;

    const annotationLayerEl = stageEl.createDiv({ cls: "br-annotation-layer" });
    const textLayerEl = stageEl.createDiv({ cls: "br-text-layer textLayer" });
    textLayerEl.style.setProperty("--scale-factor", String(scale));
    textLayerEl.style.setProperty("--total-scale-factor", String(scale));
    textLayerEl.style.setProperty("--scale-round-x", "1px");
    textLayerEl.style.setProperty("--scale-round-y", "1px");
    const linkLayerEl = stageEl.createDiv({ cls: "br-pdf-link-layer" });
    const snipOverlayEl = stageEl.createDiv({ cls: "br-pdf-snip-layer" });

    const renderedObj: RenderedFixedPage = {
      pageNumber: pageNum,
      slotEl,
      frameEl,
      stageEl,
      canvasEl,
      textLayerEl,
      annotationLayerEl,
      linkLayerEl,
      snipOverlayEl,
      pageWidth: baseVp.width,
      pageHeight: baseVp.height,
      scale,
      cropBox: crop,
    };
    this.renderedPages.set(pageNum, renderedObj);

    const renderTask = page.render({
      canvas: canvasEl,
      viewport: renderVp,
    });
    renderedObj.renderTask = renderTask;

    try {
      await renderTask.promise;
    } catch {
      return;
    }

    if (this.isDestroyed || generation !== this.renderGeneration) return;

    // Apply 256-entry Image-Safe Luminance LUT pipeline
    if (settings.lutEnabled) {
      await this.applyLutPipelineToCanvas(page, canvasEl, renderVp.transform);
    }

    // Reuse already-fetched textContent inside index & TextLayer
    await this.ensurePageTextIndex(pageNum, page, tc);
    if (this.isDestroyed || generation !== this.renderGeneration) return;

    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: tc,
      container: textLayerEl,
      viewport: displayVp,
    });
    await textLayer.render();

    // Render clickable PDF internal/external links
    await this.renderPdfLinkAnnotations(page, displayVp, linkLayerEl);

    // Hit-test clicks on highlighted regions even when textLayer sits on top
    stageEl.addEventListener("click", (e) => {
      if (this.snipModeActive || e.altKey || e.shiftKey) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const sRect = stageEl.getBoundingClientRect();
      if (sRect.width <= 0 || sRect.height <= 0) return;
      const nx = (e.clientX - sRect.left) / sRect.width;
      const ny = (e.clientY - sRect.top) / sRect.height;
      const hit = this.anchors.find(
        (a) =>
          a.page === pageNum &&
          a.rects?.some(
            ([l, t, r, b]) => nx >= l && nx <= r && ny >= t && ny <= b
          )
      );
      if (hit) {
        e.stopPropagation();
        this.opts.onAnchorClick?.(hit.id, e);
      }
    });

    // Bind Rectangular Area Snip drag handler
    this.bindSnipDrag(renderedObj);

    // Render saved highlights & snips
    const palette = resolveActivePalette(settings);
    const catColors = new Map(
      settings.highlightCategories.map((c) => [
        c.id,
        palette.isDark ? c.darkColor : c.color,
      ])
    );
    this.renderFixedPageAnnotations(pageNum, renderedObj, catColors, palette.isDark);
  }

  private async detectPageCropBox(
    page: pdfjsLib.PDFPageProxy,
    padding: number
  ): Promise<CropBox> {
    const thumbVp = page.getViewport({ scale: 0.35 });
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(thumbVp.width));
    c.height = Math.max(1, Math.round(thumbVp.height));
    try {
      await page.render({ canvas: c, viewport: thumbVp }).promise;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return DEFAULT_CROP_BOX;
      const img = ctx.getImageData(0, 0, c.width, c.height);
      return detectInkBoundingBoxFromPixels(img.data, c.width, c.height, padding);
    } catch {
      return DEFAULT_CROP_BOX;
    } finally {
      c.width = 0;
      c.height = 0;
    }
  }

  private async applyLutPipelineToCanvas(
    page: pdfjsLib.PDFPageProxy,
    canvasEl: HTMLCanvasElement,
    viewportTransform: number[]
  ): Promise<void> {
    const settings = this.opts.getSettings();
    const palette = resolveActivePalette(settings);
    const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    let imageAnalysis: OperatorImageAnalysis = {
      imageRegions: [],
      maxSingleImageCoverage: 0,
      totalImageCoverage: 0,
    };

    try {
      const opList = await page.getOperatorList();
      imageAnalysis = extractImageRegionsFromOperatorList(
        opList.fnArray,
        opList.argsArray,
        viewportTransform,
        canvasEl.width,
        canvasEl.height,
        {
          save: pdfjsLib.OPS.save,
          restore: pdfjsLib.OPS.restore,
          transform: pdfjsLib.OPS.transform,
          paintImageXObject: pdfjsLib.OPS.paintImageXObject,
          paintInlineImageXObject: pdfjsLib.OPS.paintInlineImageXObject,
          paintImageMaskXObject: pdfjsLib.OPS.paintImageMaskXObject,
          paintImageXObjectRepeat: pdfjsLib.OPS.paintImageXObjectRepeat,
          paintFormXObjectBegin: pdfjsLib.OPS.paintFormXObjectBegin,
          paintFormXObjectEnd: pdfjsLib.OPS.paintFormXObjectEnd,
        }
      );
    } catch {
      // Proceed cleanly without image exclusion if operator list unavailable
    }

    const lut = buildLuminanceLut(
      palette.background,
      palette.foreground,
      settings.inkWeightGamma
    );
    const imgData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
    applyImageSafeLutToBuffer(
      imgData.data,
      canvasEl.width,
      canvasEl.height,
      lut,
      imageAnalysis,
      {
        preserveImages: settings.preserveImagesInDarkLut,
        darkPageAutoSkip: settings.darkPageAutoSkip,
      }
    );
    ctx.putImageData(imgData, 0, 0);
  }

  private async renderPdfLinkAnnotations(
    page: pdfjsLib.PDFPageProxy,
    viewport: pdfjsLib.PageViewport,
    linkLayerEl: HTMLElement
  ): Promise<void> {
    try {
      const annotations = await page.getAnnotations();
      for (const annot of annotations) {
        if (annot.subtype !== "Link" || !Array.isArray(annot.rect)) continue;
        const p1 = viewport.convertToViewportPoint(annot.rect[0], annot.rect[1]);
        const p2 = viewport.convertToViewportPoint(annot.rect[2], annot.rect[3]);
        const rect = pdfjsLib.Util.normalizeRect([p1[0], p1[1], p2[0], p2[1]]);
        const link = linkLayerEl.createEl("a", { cls: "br-pdf-link" });
        link.style.left = `${rect[0]}px`;
        link.style.top = `${rect[1]}px`;
        link.style.width = `${Math.max(4, rect[2] - rect[0])}px`;
        link.style.height = `${Math.max(4, rect[3] - rect[1])}px`;

        if (annot.url) {
          link.href = annot.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.title = annot.url;
        } else if (annot.dest) {
          link.href = "#";
          link.title = "Jump to internal destination";
          link.addEventListener("click", async (e) => {
            e.preventDefault();
            const targetPage = await this.resolveDestToPage(annot.dest);
            if (targetPage) {
              await this.goToLocation({ page: targetPage, recordHistory: true });
            }
          });
        }
      }
    } catch {
      // Non-critical if page has malformed annotations
    }
  }

  private bindSnipDrag(rendered: RenderedFixedPage): void {
    let startX = 0;
    let startY = 0;
    let boxEl: HTMLElement | null = null;
    let dragging = false;

    const onPointerDown = (e: PointerEvent) => {
      const wantSnip = this.snipModeActive || (e.shiftKey && e.button === 0 && !e.altKey);
      if (!wantSnip) return;
      const stageRect = rendered.stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      dragging = true;
      startX = clamp01((e.clientX - stageRect.left) / stageRect.width);
      startY = clamp01((e.clientY - stageRect.top) / stageRect.height);

      boxEl = rendered.snipOverlayEl.createDiv({ cls: "br-snip-preview" });
      boxEl.style.left = `${startX * 100}%`;
      boxEl.style.top = `${startY * 100}%`;
      rendered.stageEl.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging || !boxEl) return;
      const stageRect = rendered.stageEl.getBoundingClientRect();
      const curX = clamp01((e.clientX - stageRect.left) / stageRect.width);
      const curY = clamp01((e.clientY - stageRect.top) / stageRect.height);

      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const right = Math.max(startX, curX);
      const bottom = Math.max(startY, curY);

      boxEl.style.left = `${left * 100}%`;
      boxEl.style.top = `${top * 100}%`;
      boxEl.style.width = `${(right - left) * 100}%`;
      boxEl.style.height = `${(bottom - top) * 100}%`;
    };

    const onPointerUp = async (e: PointerEvent) => {
      if (!dragging || !boxEl) return;
      dragging = false;
      const stageRect = rendered.stageEl.getBoundingClientRect();
      const curX = clamp01((e.clientX - stageRect.left) / stageRect.width);
      const curY = clamp01((e.clientY - stageRect.top) / stageRect.height);
      boxEl.remove();
      boxEl = null;

      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const right = Math.max(startX, curX);
      const bottom = Math.max(startY, curY);

      if (right - left < 0.02 || bottom - top < 0.02) return;

      const normRect: NormalizedRect = [
        Number(left.toFixed(4)),
        Number(top.toFixed(4)),
        Number(right.toFixed(4)),
        Number(bottom.toFixed(4)),
      ];

      const pngBytes = await this.cropCanvasRegionPng(rendered.canvasEl, normRect);
      if (pngBytes && this.opts.onSnipRequest) {
        await this.opts.onSnipRequest({
          page: rendered.pageNumber,
          rect: normRect,
          pngBytes,
        });
      }
      this.setSnipMode(false);
    };

    rendered.stageEl.addEventListener("pointerdown", onPointerDown);
    rendered.stageEl.addEventListener("pointermove", onPointerMove);
    rendered.stageEl.addEventListener("pointerup", onPointerUp);
  }

  private async cropCanvasRegionPng(
    sourceCanvas: HTMLCanvasElement,
    rect: NormalizedRect
  ): Promise<ArrayBuffer | null> {
    const sx = Math.floor(rect[0] * sourceCanvas.width);
    const sy = Math.floor(rect[1] * sourceCanvas.height);
    const sw = Math.max(4, Math.ceil((rect[2] - rect[0]) * sourceCanvas.width));
    const sh = Math.max(4, Math.ceil((rect[3] - rect[1]) * sourceCanvas.height));

    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    const blob = await new Promise<Blob | null>((resolve) =>
      out.toBlob((b) => resolve(b), "image/png")
    );
    out.width = 0;
    out.height = 0;
    if (!blob) return null;
    return await blob.arrayBuffer();
  }

  private async renderLiquidPage(
    pageNum: number,
    slotEl: HTMLElement,
    generation: number
  ): Promise<void> {
    if (!this.pdfDoc || this.isDestroyed || generation !== this.renderGeneration) return;
    const page = await this.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });
    const settings = this.opts.getSettings();

    let model = this.liquidModelCache.get(pageNum);
    if (!model) {
      const [tc, opList, structTree] = await Promise.all([
        page.getTextContent({ includeMarkedContent: this.isTaggedPdf }),
        page.getOperatorList().catch(() => null),
        this.isTaggedPdf
          ? (page.getStructTree().catch(() => null) as Promise<PdfStructNode | null>)
          : Promise.resolve(null),
      ]);
      const rawItems = this.isTaggedPdf
        ? this.extractItemsWithMcid(tc.items)
        : (tc.items as PdfRawTextItem[]);

      // Detect image regions for inline figure extraction
      let imageRects: NormalizedRect[] = [];
      if (opList) {
        try {
          const analysis = extractImageRegionsFromOperatorList(
            opList.fnArray,
            opList.argsArray,
            vp1.transform,
            vp1.width,
            vp1.height,
            {
              save: pdfjsLib.OPS.save,
              restore: pdfjsLib.OPS.restore,
              transform: pdfjsLib.OPS.transform,
              paintImageXObject: pdfjsLib.OPS.paintImageXObject,
              paintInlineImageXObject: pdfjsLib.OPS.paintInlineImageXObject,
              paintImageMaskXObject: pdfjsLib.OPS.paintImageMaskXObject,
              paintImageXObjectRepeat: pdfjsLib.OPS.paintImageXObjectRepeat,
              paintFormXObjectBegin: pdfjsLib.OPS.paintFormXObjectBegin,
              paintFormXObjectEnd: pdfjsLib.OPS.paintFormXObjectEnd,
            }
          );
          imageRects = analysis.imageRegions.map((r) => [
            clamp01(r.x / vp1.width),
            clamp01(r.y / vp1.height),
            clamp01((r.x + r.width) / vp1.width),
            clamp01((r.y + r.height) / vp1.height),
          ]);
        } catch {
          // Non-fatal
        }
      }

      model = buildLiquidPageModel({
        pageNumber: pageNum,
        pageWidth: vp1.width,
        pageHeight: vp1.height,
        items: rawItems,
        structTree,
        imageRegions: imageRects,
        repeatingHeadersFooters: this.repeatingHeadersFooters ?? undefined,
        columnOverride: this.columnOverride,
        scannedThresholdChars: settings.scannedPageThresholdChars,
        fontStyles: tc.styles,
      });
      this.liquidModelCache.set(pageNum, model);
      await this.ensurePageTextIndex(pageNum, page, tc);
    }

    if (this.isDestroyed || generation !== this.renderGeneration) return;
    slotEl.empty();

    const badge = slotEl.createDiv({
      cls: "br-liquid-page-badge",
      text: `Page ${pageNum}`,
    });
    void badge;

    if (model.isImageOnly) {
      slotEl.createDiv({
        cls: "br-liquid-scanned-note",
        text: `Page ${pageNum} is image-only (displayed as figure).`,
      });
    }

    for (const block of model.blocks) {
      this.renderLiquidBlock(slotEl, block, page);
    }
  }

  private extractItemsWithMcid(items: Array<unknown>): PdfRawTextItem[] {
    const out: PdfRawTextItem[] = [];
    const mcidStack: Array<number | null> = [];

    for (const raw of items) {
      const obj = raw as Record<string, unknown>;
      if (obj.type === "beginMarkedContentProps" || obj.type === "beginMarkedContent") {
        const idStr = typeof obj.id === "string" ? obj.id : "";
        const m = /(\d+)$/.exec(idStr);
        mcidStack.push(m ? Number(m[1]) : null);
      } else if (obj.type === "endMarkedContent") {
        mcidStack.pop();
      } else if (typeof obj.str === "string") {
        out.push({
          str: obj.str,
          transform: (obj.transform as number[]) ?? [12, 0, 0, 12, 0, 0],
          width: Number(obj.width ?? 0),
          height: Number(obj.height ?? 0),
          fontName: typeof obj.fontName === "string" ? obj.fontName : "",
          hasEOL: Boolean(obj.hasEOL),
          mcid: mcidStack.length > 0 ? mcidStack[mcidStack.length - 1] : null,
        });
      }
    }
    return out;
  }

  private renderLiquidBlock(
    container: HTMLElement,
    block: LiquidBlock,
    page: pdfjsLib.PDFPageProxy
  ): void {
    if (block.kind === "figure") {
      const figWrap = container.createDiv({ cls: "br-liquid-figure br-liquid-block" });
      const placeholder = figWrap.createDiv({
        cls: "br-liquid-figure-loading",
        text: "Loading figure...",
      });
      void this.renderInlineFigureSnapshot(page, block.rect, figWrap, placeholder);
      return;
    }

    const tagName =
      block.kind === "heading"
        ? (`h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6")
        : block.kind === "list-item"
        ? "li"
        : block.kind === "blockquote"
        ? "blockquote"
        : "p";

    const el = container.createEl(tagName, {
      cls: `br-liquid-block br-liquid-${block.kind}`,
    });

    for (const run of block.runs) {
      const span = el.createSpan({
        cls: "br-liquid-run",
        text: run.text,
      });
      span.setAttribute("data-item-start", String(run.itemStart));
      span.setAttribute("data-item-end", String(run.itemEnd));
      if (run.isBold) span.addClass("br-run-bold");
      if (run.isItalic) span.addClass("br-run-italic");
    }
  }

  private async renderInlineFigureSnapshot(
    page: pdfjsLib.PDFPageProxy,
    rect: NormalizedRect,
    figWrap: HTMLElement,
    placeholder: HTMLElement
  ): Promise<void> {
    try {
      const vp = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      await page.render({ canvas, viewport: vp }).promise;

      const bytes = await this.cropCanvasRegionPng(canvas, rect);
      canvas.width = 0;
      canvas.height = 0;
      if (!bytes || !figWrap.isConnected) return;

      const blob = new Blob([bytes], { type: "image/png" });
      const url = URL.createObjectURL(blob);
      placeholder.remove();

      const img = figWrap.createEl("img", {
        cls: "br-liquid-figure-img",
        attr: { src: url, alt: `Figure from page ${page.pageNumber}` },
      });
      img.addEventListener("click", () => {
        this.opts.onImageLightbox?.(url, `Page ${page.pageNumber} Figure`);
      });
    } catch {
      placeholder.setText("Figure unavailable");
    }
  }

  private async ensurePageTextIndex(
    pageNum: number,
    pageProxy?: pdfjsLib.PDFPageProxy,
    preloadedTc?: Awaited<ReturnType<pdfjsLib.PDFPageProxy["getTextContent"]>>
  ): Promise<PageTextIndexEntry> {
    const cached = this.pageTextCache.get(pageNum);
    if (cached) return cached;
    if (!this.pdfDoc) {
      return {
        pageNumber: pageNum,
        fullText: "",
        items: [],
        itemOffsets: [],
        pageWidth: 612,
        pageHeight: 792,
      };
    }

    const page = pageProxy ?? (await this.pdfDoc.getPage(pageNum));
    const vp = page.getViewport({ scale: 1 });
    const tc = preloadedTc ?? (await page.getTextContent());
    const rawItems = (tc.items as Array<Record<string, unknown>>).filter(
      (it) => typeof it.str === "string"
    ) as unknown as PdfRawTextItem[];

    let fullText = "";
    let prevRaw: PdfRawTextItem | null = null;
    const itemOffsets: Array<{ start: number; end: number; itemIndex: number }> = [];

    for (let i = 0; i < rawItems.length; i++) {
      const it = rawItems[i];
      if (!it || typeof it.str !== "string" || it.str.length === 0) continue;
      if (prevRaw) {
        const mPrev = prevRaw.transform ?? [12, 0, 0, 12, 0, 0];
        const mCur = it.transform ?? [12, 0, 0, 12, 0, 0];
        const fs = Math.max(6, Math.hypot(mPrev[0], mPrev[1]) || prevRaw.height || 12);
        const prevRight = mPrev[4] + (prevRaw.width || 0);
        const sameLine = Math.abs(mCur[5] - mPrev[5]) <= fs * 0.5;
        const gap = mCur[4] - prevRight;
        if (
          !fullText.endsWith(" ") &&
          !it.str.startsWith(" ") &&
          (prevRaw.hasEOL || !sameLine || gap > fs * 0.16)
        ) {
          fullText += " ";
        }
      }
      const start = fullText.length;
      fullText += it.str;
      itemOffsets.push({ start, end: fullText.length, itemIndex: i });
      prevRaw = it;
    }

    const entry: PageTextIndexEntry = {
      pageNumber: pageNum,
      fullText,
      items: rawItems,
      itemOffsets,
      pageWidth: vp.width,
      pageHeight: vp.height,
    };
    this.pageTextCache.set(pageNum, entry);
    return entry;
  }

  private computeNormalizedRectsForItemRange(
    textIdx: PageTextIndexEntry,
    itemStart: number,
    itemEnd: number
  ): NormalizedRect[] {
    const rects: NormalizedRect[] = [];
    for (let i = Math.max(0, itemStart); i <= Math.min(textIdx.items.length - 1, itemEnd); i++) {
      const it = textIdx.items[i];
      if (!it || !it.str?.trim()) continue;
      const m = it.transform ?? [12, 0, 0, 12, 0, 0];
      const fontSize = Math.max(4, Math.hypot(m[0], m[1]) || it.height || 12);
      const l = clamp01(m[4] / textIdx.pageWidth);
      const r = clamp01((m[4] + it.width) / textIdx.pageWidth);
      const b = clamp01(1 - (m[5] - fontSize * 0.2) / textIdx.pageHeight);
      const t = clamp01(1 - (m[5] + fontSize * 0.85) / textIdx.pageHeight);
      rects.push([l, t, Math.max(l, r), Math.max(t, b)]);
    }
    return mergeLineRects(rects);
  }

  private computeNormalizedRectsForCharRange(
    textIdx: PageTextIndexEntry,
    charStart: number,
    charEnd: number
  ): NormalizedRect[] {
    const overlapping = textIdx.itemOffsets.filter(
      (o) => o.end > charStart && o.start < charEnd
    );
    if (overlapping.length === 0) return [];
    const first = overlapping[0].itemIndex;
    const last = overlapping[overlapping.length - 1].itemIndex;
    return this.computeNormalizedRectsForItemRange(textIdx, first, last);
  }

  private captureVisibleContextSelector(): {
    exact: string;
    prefix: string;
    suffix: string;
  } | null {
    const textIdx = this.pageTextCache.get(this.currentPage);
    if (!textIdx || !textIdx.fullText) return null;
    const startChar = Math.floor(textIdx.fullText.length * this.currentScrollRatio);
    const slice = textIdx.fullText.slice(startChar, startChar + 64).trim();
    if (!slice) return null;
    return buildTextQuoteSelector(textIdx.fullText, startChar, startChar + slice.length);
  }

  private scrollToTextSelectorInLiquid(
    pageNum: number,
    selector: { exact: string; prefix: string; suffix: string }
  ): void {
    const pageEl = this.pagesHost.querySelector<HTMLElement>(
      `.br-liquid-page[data-page-number="${pageNum}"]`
    );
    if (!pageEl) return;
    const blocks = Array.from(pageEl.querySelectorAll<HTMLElement>(".br-liquid-block"));
    const needle = selector.exact.slice(0, 28).toLowerCase();
    for (const block of blocks) {
      if ((block.textContent ?? "").toLowerCase().includes(needle)) {
        block.scrollIntoView({ block: "center" });
        return;
      }
    }
  }

  private flashTempRects(
    rendered: RenderedFixedPage,
    rects: NormalizedRect[]
  ): void {
    for (const [l, t, r, b] of rects) {
      const flash = rendered.annotationLayerEl.createDiv({ cls: "br-search-flash" });
      flash.style.left = `${l * 100}%`;
      flash.style.top = `${t * 100}%`;
      flash.style.width = `${Math.max(0.005, r - l) * 100}%`;
      flash.style.height = `${Math.max(0.008, b - t) * 100}%`;
      window.setTimeout(() => flash.remove(), 2200);
    }
  }

  private clearRenderedFixedPages(): void {
    for (const rendered of this.renderedPages.values()) {
      rendered.renderTask?.cancel();
      rendered.canvasEl.width = 0;
      rendered.canvasEl.height = 0;
    }
    this.renderedPages.clear();
  }

  private emitLocationChange(): void {
    const loc = this.getCurrentLocation();
    for (const cb of this.locationListeners) {
      cb(loc);
    }
  }
}

export function buildSpreadGroups(
  totalPages: number,
  coverOffset: boolean
): number[][] {
  const groups: number[][] = [];
  if (totalPages <= 0) return groups;
  let p = 1;
  if (coverOffset) {
    groups.push([1]);
    p = 2;
  }
  while (p <= totalPages) {
    if (p + 1 <= totalPages) {
      groups.push([p, p + 1]);
    } else {
      groups.push([p]);
    }
    p += 2;
  }
  return groups;
}

function mergeLineRects(rects: NormalizedRect[]): NormalizedRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) =>
    Math.abs(a[1] - b[1]) > 0.006 ? a[1] - b[1] : a[0] - b[0]
  );
  const merged: NormalizedRect[] = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev[1] - r[1]) <= 0.008 &&
      Math.abs(prev[3] - r[3]) <= 0.008 &&
      r[0] <= prev[2] + 0.025
    ) {
      prev[0] = Math.min(prev[0], r[0]);
      prev[1] = Math.min(prev[1], r[1]);
      prev[2] = Math.max(prev[2], r[2]);
      prev[3] = Math.max(prev[3], r[3]);
    } else {
      merged.push([...r] as NormalizedRect);
    }
  }
  return merged;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function buildSnippet(text: string, index: number, len: number): string {
  const start = Math.max(0, index - 32);
  const end = Math.min(text.length, index + len + 48);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";
  return `${prefix}${text.slice(start, end).replace(/\s+/g, " ")}${suffix}`;
}
