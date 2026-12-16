import "foliate-js/view.js";
import type { View as FoliateViewElement } from "foliate-js/view.js";
import { Overlayer } from "foliate-js/overlayer.js";
import {
  buildEpubThemeCss,
  resolveActivePalette,
  resolveEffectiveFontSizePx,
} from "../ergonomics/palettes";
import { buildTextQuoteSelector, matchTextQuoteSelector } from "../persistence/anchorMatcher";
import {
  BookAnchor,
  BookLocation,
  BookMetadata,
  BookReaderSettings,
  FitMode,
  LayoutMode,
  SearchMatch,
  SelectionInfo,
  TocEntry,
  ViewMode,
} from "../types";
import { AdapterRenderSettings, BookDocumentAdapter } from "./BookDocumentAdapter";

export interface EpubAdapterOptions {
  containerEl: HTMLElement;
  loadBinary: () => Promise<ArrayBuffer>;
  fileName: string;
  getSettings: () => BookReaderSettings;
  onAnchorClick?: (anchorId: string, event?: Event) => void;
  onIframeKeyDown?: (event: KeyboardEvent) => void;
  onIframePointerDown?: (event: MouseEvent) => void;
  onIframeTap?: (clientX: number, clientY: number, containerRect: DOMRect) => void;
}

export class EpubAdapter implements BookDocumentAdapter {
  readonly format = "epub" as const;

  private opts: EpubAdapterOptions;
  private hostEl: HTMLElement;
  private viewEl: FoliateViewElement | null = null;
  private metadata: BookMetadata = { title: "", author: "" };

  private layoutMode: LayoutMode = "single-snap";
  private zoomLevel = 1.0;
  private anchors: BookAnchor[] = [];
  private activeAnchorByCfi = new Map<string, BookAnchor>();
  private currentCfi: string | null = null;
  private currentFraction = 0;
  private currentLabel = "";
  private activeDoc: Document | null = null;
  private activeSectionIndex = 0;

  private locationListeners = new Set<(loc: BookLocation) => void>();
  private selectionListeners = new Set<(sel: SelectionInfo | null) => void>();

  constructor(opts: EpubAdapterOptions) {
    this.opts = opts;
    this.hostEl = opts.containerEl.createDiv({ cls: "br-epub-host" });
  }

  async open(options?: {
    initialLocation?: Partial<BookLocation>;
    render?: Partial<AdapterRenderSettings>;
  }): Promise<void> {
    if (options?.render?.layoutMode) {
      this.layoutMode = options.render.layoutMode;
    } else {
      const s = this.opts.getSettings();
      this.layoutMode = s.defaultLayoutMode;
    }
    if (options?.render?.zoomLevel) {
      this.zoomLevel = options.render.zoomLevel;
    }

    const buf = await this.opts.loadBinary();
    const file = new File([buf], this.opts.fileName, {
      type: "application/epub+zip",
    });

    const view = document.createElement("foliate-view") as unknown as FoliateViewElement;
    view.className = "br-foliate-view";
    this.hostEl.appendChild(view);
    this.viewEl = view;

    this.bindViewEvents(view);
    await view.open(file);

    const meta = view.book?.metadata;
    this.metadata = {
      title:
        formatMetadataText(meta?.title) ||
        this.opts.fileName.replace(/\.epub$/i, ""),
      author: formatAuthor(meta?.author),
      totalPages: view.book?.sections?.length ?? undefined,
      epubIdentifier:
        typeof meta?.identifier === "string" ? meta.identifier : undefined,
    };

    this.applyRendererAttributes();
    await this.refreshTheme();

    const lastCfi = options?.initialLocation?.cfi;
    if (lastCfi) {
      await view.init({ lastLocation: lastCfi });
    } else if (
      options?.initialLocation?.fraction !== undefined &&
      options.initialLocation.fraction > 0
    ) {
      await view.goToFraction(options.initialLocation.fraction);
    } else {
      await view.init({ showTextStart: true });
    }
  }

  async close(): Promise<void> {
    this.locationListeners.clear();
    this.selectionListeners.clear();
    this.activeDoc = null;
    if (this.viewEl) {
      try {
        this.viewEl.close();
        this.viewEl.remove();
      } catch {
        // Ignore cleanup errors
      }
      this.viewEl = null;
    }
  }

  getMetadata(): BookMetadata {
    return this.metadata;
  }

  async getToc(): Promise<TocEntry[]> {
    const rawToc = this.viewEl?.book?.toc ?? [];
    let counter = 0;
    const convert = (
      items: Array<{ label: string; href: string; subitems?: unknown[] }>,
      level: number
    ): TocEntry[] =>
      items.map((item) => ({
        id: `epub-toc-${++counter}`,
        label: item.label || `Chapter ${counter}`,
        cfi: item.href,
        level,
        children: Array.isArray(item.subitems)
          ? convert(
              item.subitems as Array<{
                label: string;
                href: string;
                subitems?: unknown[];
              }>,
              level + 1
            )
          : undefined,
      }));
    return convert(rawToc, 1);
  }

  getCurrentLocation(): BookLocation {
    const pct = Math.round(this.currentFraction * 100);
    return {
      format: "epub",
      cfi: this.currentCfi,
      scrollRatio: this.currentFraction,
      fraction: this.currentFraction,
      label: this.currentLabel || `${pct}%`,
    };
  }

  async goToLocation(target: {
    page?: number;
    cfi?: string;
    scrollRatio?: number;
    fraction?: number;
    selector?: { exact: string; prefix: string; suffix: string };
    pulseAnchorId?: string;
  }): Promise<void> {
    if (!this.viewEl) return;
    if (target.cfi) {
      await this.viewEl.goTo(target.cfi);
    } else if (target.fraction !== undefined) {
      await this.viewEl.goToFraction(target.fraction);
    } else if (target.selector && this.activeDoc) {
      const m = matchTextQuoteSelector(
        this.activeDoc.body?.textContent ?? "",
        target.selector
      );
      if (m) {
        // Best-effort scroll via foliate search if needed
        const matches = await this.search(target.selector.exact.slice(0, 40));
        if (matches[0]?.cfi) {
          await this.viewEl.goTo(matches[0].cfi);
        }
      }
    }
    if (target.pulseAnchorId) {
      this.pulseAnchor(target.pulseAnchorId);
    }
  }

  async nextPage(): Promise<void> {
    if (!this.viewEl) return;
    await this.viewEl.next();
  }

  async prevPage(): Promise<void> {
    if (!this.viewEl) return;
    await this.viewEl.prev();
  }

  async nextSection(): Promise<void> {
    await this.viewEl?.renderer?.nextSection?.();
  }

  async prevSection(): Promise<void> {
    await this.viewEl?.renderer?.prevSection?.();
  }

  scrollByDelta(deltaY: number): void {
    if (!this.viewEl) return;
    if (this.layoutMode === "single-scroll") {
      const doc = this.activeDoc;
      if (doc?.defaultView) {
        doc.defaultView.scrollBy(0, deltaY);
      } else if (deltaY > 0) {
        void this.nextPage();
      } else {
        void this.prevPage();
      }
    } else {
      if (deltaY > 30) void this.nextPage();
      else if (deltaY < -30) void this.prevPage();
    }
  }

  canGoHistoryBack(): boolean {
    return Boolean(this.viewEl?.history?.canGoBack);
  }

  canGoHistoryForward(): boolean {
    return Boolean(this.viewEl?.history?.canGoForward);
  }

  historyBack(): void {
    this.viewEl?.history?.back();
  }

  historyForward(): void {
    this.viewEl?.history?.forward();
  }

  async setViewMode(_mode: ViewMode): Promise<void> {
    // EPUB is natively reflowable
  }

  async setLayoutMode(mode: LayoutMode): Promise<void> {
    this.layoutMode = mode;
    this.applyRendererAttributes();
  }

  async setFitMode(_fit: FitMode, zoom?: number): Promise<void> {
    if (zoom !== undefined) {
      this.zoomLevel = zoom;
      await this.refreshTheme();
    }
  }

  async setZoom(zoom: number): Promise<void> {
    this.zoomLevel = Math.max(0.6, Math.min(2.2, zoom));
    await this.refreshTheme();
  }

  getZoom(): number {
    return this.zoomLevel;
  }

  async refreshTheme(): Promise<void> {
    if (!this.viewEl?.renderer) return;
    const settings = this.opts.getSettings();
    const palette = resolveActivePalette(settings);
    const scaledSettings: BookReaderSettings = {
      ...settings,
      fontSizePx: resolveEffectiveFontSizePx(settings.fontSizePx, this.zoomLevel),
    };

    this.applyRendererAttributes();
    this.viewEl.style.setProperty(
      "--overlayer-highlight-opacity",
      palette.isDark ? "0.28" : "0.34"
    );
    this.viewEl.style.setProperty(
      "--overlayer-highlight-blend-mode",
      palette.isDark ? "screen" : "multiply"
    );

    const css = buildEpubThemeCss(palette, scaledSettings);
    this.viewEl.renderer.setStyles(css);
  }

  async search(query: string): Promise<SearchMatch[]> {
    if (!this.viewEl || !query.trim()) return [];
    const results: SearchMatch[] = [];
    let count = 0;

    for await (const item of this.viewEl.search({ query })) {
      if (item === "done") break;
      if ("subitems" in item && Array.isArray(item.subitems)) {
        for (const sub of item.subitems) {
          results.push({
            id: `epub-sr-${++count}`,
            cfi: sub.cfi,
            matchText: sub.excerpt.match,
            snippet: `${sub.excerpt.pre}${sub.excerpt.match}${sub.excerpt.post}`,
          });
          if (results.length >= 200) return results;
        }
      }
    }
    return results;
  }

  async goToSearchMatch(match: SearchMatch): Promise<void> {
    if (!this.viewEl || !match.cfi) return;
    await this.viewEl.goTo(match.cfi);
  }

  extractSelection(): SelectionInfo | null {
    if (!this.viewEl || !this.activeDoc?.defaultView) return null;
    const sel = this.activeDoc.defaultView.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;

    const text = sel.toString().trim();
    if (!text) return null;

    const range = sel.getRangeAt(0);
    const cfi = this.viewEl.getCFI(this.activeSectionIndex, range);

    const bodyText = this.activeDoc.body?.textContent ?? "";
    let selector = { exact: text, prefix: "", suffix: "" };
    const m = matchTextQuoteSelector(bodyText, selector);
    if (m) {
      selector = buildTextQuoteSelector(bodyText, m.start, m.end);
    }

    return {
      text,
      cfi,
      selector,
    };
  }

  renderAnnotationLayer(anchors: BookAnchor[]): void {
    const prevAnchors = this.anchors;
    this.anchors = anchors;
    this.activeAnchorByCfi.clear();
    for (const a of anchors) {
      if (a.cfi) this.activeAnchorByCfi.set(a.cfi, a);
    }
    if (!this.viewEl) return;

    for (const oldA of prevAnchors) {
      if (oldA.cfi && !this.activeAnchorByCfi.has(oldA.cfi)) {
        void this.viewEl.deleteAnnotation({ value: oldA.cfi });
      }
    }
    for (const anchor of anchors) {
      if (anchor.cfi) {
        void this.viewEl.addAnnotation({
          value: anchor.cfi,
          anchorId: anchor.id,
          category: anchor.category,
        });
      }
    }
  }

  pulseAnchor(anchorId: string): void {
    const target = this.anchors.find((a) => a.id === anchorId);
    if (target?.cfi && this.viewEl) {
      void this.viewEl.goTo(target.cfi);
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

  getActiveDocument(): Document | null {
    return this.activeDoc;
  }

  getActiveWindow(): Window | null {
    return this.activeDoc?.defaultView ?? null;
  }

  getHostContainer(): HTMLElement {
    return this.hostEl;
  }

  static async extractCoverThumbnail(
    buffer: ArrayBuffer,
    fileName: string
  ): Promise<string | null> {
    try {
      const { makeBook } = await import("foliate-js/view.js");
      const file = new File([buffer], fileName, {
        type: "application/epub+zip",
      });
      const book = (await makeBook(file)) as {
        getCover?: () => Promise<Blob | null>;
      };
      const blob = await book.getCover?.();
      if (!blob) return null;
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(typeof reader.result === "string" ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  private applyRendererAttributes(): void {
    const renderer = this.viewEl?.renderer;
    if (!renderer) return;
    const settings = this.opts.getSettings();

    const isNarrow = window.innerWidth < 720;
    const maxInlinePx = isNarrow
      ? Math.max(280, window.innerWidth - 20)
      : Math.round(
          settings.lineMeasureCh * settings.fontSizePx * this.zoomLevel * 0.58
        );

    if (this.layoutMode === "single-scroll") {
      renderer.setAttribute("flow", "scrolled");
      renderer.setAttribute("max-column-count", "1");
    } else if (this.layoutMode === "two-page-spread") {
      renderer.setAttribute("flow", "paginated");
      renderer.setAttribute("max-column-count", "2");
    } else {
      renderer.setAttribute("flow", "paginated");
      renderer.setAttribute("max-column-count", "1");
    }

    renderer.setAttribute("max-inline-size", `${Math.max(280, maxInlinePx)}px`);
    renderer.setAttribute("gap", isNarrow ? "3%" : "6%");
    renderer.setAttribute("margin", isNarrow ? "20px" : "36px");

    if (settings.discreteSnapPaging || this.layoutMode === "single-snap") {
      renderer.removeAttribute("animated");
    } else {
      renderer.setAttribute("animated", "");
    }
  }

  private bindViewEvents(view: FoliateViewElement): void {
    view.addEventListener("relocate", (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        fraction?: number;
        tocItem?: { label?: string };
        cfi?: string;
      };
      this.currentFraction = detail.fraction ?? 0;
      this.currentCfi = detail.cfi ?? null;
      this.currentLabel = detail.tocItem?.label ?? "";

      const loc = this.getCurrentLocation();
      for (const cb of this.locationListeners) cb(loc);
    });

    view.addEventListener("load", (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        doc: Document;
        index: number;
      };
      this.activeDoc = detail.doc;
      this.activeSectionIndex = detail.index;
      this.attachIframeListeners(detail.doc);
    });

    view.addEventListener("create-overlay", () => {
      for (const anchor of this.anchors) {
        if (anchor.cfi) {
          void view.addAnnotation({
            value: anchor.cfi,
            anchorId: anchor.id,
            category: anchor.category,
          });
        }
      }
    });

    view.addEventListener("draw-annotation", (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        draw: (fn: typeof Overlayer.highlight, opts?: Record<string, unknown>) => void;
        annotation: { value: string; category?: string };
      };
      const settings = this.opts.getSettings();
      const palette = resolveActivePalette(settings);
      const anchor = this.activeAnchorByCfi.get(detail.annotation.value);
      const catId = anchor?.category ?? detail.annotation.category;
      const cat =
        settings.highlightCategories.find((c) => c.id === catId) ??
        settings.highlightCategories[0];
      const color = palette.isDark ? cat.darkColor : cat.color;
      detail.draw(Overlayer.highlight, { color, padding: 2 });
    });

    view.addEventListener("show-annotation", (e: Event) => {
      const detail = (e as CustomEvent).detail as { value: string };
      const anchor = this.activeAnchorByCfi.get(detail.value);
      if (anchor) {
        this.opts.onAnchorClick?.(anchor.id);
      }
    });
  }

  private attachIframeListeners(doc: Document): void {
    doc.addEventListener("selectionchange", () => {
      const sel = this.extractSelection();
      for (const cb of this.selectionListeners) cb(sel);
    });

    doc.addEventListener("keydown", (e) => {
      this.opts.onIframeKeyDown?.(e);
    });

    doc.addEventListener("click", (e) => {
      if (e.altKey || e.shiftKey) {
        this.opts.onIframePointerDown?.(e);
        return;
      }
      // Do not trigger tap zone if user just dragged a text selection
      const sel = doc.defaultView?.getSelection();
      if (sel && !sel.isCollapsed) return;

      const iframeEl = doc.defaultView?.frameElement as HTMLElement | null;
      const hostRect = this.hostEl.getBoundingClientRect();
      let clientX = e.clientX;
      let clientY = e.clientY;
      if (iframeEl) {
        const iRect = iframeEl.getBoundingClientRect();
        clientX += iRect.left;
        clientY += iRect.top;
      }
      this.opts.onIframeTap?.(clientX, clientY, hostRect);
    });
  }
}

function formatMetadataText(
  val: string | Record<string, string> | undefined
): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  return val.en ?? Object.values(val)[0] ?? "";
}

function formatAuthor(
  author:
    | string
    | Array<string | { name?: string | Record<string, string> }>
    | { name?: string | Record<string, string> }
    | undefined
): string {
  if (!author) return "";
  if (typeof author === "string") return author;
  if (Array.isArray(author)) {
    return author
      .map((a) =>
        typeof a === "string" ? a : formatMetadataText(a?.name)
      )
      .filter(Boolean)
      .join(", ");
  }
  return formatMetadataText(author.name);
}
