import {
  FileView,
  Menu,
  Notice,
  Platform,
  TFile,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import type { EpubAdapter } from "../adapters/EpubAdapter";
import type { PdfAdapter } from "../adapters/PdfAdapter";
import {
  NARROW_VIEWPORT_BREAKPOINT_PX,
  PLUGIN_ID,
  READER_VIEW_TYPE,
} from "../constants";
import {
  EyeBreakCueController,
  SessionTimer,
  ZenModeController,
  applyViewportOverlayFilters,
  showOverlapContextLine,
} from "../ergonomics/eyeComfort";
import { BUILTIN_PALETTES, resolveActivePalette } from "../ergonomics/palettes";
import { formatCitation, resolveCategoryBySlotOrId } from "../export/citationFormatter";
import { KeyboardCaretController } from "../interaction/keyboardCaret";
import { chooseMobileSelectionDock } from "../interaction/mobileLayout";
import type BookReaderPlugin from "../main";
import {
  AnchorEditorModal,
  BookQuickJumpModal,
  BookmarkPromptModal,
  CropAdjustModal,
  GoToPageModal,
  ImageLightboxModal,
  KeyboardCheatsheetModal,
  StudyExportModal,
  buildQuickJumpItems,
} from "../modals/ReaderModals";
import { computePartialHash8kb, generateAnchorId } from "../persistence/fingerprint";
import { createDefaultSidecarDocument } from "../persistence/sidecarParser";
import {
  BookAnchor,
  BookBookmark,
  BookFormat,
  BookLocation,
  BookMetadata,
  ColumnOverride,
  CropBoxPair,
  FitMode,
  FontFamilyChoice,
  LayoutMode,
  PaletteId,
  ReadingStateEntry,
  SearchMatch,
  SelectionInfo,
  SidecarDocument,
  TocEntry,
  ViewMode,
} from "../types";
import { ScratchpadPanel } from "./ScratchpadPanel";

export interface ReaderDeepLinkTarget {
  page?: number;
  cfi?: string;
  anchorId?: string;
}

export class BookReaderView extends FileView {
  private plugin: BookReaderPlugin;
  private adapter: PdfAdapter | EpubAdapter | null = null;
  private format: BookFormat = "pdf";
  private contentHash = "";
  private bookMetadata: BookMetadata = { title: "", author: "" };
  private tocEntries: TocEntry[] = [];
  private sidecarFile: TFile | null = null;
  private sidecarDoc: SidecarDocument | null = null;
  private currentLocation: BookLocation = {
    format: "pdf",
    page: 1,
    scrollRatio: 0,
    fraction: 0,
  };
  private pendingDeepLink: ReaderDeepLinkTarget | null = null;

  // UI elements
  private readerRootEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private searchBarEl!: HTMLElement;
  private mainStageEl!: HTMLElement;
  private viewportWrapEl!: HTMLElement;
  private viewportEl!: HTMLElement;
  private marginRailEl!: HTMLElement;
  private dimmerOverlayEl!: HTMLElement;
  private readingRulerEl!: HTMLElement;
  private selectionPillEl!: HTMLElement;
  private mobileFabEl!: HTMLElement;
  private mobileMiniFooterEl!: HTMLElement;
  private mobileMiniStatusEl!: HTMLElement;
  private typoPopoverEl!: HTMLElement;
  private typoFontValueEl!: HTMLElement;
  private typoFontSliderEl!: HTMLInputElement;
  private typoLineHeightValueEl!: HTMLElement;
  private typoSaveTimer: number | null = null;
  private statusTextEl!: HTMLElement;
  private eyeBreakBannerEl!: HTMLElement;

  // Sub-controllers
  private scratchpad!: ScratchpadPanel;
  private caretController!: KeyboardCaretController;
  private sessionTimer!: SessionTimer;
  private eyeBreakController!: EyeBreakCueController;
  private zenController!: ZenModeController;

  // Ephemeral interaction state
  private pendingChord = "";
  private chordTimer: number | null = null;
  private activeSelection: SelectionInfo | null = null;
  private selectionHideTimer: number | null = null;
  private pillInteractionLockUntil = 0;
  private suppressNextTapUntil = 0;
  private searchMatches: SearchMatch[] = [];
  private searchIndex = -1;
  private readingRulerY = 220;
  private activeSpotlightIdx = 0;
  private mobileHudVisible = true;
  private touchStartX = 0;
  private touchStartY = 0;
  private touchStartTime = 0;
  private currentStateEntry: ReadingStateEntry | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: BookReaderPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return READER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : "Benzaiten";
  }

  getIcon(): string {
    return "book-open";
  }

  canAcceptExtension(extension: string): boolean {
    const ext = extension.toLowerCase();
    return ext === "pdf" || ext === "epub";
  }

  async setState(state: unknown, result: { history: boolean }): Promise<void> {
    const prevFilePath = this.file?.path;
    const st = state as {
      file?: string;
      page?: number;
      cfi?: string;
      anchorId?: string;
    };
    const isSameOpenBook =
      Boolean(this.adapter) && Boolean(st?.file) && st.file === prevFilePath;

    if (st && (st.anchorId || !isSameOpenBook) && (st.page !== undefined || st.cfi || st.anchorId)) {
      this.pendingDeepLink = {
        page: st.page,
        cfi: st.cfi,
        anchorId: st.anchorId,
      };
    }
    await super.setState(state, result);
    if (this.adapter && this.pendingDeepLink) {
      const target = this.pendingDeepLink;
      this.pendingDeepLink = null;
      await this.jumpToDeepLink(target);
    }
  }

  getState(): Record<string, unknown> {
    return {
      ...super.getState(),
      page: this.currentLocation.page,
      cfi: this.currentLocation.cfi,
    };
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("br-view-content");

    this.readerRootEl = this.contentEl.createDiv({ cls: "br-reader-root" });
    this.readerRootEl.tabIndex = 0;

    this.buildToolbar();
    this.buildSearchBar();

    this.mainStageEl = this.readerRootEl.createDiv({ cls: "br-main-stage" });
    this.viewportWrapEl = this.mainStageEl.createDiv({ cls: "br-viewport-wrap" });
    this.viewportEl = this.viewportWrapEl.createDiv({ cls: "br-viewport" });
    this.marginRailEl = this.viewportWrapEl.createDiv({ cls: "br-margin-rail" });

    this.readingRulerEl = this.viewportWrapEl.createDiv({ cls: "br-reading-ruler" });
    this.dimmerOverlayEl = this.viewportWrapEl.createDiv({
      cls: "br-viewport-overlay",
    });
    this.eyeBreakBannerEl = this.viewportWrapEl.createDiv({
      cls: "br-eye-break-banner is-hidden",
      text: "20-20-20 Eye Break: Blink and look 20 ft away for 20 seconds.",
    });

    this.selectionPillEl = this.viewportWrapEl.createDiv({
      cls: "br-selection-pill is-hidden",
    });
    this.buildSelectionPill();

    this.mobileFabEl = this.viewportWrapEl.createEl("button", {
      cls: "br-mobile-fab",
      attr: { "aria-label": "Open page notes", title: "Open page notes" },
    });
    setIcon(this.mobileFabEl, "notebook-pen");
    this.mobileFabEl.addEventListener("click", () => this.scratchpad.toggleOpen());

    this.mobileMiniFooterEl = this.readerRootEl.createDiv({
      cls: "br-mobile-mini-footer",
      attr: {
        role: "button",
        "aria-label": "Show reading controls",
        title: "Tap to show controls",
      },
    });
    this.mobileMiniStatusEl = this.mobileMiniFooterEl.createSpan({
      cls: "br-mobile-mini-status",
      text: "Loading...",
    });
    const miniActions = this.mobileMiniFooterEl.createDiv({
      cls: "br-mobile-mini-actions",
    });
    const miniNotesBtn = miniActions.createEl("button", {
      cls: "br-mobile-mini-btn",
      text: "Notes",
      attr: { "aria-label": "Open page notes" },
    });
    miniNotesBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.scratchpad.toggleOpen();
    });
    const miniTypoBtn = miniActions.createEl("button", {
      cls: "br-mobile-mini-btn",
      text: "Aa",
      attr: { "aria-label": "Adjust text size and typography" },
    });
    miniTypoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleTypographyPopover();
    });
    miniActions.createSpan({
      cls: "br-mobile-mini-hint",
      text: "· Controls",
    });
    this.mobileMiniFooterEl.addEventListener("click", () => {
      this.setMobileHudVisible(true);
    });

    this.typoPopoverEl = this.readerRootEl.createDiv({
      cls: "br-typo-popover is-hidden",
    });
    this.buildTypographyPopover();

    this.scratchpad = new ScratchpadPanel(
      this.app,
      this.mainStageEl,
      () => this.plugin.settings,
      {
        onSavePageNotes: async (sectionKey, text, page) => {
          await this.handleSavePageNotes(sectionKey, text, page);
        },
        onJumpToLocation: (target) => {
          void this.jumpToDeepLink(target);
        },
        onEditAnchor: (anchor) => {
          this.openAnchorEditor(anchor);
        },
        onDeleteAnchor: (anchorId) => {
          void this.deleteAnchor(anchorId);
        },
        onCopyCitation: (anchor) => {
          void this.copyCitationForAnchor(anchor);
        },
        onDeleteBookmark: (bm) => {
          void this.removeBookmark(bm);
        },
        onOpenSidecarFile: () => {
          void this.openOrInitSidecarInPane();
        },
        onExportStudyNotes: () => {
          this.openStudyExportModal();
        },
        onReturnFocusToReader: () => {
          this.focusReaderViewport();
        },
      }
    );
    this.addChild(this.scratchpad);

    this.caretController = new KeyboardCaretController({
      getTextRoot: () => {
        if (this.format === "pdf" && this.adapter) {
          return (this.adapter as PdfAdapter).getActiveTextRoot();
        }
        if (this.format === "epub" && this.adapter) {
          return (this.adapter as EpubAdapter).getActiveDocument()?.body ?? null;
        }
        return null;
      },
      getDocument: () => {
        if (this.format === "epub" && this.adapter) {
          return (this.adapter as EpubAdapter).getActiveDocument() ?? document;
        }
        return document;
      },
      getWindow: () => {
        if (this.format === "epub" && this.adapter) {
          return (this.adapter as EpubAdapter).getActiveWindow() ?? window;
        }
        return window;
      },
      getViewportContainer: () => {
        if (this.format === "pdf" && this.adapter) {
          return (this.adapter as PdfAdapter).getScrollContainer();
        }
        return this.viewportEl;
      },
    });

    this.sessionTimer = new SessionTimer((deltaMins) => {
      if (!this.plugin.settings.trackSessionTime) return;
      if (this.currentStateEntry) {
        this.currentStateEntry.totalReadingMinutes += deltaMins;
        this.persistCurrentState(false);
      }
    });

    this.eyeBreakController = new EyeBreakCueController(
      () => {
        this.viewportWrapEl.addClass("br-eye-break-pulse");
        this.eyeBreakBannerEl.removeClass("is-hidden");
      },
      () => {
        this.viewportWrapEl.removeClass("br-eye-break-pulse");
        this.eyeBreakBannerEl.addClass("is-hidden");
      }
    );
    this.eyeBreakController.setEnabled(this.plugin.settings.eyeBreakReminderEnabled);

    this.zenController = new ZenModeController((hidden) => {
      this.readerRootEl.classList.toggle("br-chrome-faded", hidden);
    });

    this.bindInteractionHandlers();
    this.applyErgonomicVisuals();
    this.setMobileHudVisible(
      !(Platform.isMobile && this.plugin.settings.mobileImmersiveMode)
    );
  }

  async onLoadFile(file: TFile): Promise<void> {
    await this.teardownActiveBook();
    this.file = file;
    this.format = file.extension.toLowerCase() === "epub" ? "epub" : "pdf";
    this.viewportEl.empty();

    const buffer = await this.app.vault.readBinary(file);
    this.contentHash = await computePartialHash8kb(buffer);

    await this.plugin.stateStore.load();
    let storedState =
      this.plugin.stateStore.getEntry(file.path) ??
      this.plugin.stateStore.findByFingerprintOrHash({ contentHash: this.contentHash });

    const sidecarResult = await this.plugin.sidecarManager.loadSidecar(file, {
      contentHash: this.contentHash,
      pdfFingerprint: storedState?.pdfFingerprint,
      epubIdentifier: storedState?.epubIdentifier,
    });
    this.sidecarFile = sidecarResult?.file ?? null;
    this.sidecarDoc = sidecarResult?.doc ?? null;

    // Reconcile last-opened timestamps between global index and sidecar frontmatter
    const settings = this.plugin.settings;
    let initialViewMode: ViewMode =
      this.format === "pdf" ? settings.defaultDesktopPdfViewMode : "liquid";
    if (
      this.format === "pdf" &&
      settings.autoLiquidOnNarrowViewport &&
      window.innerWidth < NARROW_VIEWPORT_BREAKPOINT_PX
    ) {
      initialViewMode = "liquid";
    }

    let initialPage = 1;
    let initialCfi: string | undefined;
    let initialScroll = 0;
    let initialZoom = 1.0;
    let initialCrop: CropBoxPair | null = null;
    let initialLayout: LayoutMode = settings.defaultLayoutMode;
    let initialFit: FitMode = settings.defaultFitMode;
    let initialAutoCrop = settings.autoCropByDefault;
    let initialColOverride: ColumnOverride = "auto";

    if (storedState) {
      initialPage = storedState.lastPage ?? 1;
      initialCfi = storedState.lastCfi ?? undefined;
      initialScroll = storedState.lastScrollRatio ?? 0;
      initialZoom = storedState.zoomLevel ?? 1.0;
      initialCrop = storedState.cropBox ?? null;
      initialViewMode = storedState.viewMode ?? initialViewMode;
      initialLayout = storedState.layoutMode ?? initialLayout;
      initialFit = storedState.fitMode ?? initialFit;
      initialAutoCrop = storedState.autoCrop ?? initialAutoCrop;
      initialColOverride = storedState.columnOverride ?? "auto";
    }

    if (this.sidecarDoc) {
      const fm = this.sidecarDoc.frontmatter;
      const scTime = Date.parse(fm.last_opened) || 0;
      const idxTime = storedState ? Date.parse(storedState.lastOpened) || 0 : 0;
      if (scTime >= idxTime) {
        initialPage = fm.last_page ?? initialPage;
        initialCfi = fm.last_cfi ?? initialCfi;
        initialScroll = fm.last_scroll_ratio ?? initialScroll;
        initialZoom = fm.zoom_level ?? initialZoom;
        initialCrop = fm.crop_box ?? initialCrop;
        initialViewMode = fm.view_mode ?? initialViewMode;
      }
    }

    if (this.format === "pdf") {
      const { PdfAdapter } = await import("../adapters/PdfAdapter");
      this.adapter = new PdfAdapter({
        containerEl: this.viewportEl,
        loadBinary: async () => buffer,
        getResourceUrl: () => this.app.vault.getResourcePath(file),
        fileName: file.name,
        getSettings: () => this.plugin.settings,
        onSnipRequest: async (snip) => {
          await this.handleSnipCaptured(snip);
        },
        onAnchorClick: (anchorId) => {
          this.handleAnchorClicked(anchorId);
        },
        onImageLightbox: (url, caption) => {
          new ImageLightboxModal(this.app, url, caption).open();
        },
        onAutoFallbackFixed: (reason) => {
          new Notice(reason);
          this.updateToolbarState();
        },
      });
    } else {
      const { EpubAdapter } = await import("../adapters/EpubAdapter");
      this.adapter = new EpubAdapter({
        containerEl: this.viewportEl,
        loadBinary: async () => buffer,
        fileName: file.name,
        getSettings: () => this.plugin.settings,
        onAnchorClick: (anchorId) => {
          this.handleAnchorClicked(anchorId);
        },
        onIframeKeyDown: (e) => {
          this.handleKeyDown(e);
        },
        onIframePointerDown: (e) => {
          this.caretController.handlePointerSnapClick(e);
        },
      onIframeTap: (clientX, clientY, rect) => {
        if (Date.now() < this.suppressNextTapUntil) return;
        this.handleTapZone(clientX, clientY, rect);
      },
      });
    }

    try {
      await this.adapter.open({
        initialLocation: {
          page: initialPage,
          cfi: initialCfi,
          scrollRatio: initialScroll,
        },
        render: {
          viewMode: initialViewMode,
          layoutMode: initialLayout,
          fitMode: initialFit,
          zoomLevel: initialZoom,
          autoCrop: initialAutoCrop,
          cropBox: initialCrop,
          columnOverride: initialColOverride,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.viewportEl.empty();
      const errBox = this.viewportEl.createDiv({ cls: "br-load-error" });
      errBox.createEl("h3", { text: "Failed to open book" });
      errBox.createEl("p", { text: msg });
      if (this.format === "pdf") {
        const nativeBtn = errBox.createEl("button", {
          cls: "mod-cta",
          text: "Open in Obsidian Native PDF Viewer",
        });
        nativeBtn.addEventListener("click", async () => {
          this.plugin.markNativePdfBypass(file.path);
          await this.leaf.setViewState({
            type: "pdf",
            state: { file: file.path },
          });
        });
      }
      return;
    }

    this.bookMetadata = this.adapter.getMetadata();
    this.tocEntries = await this.adapter.getToc();
    this.currentLocation = this.adapter.getCurrentLocation();

    this.currentStateEntry = {
      filePath: file.path,
      format: this.format,
      title: this.bookMetadata.title || file.basename,
      author: this.bookMetadata.author || "",
      readingStatus:
        this.sidecarDoc?.frontmatter.reading_status ??
        storedState?.readingStatus ??
        "reading",
      lastPage: this.currentLocation.page ?? null,
      totalPages: this.bookMetadata.totalPages ?? null,
      lastCfi: this.currentLocation.cfi ?? null,
      lastScrollRatio: this.currentLocation.scrollRatio,
      progressPercent: Number((this.currentLocation.fraction * 100).toFixed(1)),
      viewMode:
        this.format === "pdf"
          ? (this.adapter as PdfAdapter).getViewMode()
          : "liquid",
      layoutMode: initialLayout,
      fitMode: initialFit,
      zoomLevel: initialZoom,
      cropBox:
        this.format === "pdf"
          ? (this.adapter as PdfAdapter).getCropBox()
          : initialCrop,
      autoCrop: initialAutoCrop,
      columnOverride: initialColOverride,
      contentHash: this.contentHash,
      pdfFingerprint: this.bookMetadata.pdfFingerprint ?? null,
      epubIdentifier: this.bookMetadata.epubIdentifier ?? null,
      totalReadingMinutes:
        this.sidecarDoc?.frontmatter.total_reading_minutes ??
        storedState?.totalReadingMinutes ??
        0,
      lastOpened: new Date().toISOString(),
      sidecarPath: this.sidecarFile?.path ?? null,
      annotationCount: Object.keys(this.sidecarDoc?.meta.anchors ?? {}).length,
    };
    this.plugin.stateStore.upsertEntry(this.currentStateEntry);

    this.adapter.onLocationChange((loc) => {
      this.handleLocationChanged(loc);
    });
    this.adapter.onSelectionChange((sel) => {
      this.handleSelectionChanged(sel);
    });

    this.syncScratchpadAndAnnotations();

    if (this.pendingDeepLink) {
      const target = this.pendingDeepLink;
      this.pendingDeepLink = null;
      await this.jumpToDeepLink(target);
    }

    if (this.plugin.settings.trackSessionTime) {
      this.sessionTimer.start();
    }

    this.updateToolbarState();
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    await this.teardownActiveBook();
  }

  async onClose(): Promise<void> {
    await this.teardownActiveBook();
    this.zenController.destroy();
    this.eyeBreakController.destroy();
    this.sessionTimer.stop();
  }

  private async teardownActiveBook(): Promise<void> {
    if (this.selectionHideTimer !== null) {
      window.clearTimeout(this.selectionHideTimer);
      this.selectionHideTimer = null;
    }
    if (this.typoSaveTimer !== null) {
      window.clearTimeout(this.typoSaveTimer);
      this.typoSaveTimer = null;
      await this.plugin.saveSettings();
    }
    this.typoPopoverEl?.addClass("is-hidden");
    this.activeSelection = null;
    this.hideSelectionPill();
    await this.scratchpad?.flushPendingNoteSave();
    this.sessionTimer?.stop();
    if (this.currentStateEntry && this.plugin.settings.trackSessionTime) {
      this.currentStateEntry.totalReadingMinutes +=
        this.sessionTimer?.flushMinutes() ?? 0;
    }
    this.persistCurrentState(true);
    await this.plugin.stateStore.flush();
    if (this.adapter) {
      await this.adapter.close();
      this.adapter = null;
    }
    this.caretController?.exit();
  }

  // ---- Toolbar & UI Builders ----

  private buildToolbar(): void {
    this.toolbarEl = this.readerRootEl.createDiv({ cls: "br-toolbar" });

    const leftGroup = this.toolbarEl.createDiv({ cls: "br-toolbar-group" });
    this.addToolbarBtn(leftGroup, "library", "Open Book Library", () => {
      void this.plugin.activateLibraryView();
    });
    this.addToolbarBtn(
      leftGroup,
      "arrow-left",
      "Previous Page (h / PageUp)",
      () => void this.adapter?.prevPage(),
      "br-btn-prev-page"
    );
    this.addToolbarBtn(
      leftGroup,
      "arrow-right",
      "Next Page (l / PageDown)",
      () => void this.adapter?.nextPage(),
      "br-btn-next-page"
    );

    const centerGroup = this.toolbarEl.createDiv({ cls: "br-toolbar-status" });
    this.statusTextEl = centerGroup.createSpan({
      cls: "br-status-label",
      text: "Loading...",
    });
    this.statusTextEl.addEventListener("click", () => this.openGoToPageOrQuickJump());

    const rightGroup = this.toolbarEl.createDiv({ cls: "br-toolbar-group" });
    this.addToolbarBtn(
      rightGroup,
      "columns-2",
      "Toggle Fixed / Liquid Mode (L)",
      () => void this.toggleLiquidMode(),
      "br-btn-liquid"
    );
    const typoBtn = rightGroup.createEl("button", {
      cls: "br-icon-btn br-btn-typo",
      text: "Aa",
      attr: {
        "aria-label": "Text Size & Typography",
        title: "Text Size & Typography (+ / -)",
      },
    });
    typoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleTypographyPopover();
    });
    this.addToolbarBtn(
      rightGroup,
      "layout-panel-top",
      "Layout Mode (Scroll / Snap / Spread)",
      (e) => this.showLayoutMenu(e)
    );
    this.addToolbarBtn(
      rightGroup,
      "sun-moon",
      "Eye Comfort & Palette",
      (e) => this.showComfortMenu(e)
    );
    this.addToolbarBtn(rightGroup, "search", "Search in Book (/)", () =>
      this.toggleSearchBar(true)
    );
    this.addToolbarBtn(
      rightGroup,
      "crop",
      "Area Snip (r)",
      () => this.toggleSnipMode(),
      "br-btn-snip"
    );
    this.addToolbarBtn(rightGroup, "bookmark", "Add Bookmark (m)", () =>
      this.openAddBookmarkPrompt()
    );
    this.addToolbarBtn(
      rightGroup,
      "notebook-pen",
      "Toggle Notes & Inspector (Ctrl+Shift+N)",
      () => this.scratchpad.toggleOpen(),
      "br-btn-notes"
    );
    this.addToolbarBtn(rightGroup, "more-vertical", "More Actions", (e) =>
      this.showMoreMenu(e)
    );
    this.addToolbarBtn(
      rightGroup,
      "chevron-up",
      "Hide Controls",
      () => this.setMobileHudVisible(false),
      "br-btn-hide-hud"
    );
  }

  private addToolbarBtn(
    parent: HTMLElement,
    icon: string,
    title: string,
    onClick: (e: MouseEvent) => void,
    extraClass?: string
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: `br-icon-btn ${extraClass ?? ""}`,
      attr: { "aria-label": title, title },
    });
    setIcon(btn, icon);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private buildSearchBar(): void {
    this.searchBarEl = this.readerRootEl.createDiv({
      cls: "br-search-bar is-hidden",
    });

    const input = this.searchBarEl.createEl("input", {
      type: "search",
      cls: "br-search-input",
      attr: { placeholder: "Search inside book..." },
    });
    const countSpan = this.searchBarEl.createSpan({
      cls: "br-search-count",
      text: "0 / 0",
    });

    let caseSensitive = false;
    let useRegex = false;

    const caseBtn = this.searchBarEl.createEl("button", {
      cls: "br-chip-btn",
      text: "Aa",
      attr: { title: "Case sensitive" },
    });
    const regexBtn = this.searchBarEl.createEl("button", {
      cls: "br-chip-btn",
      text: ".*",
      attr: { title: "Regular expression" },
    });
    const prevBtn = this.searchBarEl.createEl("button", {
      cls: "br-chip-btn",
      text: "Prev",
    });
    const nextBtn = this.searchBarEl.createEl("button", {
      cls: "br-chip-btn",
      text: "Next",
    });
    const closeBtn = this.searchBarEl.createEl("button", {
      cls: "br-icon-btn",
      attr: { "aria-label": "Close search" },
    });
    setIcon(closeBtn, "x");

    const runSearch = async () => {
      if (!this.adapter) return;
      const q = input.value.trim();
      if (!q) {
        this.searchMatches = [];
        this.searchIndex = -1;
        countSpan.setText("0 / 0");
        return;
      }
      this.searchMatches = await this.adapter.search(q, {
        caseSensitive,
        regex: useRegex,
      });
      this.searchIndex = this.searchMatches.length > 0 ? 0 : -1;
      this.updateSearchCount(countSpan);
      if (this.searchIndex >= 0) {
        await this.adapter.goToSearchMatch(this.searchMatches[0]);
      }
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) void this.stepSearchMatch(-1, countSpan);
        else if (this.searchMatches.length > 0) void this.stepSearchMatch(1, countSpan);
        else void runSearch();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.toggleSearchBar(false);
      }
    });

    let searchDebounce: number | null = null;
    input.addEventListener("input", () => {
      if (searchDebounce !== null) window.clearTimeout(searchDebounce);
      searchDebounce = window.setTimeout(() => void runSearch(), 280);
    });

    caseBtn.addEventListener("click", () => {
      caseSensitive = !caseSensitive;
      caseBtn.classList.toggle("is-active", caseSensitive);
      void runSearch();
    });
    regexBtn.addEventListener("click", () => {
      useRegex = !useRegex;
      regexBtn.classList.toggle("is-active", useRegex);
      void runSearch();
    });
    prevBtn.addEventListener("click", () => void this.stepSearchMatch(-1, countSpan));
    nextBtn.addEventListener("click", () => void this.stepSearchMatch(1, countSpan));
    closeBtn.addEventListener("click", () => this.toggleSearchBar(false));
  }

  private async stepSearchMatch(dir: -1 | 1, countSpan?: HTMLElement): Promise<void> {
    if (!this.adapter || this.searchMatches.length === 0) return;
    this.searchIndex =
      (this.searchIndex + dir + this.searchMatches.length) %
      this.searchMatches.length;
    if (countSpan) {
      this.updateSearchCount(countSpan);
    } else {
      const el = this.searchBarEl.querySelector<HTMLElement>(".br-search-count");
      if (el) this.updateSearchCount(el);
    }
    await this.adapter.goToSearchMatch(this.searchMatches[this.searchIndex]);
  }

  private updateSearchCount(el: HTMLElement): void {
    const cur = this.searchMatches.length > 0 ? this.searchIndex + 1 : 0;
    el.setText(`${cur} / ${this.searchMatches.length}`);
  }

  toggleSearchBar(open: boolean): void {
    this.searchBarEl.classList.toggle("is-hidden", !open);
    if (open) {
      const input = this.searchBarEl.querySelector<HTMLInputElement>(".br-search-input");
      input?.focus();
      input?.select();
    } else {
      this.focusReaderViewport();
    }
  }

  private buildSelectionPill(): void {
    this.selectionPillEl.empty();
    const lockPillTap = (e: Event) => {
      // Preserve text selection across focus shift while keeping mobile click events intact
      e.preventDefault();
      e.stopPropagation();
      this.pillInteractionLockUntil = Date.now() + 550;
    };
    this.selectionPillEl.addEventListener("pointerdown", lockPillTap);
    this.selectionPillEl.addEventListener("mousedown", lockPillTap);

    const settings = this.plugin.settings;
    for (const cat of settings.highlightCategories) {
      const dot = this.selectionPillEl.createEl("button", {
        cls: "br-pill-swatch",
        attr: { title: `${cat.slot}. ${cat.label}`, "aria-label": cat.label },
      });
      dot.style.backgroundColor = cat.color;
      dot.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.createHighlightFromSelection(cat.id, false);
      });
    }

    const commentBtn = this.selectionPillEl.createEl("button", {
      cls: "br-pill-btn",
      text: "Note",
      attr: { title: "Highlight and add note/comment", "aria-label": "Add note" },
    });
    commentBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.createHighlightFromSelection(
        settings.highlightCategories[0].id,
        true
      );
    });

    const citeBtn = this.selectionPillEl.createEl("button", {
      cls: "br-pill-btn",
      text: "Cite",
      attr: { title: "Copy formatted Markdown citation", "aria-label": "Copy citation" },
    });
    citeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.copyCitationFromActiveSelection();
    });

    const searchBtn = this.selectionPillEl.createEl("button", {
      cls: "br-pill-btn",
      text: "Find",
      attr: { title: "Search selected phrase", "aria-label": "Find in book" },
    });
    searchBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const sel = this.activeSelection ?? this.adapter?.extractSelection();
      if (!sel) return;
      const phrase = sel.text.slice(0, 80);
      this.activeSelection = null;
      this.hideSelectionPill();
      const input = this.searchBarEl.querySelector<HTMLInputElement>(".br-search-input");
      if (input) input.value = phrase;
      this.toggleSearchBar(true);
      input?.dispatchEvent(new Event("input"));
    });

    const closeBtn = this.selectionPillEl.createEl("button", {
      cls: "br-pill-btn br-pill-close",
      text: "×",
      attr: { title: "Dismiss", "aria-label": "Dismiss selection bar" },
    });
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.activeSelection = null;
      this.hideSelectionPill();
    });
  }

  private buildTypographyPopover(): void {
    this.typoPopoverEl.empty();
    this.typoPopoverEl.addEventListener("click", (e) => e.stopPropagation());

    const header = this.typoPopoverEl.createDiv({ cls: "br-typo-header" });
    header.createSpan({ cls: "br-typo-title", text: "Typography & Display" });
    const closeBtn = header.createEl("button", {
      cls: "br-icon-btn br-typo-close",
      attr: { "aria-label": "Close typography panel", title: "Close" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.toggleTypographyPopover(false));

    // 1. Font Size row (live slider + steppers)
    const sizeRow = this.typoPopoverEl.createDiv({ cls: "br-typo-row" });
    sizeRow.createSpan({ cls: "br-typo-label", text: "Text Size" });
    const sizeControls = sizeRow.createDiv({ cls: "br-typo-controls" });
    const decBtn = sizeControls.createEl("button", {
      cls: "br-chip-btn",
      text: "A-",
      attr: { "aria-label": "Decrease text size" },
    });
    this.typoFontSliderEl = sizeControls.createEl("input", {
      type: "range",
      cls: "br-typo-slider",
      attr: { min: "12", max: "34", step: "1", "aria-label": "Text size in pixels" },
    });
    const incBtn = sizeControls.createEl("button", {
      cls: "br-chip-btn",
      text: "A+",
      attr: { "aria-label": "Increase text size" },
    });
    this.typoFontValueEl = sizeControls.createSpan({
      cls: "br-typo-value",
      text: `${this.plugin.settings.fontSizePx}px`,
    });

    decBtn.addEventListener("click", () => {
      void this.applyFontSizePx(this.plugin.settings.fontSizePx - 1, true);
    });
    incBtn.addEventListener("click", () => {
      void this.applyFontSizePx(this.plugin.settings.fontSizePx + 1, true);
    });
    this.typoFontSliderEl.addEventListener("input", () => {
      void this.applyFontSizePx(Number(this.typoFontSliderEl.value), false);
    });
    this.typoFontSliderEl.addEventListener("change", () => {
      void this.plugin.saveSettings();
    });

    // 2. Line Spacing row
    const lhRow = this.typoPopoverEl.createDiv({ cls: "br-typo-row" });
    lhRow.createSpan({ cls: "br-typo-label", text: "Line Spacing" });
    const lhControls = lhRow.createDiv({ cls: "br-typo-controls" });
    const lhDec = lhControls.createEl("button", { cls: "br-chip-btn", text: "-" });
    this.typoLineHeightValueEl = lhControls.createSpan({
      cls: "br-typo-value",
      text: this.plugin.settings.lineHeight.toFixed(2),
    });
    const lhInc = lhControls.createEl("button", { cls: "br-chip-btn", text: "+" });
    const stepLineHeight = async (delta: number) => {
      const s = this.plugin.settings;
      s.lineHeight = Number(
        Math.max(1.3, Math.min(2.1, s.lineHeight + delta)).toFixed(2)
      );
      this.syncTypographyPopoverState();
      this.scheduleTypographySettingsSave();
      await this.adapter?.refreshTheme();
    };
    lhDec.addEventListener("click", () => void stepLineHeight(-0.05));
    lhInc.addEventListener("click", () => void stepLineHeight(0.05));

    // 3. Measure / Width presets
    const widthRow = this.typoPopoverEl.createDiv({ cls: "br-typo-row" });
    widthRow.createSpan({ cls: "br-typo-label", text: "Page Width" });
    const widthChips = widthRow.createDiv({ cls: "br-typo-chips" });
    for (const preset of [
      { label: "Narrow", val: 56 },
      { label: "Normal", val: 68 },
      { label: "Full", val: 105 },
    ]) {
      const chip = widthChips.createEl("button", {
        cls: "br-chip-btn",
        text: preset.label,
      });
      chip.dataset.typoWidth = String(preset.val);
      chip.addEventListener("click", async () => {
        this.plugin.settings.lineMeasureCh = preset.val;
        this.syncTypographyPopoverState();
        await this.plugin.saveSettings();
        await this.adapter?.refreshTheme();
      });
    }

    // 4. Font family presets
    const fontRow = this.typoPopoverEl.createDiv({ cls: "br-typo-row" });
    fontRow.createSpan({ cls: "br-typo-label", text: "Font" });
    const fontChips = fontRow.createDiv({ cls: "br-typo-chips" });
    for (const fontOpt of [
      { id: "literata" as FontFamilyChoice, label: "Serif" },
      { id: "atkinson" as FontFamilyChoice, label: "Atkinson" },
      { id: "system-sans" as FontFamilyChoice, label: "Sans" },
    ]) {
      const chip = fontChips.createEl("button", {
        cls: "br-chip-btn",
        text: fontOpt.label,
      });
      chip.dataset.typoFont = fontOpt.id;
      chip.addEventListener("click", async () => {
        this.plugin.settings.fontFamily = fontOpt.id;
        this.syncTypographyPopoverState();
        await this.plugin.saveSettings();
        await this.adapter?.refreshTheme();
      });
    }

    // 5. Eye-safe Palette swatches
    const palRow = this.typoPopoverEl.createDiv({ cls: "br-typo-row" });
    palRow.createSpan({ cls: "br-typo-label", text: "Theme" });
    const palSwatches = palRow.createDiv({ cls: "br-typo-palettes" });
    for (const pal of Object.values(BUILTIN_PALETTES)) {
      const btn = palSwatches.createEl("button", {
        cls: "br-typo-palette-dot",
        attr: { title: pal.name, "aria-label": pal.name },
      });
      btn.dataset.typoPalette = pal.id;
      btn.style.backgroundColor = pal.background;
      btn.style.color = pal.foreground;
      btn.style.borderColor = pal.accent;
      btn.setText("Aa");
      btn.addEventListener("click", async () => {
        this.plugin.settings.paletteId = pal.id as PaletteId;
        this.syncTypographyPopoverState();
        await this.plugin.saveSettings();
        await this.refreshErgonomics();
      });
    }

    this.syncTypographyPopoverState();
  }

  private syncTypographyPopoverState(): void {
    const s = this.plugin.settings;
    if (this.typoFontSliderEl) {
      this.typoFontSliderEl.value = String(s.fontSizePx);
    }
    this.typoFontValueEl?.setText(`${s.fontSizePx}px`);
    this.typoLineHeightValueEl?.setText(s.lineHeight.toFixed(2));

    this.typoPopoverEl
      ?.querySelectorAll<HTMLElement>("[data-typo-width]")
      .forEach((btn) => {
        const val = Number(btn.dataset.typoWidth);
        const active =
          (val >= 100 && s.lineMeasureCh >= 100) ||
          (val < 62 && s.lineMeasureCh < 62) ||
          (val >= 62 && val < 100 && s.lineMeasureCh >= 62 && s.lineMeasureCh < 100);
        btn.classList.toggle("is-active", active);
      });

    this.typoPopoverEl
      ?.querySelectorAll<HTMLElement>("[data-typo-font]")
      .forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.typoFont === s.fontFamily);
      });

    this.typoPopoverEl
      ?.querySelectorAll<HTMLElement>("[data-typo-palette]")
      .forEach((btn) => {
        btn.classList.toggle("is-active", btn.dataset.typoPalette === s.paletteId);
      });
  }

  private scheduleTypographySettingsSave(): void {
    if (this.typoSaveTimer !== null) {
      window.clearTimeout(this.typoSaveTimer);
    }
    this.typoSaveTimer = window.setTimeout(() => {
      this.typoSaveTimer = null;
      void this.plugin.saveSettings();
    }, 240);
  }

  private async applyFontSizePx(
    nextPx: number,
    immediateSave: boolean
  ): Promise<void> {
    const clamped = Math.max(12, Math.min(34, Math.round(nextPx)));
    const s = this.plugin.settings;
    s.fontSizePx = clamped;

    if (this.format === "pdf" && this.adapter) {
      const pdf = this.adapter as PdfAdapter;
      if (pdf.getViewMode() === "liquid" && Math.abs(pdf.getZoom() - 1) > 0.01) {
        await pdf.setZoom(1.0);
      }
    } else if (this.format === "epub" && this.adapter) {
      const epub = this.adapter as EpubAdapter;
      if (Math.abs(epub.getZoom() - 1) > 0.01) {
        await epub.setZoom(1.0);
      }
    }

    this.syncTypographyPopoverState();
    if (immediateSave) {
      if (this.typoSaveTimer !== null) {
        window.clearTimeout(this.typoSaveTimer);
        this.typoSaveTimer = null;
      }
      await this.plugin.saveSettings();
    } else {
      this.scheduleTypographySettingsSave();
    }
    await this.adapter?.refreshTheme();
  }

  private async adjustDisplaySize(dir: -1 | 1): Promise<void> {
    const isLiquidPdf =
      this.format === "pdf" &&
      (this.adapter as PdfAdapter | null)?.getViewMode() === "liquid";

    if (this.format === "epub" || isLiquidPdf) {
      const next = this.plugin.settings.fontSizePx + dir * 2;
      await this.applyFontSizePx(next, true);
      new Notice(`Text size: ${this.plugin.settings.fontSizePx}px`);
      return;
    }

    if (this.format === "pdf" && this.adapter) {
      const pdf = this.adapter as PdfAdapter;
      const nextZoom = Math.max(0.4, Math.min(3.5, pdf.getZoom() + dir * 0.15));
      await pdf.setZoom(nextZoom);
      if (this.currentStateEntry) {
        this.currentStateEntry.zoomLevel = nextZoom;
        this.persistCurrentState(false);
      }
      new Notice(`Zoom: ${Math.round(nextZoom * 100)}%`);
    }
  }

  private async resetDisplaySize(): Promise<void> {
    const isLiquidPdf =
      this.format === "pdf" &&
      (this.adapter as PdfAdapter | null)?.getViewMode() === "liquid";

    if (this.format === "epub" || isLiquidPdf) {
      await this.applyFontSizePx(18, true);
      new Notice("Text size reset to 18px.");
      return;
    }

    if (this.format === "pdf" && this.adapter) {
      const pdf = this.adapter as PdfAdapter;
      await pdf.setFitMode(this.plugin.settings.defaultFitMode, 1.0);
      if (this.currentStateEntry) {
        this.currentStateEntry.zoomLevel = 1.0;
        this.currentStateEntry.fitMode = this.plugin.settings.defaultFitMode;
        this.persistCurrentState(false);
      }
      new Notice("Zoom reset (fit).");
    }
  }

  toggleTypographyPopover(forceOpen?: boolean): void {
    const willOpen =
      forceOpen !== undefined
        ? forceOpen
        : this.typoPopoverEl.hasClass("is-hidden");
    if (willOpen) {
      this.syncTypographyPopoverState();
      this.typoPopoverEl.removeClass("is-hidden");
    } else {
      this.typoPopoverEl.addClass("is-hidden");
    }
  }

  // ---- Menus ----

  private showLayoutMenu(e: MouseEvent): void {
    const menu = new Menu();
    const currentLayout =
      this.format === "pdf"
        ? (this.adapter as PdfAdapter | null)?.getLayoutMode()
        : this.currentStateEntry?.layoutMode;

    const layouts: Array<{ id: LayoutMode; label: string }> = [
      { id: "single-scroll", label: "Single Page Continuous Scroll" },
      { id: "single-snap", label: "Single Page Discrete Snap (E-Ink)" },
      { id: "two-page-spread", label: "Two-Page Spread" },
    ];
    for (const l of layouts) {
      menu.addItem((item) =>
        item
          .setTitle(l.label)
          .setChecked(currentLayout === l.id)
          .onClick(async () => {
            await this.adapter?.setLayoutMode(l.id);
            if (this.currentStateEntry) {
              this.currentStateEntry.layoutMode = l.id;
              this.persistCurrentState(false);
            }
          })
      );
    }

    if (this.format === "pdf") {
      menu.addSeparator();
      const fits: Array<{ id: FitMode; label: string }> = [
        { id: "width", label: "Fit to Page Width" },
        { id: "content-width", label: "Fit to Content Width (Cropped)" },
        { id: "height", label: "Fit to Page Height" },
      ];
      for (const f of fits) {
        menu.addItem((item) =>
          item.setTitle(f.label).onClick(async () => {
            await this.adapter?.setFitMode(f.id);
            if (this.currentStateEntry) {
              this.currentStateEntry.fitMode = f.id;
              this.persistCurrentState(false);
            }
          })
        );
      }
      menu.addItem((item) =>
        item.setTitle("Zoom In (+)").onClick(async () => {
          const z = ((this.adapter as PdfAdapter).getZoom?.() ?? 1) + 0.15;
          await this.adapter?.setZoom(z);
        })
      );
      menu.addItem((item) =>
        item.setTitle("Zoom Out (-)").onClick(async () => {
          const z = ((this.adapter as PdfAdapter).getZoom?.() ?? 1) - 0.15;
          await this.adapter?.setZoom(z);
        })
      );
      menu.addSeparator();
      menu.addItem((item) =>
        item.setTitle("Adjust Odd / Even Margin Crop Box...").onClick(() => {
          const pdf = this.adapter as PdfAdapter | null;
          if (!pdf) return;
          new CropAdjustModal(
            this.app,
            pdf.getCropBox(),
            this.currentStateEntry?.autoCrop ?? true,
            async (crop, auto) => {
              await pdf.setCropBox(crop, auto);
              if (this.currentStateEntry) {
                this.currentStateEntry.cropBox = crop;
                this.currentStateEntry.autoCrop = auto;
                this.persistCurrentState(true);
              }
            }
          ).open();
        })
      );

      if ((this.adapter as PdfAdapter | null)?.getViewMode() === "liquid") {
        menu.addSeparator();
        const cols: Array<{ id: ColumnOverride; label: string }> = [
          { id: "auto", label: "Liquid Columns: Auto" },
          { id: "1", label: "Liquid Columns: Force 1-Column" },
          { id: "2", label: "Liquid Columns: Force 2-Column" },
        ];
        for (const c of cols) {
          menu.addItem((item) =>
            item
              .setTitle(c.label)
              .setChecked(this.currentStateEntry?.columnOverride === c.id)
              .onClick(async () => {
                await (this.adapter as PdfAdapter).setColumnOverride(c.id);
                if (this.currentStateEntry) {
                  this.currentStateEntry.columnOverride = c.id;
                  this.persistCurrentState(false);
                }
              })
          );
        }
      }
    }

    menu.showAtMouseEvent(e);
  }

  private showComfortMenu(e: MouseEvent): void {
    const menu = new Menu();
    const s = this.plugin.settings;

    menu.addItem((item) =>
      item.setTitle("Typography & Text Size Slider (Aa)...").onClick(() => {
        this.toggleTypographyPopover(true);
      })
    );
    menu.addSeparator();

    for (const pal of Object.values(BUILTIN_PALETTES)) {
      menu.addItem((item) =>
        item
          .setTitle(`Palette: ${pal.name}`)
          .setChecked(s.paletteId === pal.id)
          .onClick(async () => {
            s.paletteId = pal.id as PaletteId;
            await this.plugin.saveSettings();
            await this.refreshErgonomics();
          })
      );
    }

    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Reading Ruler")
        .setChecked(s.readingRulerEnabled)
        .onClick(async () => {
          s.readingRulerEnabled = !s.readingRulerEnabled;
          await this.plugin.saveSettings();
          this.applyErgonomicVisuals();
        })
    );
    menu.addItem((item) =>
      item
        .setTitle("Paragraph Spotlight")
        .setChecked(s.paragraphSpotlightEnabled)
        .onClick(async () => {
          s.paragraphSpotlightEnabled = !s.paragraphSpotlightEnabled;
          await this.plugin.saveSettings();
          this.applyErgonomicVisuals();
        })
    );
    menu.addItem((item) =>
      item
        .setTitle("Discrete E-Ink Snap Paging (Zero Animation)")
        .setChecked(s.discreteSnapPaging)
        .onClick(async () => {
          s.discreteSnapPaging = !s.discreteSnapPaging;
          await this.plugin.saveSettings();
          await this.adapter?.refreshTheme();
        })
    );
    menu.addItem((item) =>
      item
        .setTitle("Zen Mode (Auto-Fade Chrome) [z]")
        .setChecked(this.zenController.isActive())
        .onClick(() => {
          this.zenController.toggle();
        })
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Dimmer: Darker (-10%)").onClick(async () => {
        s.viewportBrightness = Math.max(0.4, s.viewportBrightness - 0.1);
        await this.plugin.saveSettings();
        this.applyErgonomicVisuals();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Dimmer: Brighter (+10%)").onClick(async () => {
        s.viewportBrightness = Math.min(1.0, s.viewportBrightness + 0.1);
        await this.plugin.saveSettings();
        this.applyErgonomicVisuals();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Warmth Filter: Toggle Amber").onClick(async () => {
        s.viewportWarmth = s.viewportWarmth > 0.05 ? 0 : 0.25;
        await this.plugin.saveSettings();
        this.applyErgonomicVisuals();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Font Size: Larger (+2px)").onClick(async () => {
        await this.applyFontSizePx(s.fontSizePx + 2, true);
      })
    );
    menu.addItem((item) =>
      item.setTitle("Font Size: Smaller (-2px)").onClick(async () => {
        await this.applyFontSizePx(s.fontSizePx - 2, true);
      })
    );
    menu.addItem((item) =>
      item
        .setTitle(
          s.lineMeasureCh >= 100
            ? "Line Width: Comfortable (64ch)"
            : "Line Width: Fill Screen Width"
        )
        .onClick(async () => {
          s.lineMeasureCh = s.lineMeasureCh >= 100 ? 64 : 105;
          await this.plugin.saveSettings();
          await this.adapter?.refreshTheme();
        })
    );

    menu.showAtMouseEvent(e);
  }

  private showMoreMenu(e: MouseEvent): void {
    const menu = new Menu();

    menu.addItem((item) =>
      item.setTitle("Quick-Jump (TOC, Notes, Bookmarks) [Ctrl+Shift+O]").onClick(() => {
        this.openQuickJumpModal();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Go to Page / Location [:]").onClick(() => {
        this.openGoToPageOrQuickJump();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Bookmarks Quick-Switcher [']").onClick(() => {
        this.openBookmarksModal();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Jump History Back [Ctrl+O]").onClick(() => {
        void this.navigateHistoryBack();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Jump History Forward [Ctrl+I]").onClick(() => {
        void this.navigateHistoryForward();
      })
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Initialize / Open .notes.md Sidecar").onClick(() => {
        void this.openOrInitSidecarInPane();
      })
    );
    menu.addItem((item) =>
      item.setTitle("Export Study Notes...").onClick(() => {
        this.openStudyExportModal();
      })
    );
    if (this.format === "pdf") {
      menu.addItem((item) =>
        item.setTitle("Open in Obsidian Native PDF Viewer").onClick(async () => {
          if (!this.file) return;
          this.plugin.markNativePdfBypass(this.file.path);
          await this.leaf.setViewState({
            type: "pdf",
            state: { file: this.file.path },
          });
        })
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Keyboard Shortcuts Cheatsheet [?]").onClick(() => {
        new KeyboardCheatsheetModal(this.app).open();
      })
    );

    menu.showAtMouseEvent(e);
  }

  // ---- Core Actions & Commands (Public so plugin commands can invoke them) ----

  async toggleLiquidMode(): Promise<void> {
    if (this.format !== "pdf" || !this.adapter) return;
    const pdf = this.adapter as PdfAdapter;
    const next: ViewMode = pdf.getViewMode() === "liquid" ? "fixed" : "liquid";
    await pdf.setViewMode(next);
    if (this.currentStateEntry) {
      this.currentStateEntry.viewMode = pdf.getViewMode();
      this.persistCurrentState(true);
    }
    this.updateToolbarState();
  }

  toggleSnipMode(): void {
    if (this.format !== "pdf" || !this.adapter) return;
    const pdf = this.adapter as PdfAdapter;
    const next = !pdf.isSnipMode();
    pdf.setSnipMode(next);
    this.toolbarEl
      .querySelector(".br-btn-snip")
      ?.classList.toggle("is-active", next);
    if (next) {
      new Notice("Area Snip active: drag across any diagram or equation.");
    }
  }

  toggleCaretMode(): void {
    const res = this.caretController.toggleOrAnchor();
    if (res.visualAnchored) {
      new Notice("Visual selection anchored (move with w/b/h/l/j/k, press 1-6 to highlight).");
    } else if (res.caretMode) {
      new Notice("Caret Mode active (press v again to anchor selection, Esc to exit).");
    }
  }

  toggleZenMode(): void {
    this.zenController.toggle();
  }

  openQuickJumpModal(): void {
    const items = buildQuickJumpItems({
      toc: this.tocEntries,
      anchors: Object.values(this.sidecarDoc?.meta.anchors ?? {}),
      bookmarks: this.sidecarDoc?.meta.bookmarks ?? [],
      totalPages: this.bookMetadata.totalPages,
    });
    new BookQuickJumpModal(this.app, items, (chosen) => {
      void this.jumpToDeepLink({
        page: chosen.page,
        cfi: chosen.cfi,
        anchorId: chosen.anchorId,
      });
    }).open();
  }

  openGoToPageOrQuickJump(): void {
    if (this.format === "pdf" && this.bookMetadata.totalPages) {
      new GoToPageModal(
        this.app,
        this.currentLocation.page ?? 1,
        this.bookMetadata.totalPages,
        (page) => {
          void this.adapter?.goToLocation({ page });
        }
      ).open();
    } else {
      this.openQuickJumpModal();
    }
  }

  openBookmarksModal(): void {
    const bookmarks = this.sidecarDoc?.meta.bookmarks ?? [];
    if (bookmarks.length === 0) {
      new Notice("No bookmarks yet. Press 'm' to add one.");
      return;
    }
    const items = buildQuickJumpItems({
      toc: [],
      anchors: [],
      bookmarks,
    });
    new BookQuickJumpModal(
      this.app,
      items,
      (chosen) => {
        void this.jumpToDeepLink({ page: chosen.page, cfi: chosen.cfi });
      },
      "Jump to bookmark..."
    ).open();
  }

  openAddBookmarkPrompt(): void {
    const defaultLabel = this.currentLocation.page
      ? `Page ${this.currentLocation.page}`
      : this.currentLocation.label || "Bookmark";
    new BookmarkPromptModal(this.app, defaultLabel, (label) => {
      void this.addBookmark(label);
    }).open();
  }

  openStudyExportModal(): void {
    if (!this.file) return;
    const expectedSidecar =
      this.sidecarFile?.basename ??
      `${this.file.basename}${this.plugin.settings.sidecarSuffix}`.replace(/\.md$/, "");
    new StudyExportModal(this.app, {
      title: this.bookMetadata.title || this.file.basename,
      author: this.bookMetadata.author || "",
      bookFile: this.file,
      sidecarFileName: expectedSidecar,
      anchors: Object.values(this.sidecarDoc?.meta.anchors ?? {}),
      settings: this.plugin.settings,
      totalPages: this.bookMetadata.totalPages,
    }).open();
  }

  async jumpToDeepLink(target: ReaderDeepLinkTarget): Promise<void> {
    if (!this.adapter) return;
    await this.adapter.goToLocation({
      page: target.page,
      cfi: target.cfi,
      pulseAnchorId: target.anchorId,
    });
  }

  async refreshErgonomics(): Promise<void> {
    this.applyErgonomicVisuals();
    this.eyeBreakController?.setEnabled(
      this.plugin.settings.eyeBreakReminderEnabled
    );
    if (Platform.isMobile) {
      this.setMobileHudVisible(!this.plugin.settings.mobileImmersiveMode);
    }
    await this.adapter?.refreshTheme();
  }

  focusReaderViewport(): void {
    this.readerRootEl.focus();
  }

  // ---- Annotations, Sidecar & Margin Rail Sync ----

  private async ensureSidecarReady(): Promise<{ file: TFile; doc: SidecarDocument } | null> {
    if (!this.file || !this.currentStateEntry) return null;
    const ensured = await this.plugin.sidecarManager.ensureSidecar(
      this.file,
      this.currentStateEntry
    );
    this.sidecarFile = ensured.file;
    this.sidecarDoc = ensured.doc;
    this.currentStateEntry.sidecarPath = ensured.file.path;
    return ensured;
  }

  private async createHighlightFromSelection(
    categoryId: string,
    openCommentImmediately: boolean
  ): Promise<void> {
    const liveSel = this.adapter?.extractSelection();
    const sel = liveSel && liveSel.text.trim() ? liveSel : this.activeSelection;
    if (!sel || !sel.text.trim()) {
      new Notice("Select text first to highlight.");
      return;
    }

    const anchor: BookAnchor = {
      id: generateAnchorId("hl"),
      type: "highlight",
      category: categoryId,
      page: sel.page,
      cfi: sel.cfi,
      rects: sel.rects,
      textRange: sel.textRange,
      selector: sel.selector ?? { exact: sel.text, prefix: "", suffix: "" },
      created: new Date().toISOString(),
    };

    const sectionKey =
      anchor.page !== undefined
        ? `Page ${anchor.page}`
        : this.currentLocation.label || "Highlights";

    // Render highlight immediately in the viewport before awaiting sidecar disk I/O
    if (!this.sidecarDoc && this.file && this.currentStateEntry) {
      this.sidecarDoc = createDefaultSidecarDocument({
        sourceFileLink: `[[${this.file.name}]]`,
        format: this.format,
        title: this.currentStateEntry.title,
        author: this.currentStateEntry.author,
        contentHash8kb: this.contentHash,
      });
    }
    if (this.sidecarDoc) {
      this.sidecarDoc.meta.anchors[anchor.id] = anchor;
      this.syncScratchpadAndAnnotations();
    }

    if (this.selectionHideTimer !== null) {
      window.clearTimeout(this.selectionHideTimer);
      this.selectionHideTimer = null;
    }
    this.activeSelection = null;
    if (this.format === "pdf") {
      window.getSelection()?.removeAllRanges();
    } else {
      (this.adapter as EpubAdapter | null)?.getActiveWindow()?.getSelection()?.removeAllRanges();
    }
    this.caretController.exit();
    this.hideSelectionPill();

    const ensured = await this.ensureSidecarReady();
    if (!ensured) return;

    const updated = await this.plugin.sidecarManager.addOrUpdateAnchor(
      this.file!,
      this.currentStateEntry!,
      anchor,
      sectionKey
    );
    this.sidecarFile = updated.file;
    this.sidecarDoc = updated.doc;
    this.syncScratchpadAndAnnotations();

    if (openCommentImmediately) {
      this.openAnchorEditor(anchor);
    } else {
      const cat = resolveCategoryBySlotOrId(this.plugin.settings, categoryId);
      new Notice(`Highlighted (${cat.label})`);
    }
  }

  private async handleSnipCaptured(snip: {
    page: number;
    rect: [number, number, number, number];
    pngBytes: ArrayBuffer;
  }): Promise<void> {
    if (!this.file || !this.currentStateEntry) return;
    const anchorId = generateAnchorId("snip");
    const imgPath = await this.plugin.sidecarManager.saveSnipImage(
      this.file,
      anchorId,
      snip.pngBytes
    );

    const anchor: BookAnchor = {
      id: anchorId,
      type: "snip",
      category: this.plugin.settings.highlightCategories[0].id,
      page: snip.page,
      rects: [snip.rect],
      imagePath: imgPath,
      created: new Date().toISOString(),
    };

    const updated = await this.plugin.sidecarManager.addOrUpdateAnchor(
      this.file,
      this.currentStateEntry,
      anchor,
      `Page ${snip.page}`
    );
    this.sidecarFile = updated.file;
    this.sidecarDoc = updated.doc;
    this.syncScratchpadAndAnnotations();
    new Notice(`Saved area snip to ${imgPath}`);
  }

  private handleAnchorClicked(anchorId: string): void {
    const anchor = this.sidecarDoc?.meta.anchors[anchorId];
    if (!anchor) return;
    this.openAnchorEditor(anchor);
  }

  private openAnchorEditor(anchor: BookAnchor): void {
    new AnchorEditorModal(
      this.app,
      anchor,
      this.plugin.settings.highlightCategories,
      {
        onSave: async (category, comment) => {
          if (!this.file || !this.currentStateEntry) return;
          const updatedAnchor: BookAnchor = {
            ...anchor,
            category,
            comment: comment.trim() || undefined,
            updated: new Date().toISOString(),
          };
          const sectionKey =
            updatedAnchor.page !== undefined
              ? `Page ${updatedAnchor.page}`
              : "Highlights";
          const res = await this.plugin.sidecarManager.addOrUpdateAnchor(
            this.file,
            this.currentStateEntry,
            updatedAnchor,
            sectionKey
          );
          this.sidecarFile = res.file;
          this.sidecarDoc = res.doc;
          this.syncScratchpadAndAnnotations();
        },
        onDelete: () => {
          void this.deleteAnchor(anchor.id);
        },
        onCopyCitation: () => {
          void this.copyCitationForAnchor(anchor);
        },
      }
    ).open();
  }

  private async deleteAnchor(anchorId: string): Promise<void> {
    if (!this.file) return;
    const updatedDoc = await this.plugin.sidecarManager.deleteAnchor(
      this.file,
      anchorId
    );
    if (updatedDoc) {
      this.sidecarDoc = updatedDoc;
      this.syncScratchpadAndAnnotations();
      new Notice("Annotation removed.");
    }
  }

  private async addBookmark(label: string): Promise<void> {
    if (!this.file || !this.currentStateEntry) return;
    const bm: BookBookmark = {
      id: generateAnchorId("bm"),
      page: this.currentLocation.page,
      cfi: this.currentLocation.cfi ?? undefined,
      label,
      created: new Date().toISOString(),
    };
    const res = await this.plugin.sidecarManager.addOrRemoveBookmark(
      this.file,
      this.currentStateEntry,
      bm,
      false
    );
    this.sidecarFile = res.file;
    this.sidecarDoc = res.doc;
    this.syncScratchpadAndAnnotations();
    new Notice(`Bookmark added: ${label}`);
  }

  private async removeBookmark(bm: BookBookmark): Promise<void> {
    if (!this.file || !this.currentStateEntry) return;
    const res = await this.plugin.sidecarManager.addOrRemoveBookmark(
      this.file,
      this.currentStateEntry,
      bm,
      true
    );
    this.sidecarFile = res.file;
    this.sidecarDoc = res.doc;
    this.syncScratchpadAndAnnotations();
  }

  private async handleSavePageNotes(
    sectionKey: string,
    text: string,
    page?: number
  ): Promise<void> {
    if (!this.file || !this.currentStateEntry) return;
    if (!text.trim() && !this.sidecarFile) return;

    const res = await this.plugin.sidecarManager.updatePageNotes(
      this.file,
      this.currentStateEntry,
      sectionKey,
      text,
      page
    );
    this.sidecarFile = res.file;
    this.sidecarDoc = res.doc;
    this.syncScratchpadAndAnnotations();
  }

  private async openOrInitSidecarInPane(): Promise<void> {
    const ensured = await this.ensureSidecarReady();
    if (!ensured) return;
    await this.app.workspace.getLeaf("split").openFile(ensured.file);
  }

  private async copyCitationForAnchor(anchor: BookAnchor): Promise<void> {
    const ensured = await this.ensureSidecarReady();
    const sidecarName =
      ensured?.file.name ??
      `${this.file?.basename ?? "Book"}${this.plugin.settings.sidecarSuffix}`;
    const cat = resolveCategoryBySlotOrId(this.plugin.settings, anchor.category);
    const citation = formatCitation(this.plugin.settings.citationTemplate, {
      quote: anchor.selector?.exact ?? "",
      title: this.bookMetadata.title || this.file?.basename || "Book",
      author: this.bookMetadata.author || "",
      location:
        anchor.page !== undefined ? `p. ${anchor.page}` : this.currentLocation.label || "",
      page: anchor.page,
      cfi: anchor.cfi ?? undefined,
      sidecarFile: sidecarName,
      anchorId: anchor.id,
      sourceFile: this.file?.path ?? "",
      categoryLabel: cat.label,
      comment: anchor.comment,
    });
    await navigator.clipboard.writeText(citation);
    new Notice("Citation copied to clipboard.");
  }

  private async copyCitationFromActiveSelection(): Promise<void> {
    const liveSel = this.adapter?.extractSelection();
    const sel = liveSel && liveSel.text.trim() ? liveSel : this.activeSelection;
    if (!sel || !sel.text.trim()) {
      new Notice("Select text first to copy citation.");
      return;
    }
    const citation = formatCitation(this.plugin.settings.citationTemplate, {
      quote: sel.text,
      title: this.bookMetadata.title || this.file?.basename || "Book",
      author: this.bookMetadata.author || "",
      location:
        sel.page !== undefined ? `p. ${sel.page}` : this.currentLocation.label || "",
      page: sel.page,
      cfi: sel.cfi ?? undefined,
      sidecarFile:
        this.sidecarFile?.name ??
        `${this.file?.basename ?? "Book"}${this.plugin.settings.sidecarSuffix}`,
      anchorId: "",
      sourceFile: this.file?.path ?? "",
    });
    await navigator.clipboard.writeText(citation);
    this.activeSelection = null;
    this.hideSelectionPill();
    new Notice("Selection citation copied.");
  }

  private syncScratchpadAndAnnotations(): void {
    const anchors = Object.values(this.sidecarDoc?.meta.anchors ?? {});
    this.adapter?.renderAnnotationLayer(anchors);
    this.scratchpad.setData({
      doc: this.sidecarDoc,
      sidecarPath: this.sidecarFile?.path ?? "",
      toc: this.tocEntries,
    });
    if (this.currentStateEntry) {
      this.currentStateEntry.annotationCount = anchors.length;
    }
    this.renderMarginCommentRail(anchors);
  }

  /**
   * Renders collapsible inline comment cards in empty right margin on wide
   * desktop screens, auto-folding overlapping comments in the same band.
   */
  private renderMarginCommentRail(anchors: BookAnchor[]): void {
    this.marginRailEl.empty();
    const withComments = anchors.filter(
      (a) =>
        Boolean(a.comment?.trim()) &&
        (this.format === "epub" || a.page === this.currentLocation.page)
    );
    if (withComments.length === 0) return;

    const sorted = [...withComments].sort(
      (a, b) => (a.rects?.[0]?.[1] ?? 0) - (b.rects?.[0]?.[1] ?? 0)
    );

    const railHeight = Math.max(400, this.viewportWrapEl.clientHeight - 40);
    let lastCardBottom = -100;
    let currentStackEl: HTMLElement | null = null;

    for (const anchor of sorted) {
      const yFrac = anchor.rects?.[0]?.[1] ?? 0.2;
      const topPx = Math.max(12, Math.round(yFrac * railHeight));
      const cat = resolveCategoryBySlotOrId(this.plugin.settings, anchor.category);

      if (topPx - lastCardBottom < 46 && currentStackEl) {
        // Fold into existing vertical band stack
        currentStackEl.addClass("is-stacked");
        const subCard = currentStackEl.createDiv({ cls: "br-margin-card-item" });
        subCard.style.borderLeftColor = cat.color;
        subCard.createDiv({ cls: "br-margin-card-cat", text: cat.label });
        subCard.createDiv({
          cls: "br-margin-card-text",
          text: anchor.comment ?? "",
        });
        subCard.addEventListener("click", () => this.openAnchorEditor(anchor));
        lastCardBottom += 34;
        continue;
      }

      const card = this.marginRailEl.createDiv({ cls: "br-margin-card" });
      card.style.top = `${topPx}px`;
      card.style.borderLeftColor = cat.color;
      card.tabIndex = 0;

      card.createDiv({ cls: "br-margin-card-cat", text: cat.label });
      card.createDiv({
        cls: "br-margin-card-text",
        text: anchor.comment ?? "",
      });
      card.addEventListener("click", () => this.openAnchorEditor(anchor));
      currentStackEl = card;
      lastCardBottom = topPx + 54;
    }
  }

  // ---- Location, Selection & Ergonomics ----

  private handleLocationChanged(loc: BookLocation): void {
    this.currentLocation = loc;
    this.sessionTimer.recordActivity();
    this.updateToolbarState();

    const sectionKey =
      loc.page !== undefined
        ? `Page ${loc.page}`
        : loc.label
        ? `Chapter: ${loc.label}`
        : "Notes";
    this.scratchpad.setActiveLocation(sectionKey, loc.page);

    if (this.sidecarDoc) {
      this.renderMarginCommentRail(Object.values(this.sidecarDoc.meta.anchors));
    }

    if (this.currentStateEntry) {
      this.currentStateEntry.lastPage = loc.page ?? null;
      this.currentStateEntry.lastCfi = loc.cfi ?? null;
      this.currentStateEntry.lastScrollRatio = loc.scrollRatio;
      this.currentStateEntry.progressPercent = Number((loc.fraction * 100).toFixed(1));
      this.currentStateEntry.lastOpened = new Date().toISOString();
      if (this.format === "pdf" && this.adapter) {
        const pdf = this.adapter as PdfAdapter;
        this.currentStateEntry.zoomLevel = pdf.getZoom();
        this.currentStateEntry.cropBox = pdf.getCropBox();
        this.currentStateEntry.viewMode = pdf.getViewMode();
      }
      this.persistCurrentState(false);
    }

    if (this.activeSelection && !this.selectionPillEl.hasClass("is-hidden")) {
      this.showSelectionPillNearActiveSelection();
    }
  }

  private persistCurrentState(immediate: boolean): void {
    if (!this.currentStateEntry) return;
    this.plugin.stateStore.upsertEntry(this.currentStateEntry, immediate);
    if (this.sidecarFile) {
      if (immediate) {
        void this.plugin.sidecarManager.syncFrontmatterState(
          this.sidecarFile,
          this.currentStateEntry
        );
      } else {
        this.plugin.sidecarManager.scheduleFrontmatterSync(
          this.sidecarFile,
          this.currentStateEntry
        );
      }
    }
  }

  private handleSelectionChanged(sel: SelectionInfo | null): void {
    if (this.selectionHideTimer !== null) {
      window.clearTimeout(this.selectionHideTimer);
      this.selectionHideTimer = null;
    }

    if (sel && sel.text.trim()) {
      this.activeSelection = sel;
      this.showSelectionPillNearActiveSelection();
      return;
    }

    const now = Date.now();
    if (now < this.pillInteractionLockUntil && this.activeSelection) {
      // Keep selection pill active across Android/WebView focus transitions mid-tap
      const waitMs = Math.max(90, this.pillInteractionLockUntil - now + 40);
      this.selectionHideTimer = window.setTimeout(() => {
        this.selectionHideTimer = null;
        const live = this.adapter?.extractSelection();
        if (!live || !live.text.trim()) {
          this.activeSelection = null;
          this.hideSelectionPill();
        }
      }, waitMs);
      return;
    }

    if (this.activeSelection) {
      this.suppressNextTapUntil = Math.max(this.suppressNextTapUntil, now + 280);
      this.selectionHideTimer = window.setTimeout(() => {
        this.selectionHideTimer = null;
        const live = this.adapter?.extractSelection();
        if (!live || !live.text.trim()) {
          this.activeSelection = null;
          this.hideSelectionPill();
        }
      }, Platform.isMobile ? 140 : 40);
      return;
    }

    this.activeSelection = null;
    this.hideSelectionPill();
  }

  private showSelectionPillNearActiveSelection(): void {
    const wrapRect = this.viewportWrapEl.getBoundingClientRect();
    let targetRect: DOMRect | null = null;

    const winSel = window.getSelection();
    if (winSel && winSel.rangeCount > 0 && !winSel.isCollapsed) {
      targetRect = winSel.getRangeAt(0).getBoundingClientRect();
    } else if (this.format === "epub" && this.adapter) {
      const epubWin = (this.adapter as EpubAdapter).getActiveWindow();
      const eSel = epubWin?.getSelection();
      if (eSel && eSel.rangeCount > 0 && !eSel.isCollapsed) {
        const r = eSel.getRangeAt(0).getBoundingClientRect();
        const frameRect = (
          epubWin?.frameElement as HTMLElement | null
        )?.getBoundingClientRect();
        if (frameRect) {
          targetRect = new DOMRect(
            frameRect.left + r.left,
            frameRect.top + r.top,
            r.width,
            r.height
          );
        }
      }
    }

    const isMobileLayout =
      Platform.isMobile || wrapRect.width < NARROW_VIEWPORT_BREAKPOINT_PX;

    if (isMobileLayout) {
      this.selectionPillEl.style.removeProperty("top");
      this.selectionPillEl.style.removeProperty("left");
      this.selectionPillEl.removeClass("br-pill-bottom");

      if (!targetRect || (targetRect.width === 0 && targetRect.height === 0)) {
        this.selectionPillEl.removeClass("br-pill-mobile-top");
        this.selectionPillEl.addClass("br-pill-mobile-bottom");
      } else {
        const dock = chooseMobileSelectionDock(
          targetRect.top - wrapRect.top,
          targetRect.bottom - wrapRect.top,
          wrapRect.height
        );
        this.selectionPillEl.classList.toggle("br-pill-mobile-top", dock === "top");
        this.selectionPillEl.classList.toggle(
          "br-pill-mobile-bottom",
          dock === "bottom"
        );
      }

      this.selectionPillEl.removeClass("is-hidden");
      return;
    }

    this.selectionPillEl.removeClass("br-pill-mobile-top");
    this.selectionPillEl.removeClass("br-pill-mobile-bottom");

    if (!targetRect || (targetRect.width === 0 && targetRect.height === 0)) {
      this.selectionPillEl.addClass("br-pill-bottom");
      this.selectionPillEl.style.removeProperty("top");
      this.selectionPillEl.style.removeProperty("left");
    } else {
      this.selectionPillEl.removeClass("br-pill-bottom");
      const top = Math.max(
        10,
        targetRect.top - wrapRect.top > 56
          ? targetRect.top - wrapRect.top - 48
          : targetRect.bottom - wrapRect.top + 8
      );
      const left = Math.max(
        16,
        Math.min(wrapRect.width - 280, targetRect.left - wrapRect.left)
      );
      this.selectionPillEl.style.top = `${top}px`;
      this.selectionPillEl.style.left = `${left}px`;
    }

    this.selectionPillEl.removeClass("is-hidden");
  }

  private hideSelectionPill(): void {
    this.selectionPillEl.addClass("is-hidden");
  }

  private setMobileHudVisible(visible: boolean): void {
    this.mobileHudVisible = visible;
    this.readerRootEl.classList.toggle("br-mobile-hud-hidden", !visible);
  }

  private updateToolbarState(): void {
    const loc = this.currentLocation;
    if (this.format === "pdf") {
      const pct = Math.round(loc.fraction * 100);
      const label = `Page ${loc.page ?? 1} / ${loc.totalPages ?? 1} (${pct}%)`;
      this.statusTextEl.setText(label);
      this.mobileMiniStatusEl?.setText(label);
      const liquidBtn = this.toolbarEl.querySelector(".br-btn-liquid");
      const isLiquid =
        (this.adapter as PdfAdapter | null)?.getViewMode() === "liquid";
      liquidBtn?.classList.toggle("is-active", Boolean(isLiquid));
      liquidBtn?.removeClass("is-hidden");
      this.toolbarEl.querySelector(".br-btn-snip")?.removeClass("is-hidden");
    } else {
      const pct = Math.round(loc.fraction * 100);
      const label = loc.label ? `${loc.label} (${pct}%)` : `${pct}%`;
      this.statusTextEl.setText(label);
      this.mobileMiniStatusEl?.setText(label);
      this.toolbarEl.querySelector(".br-btn-liquid")?.addClass("is-hidden");
      this.toolbarEl.querySelector(".br-btn-snip")?.addClass("is-hidden");
    }
  }

  private applyErgonomicVisuals(): void {
    const s = this.plugin.settings;
    const palette = resolveActivePalette(s);

    this.readerRootEl.style.setProperty("--br-bg", palette.background);
    this.readerRootEl.style.setProperty("--br-fg", palette.foreground);
    this.readerRootEl.style.setProperty("--br-muted", palette.mutedForeground);
    this.readerRootEl.style.setProperty("--br-accent", palette.accent);
    this.readerRootEl.style.setProperty("--br-surface", palette.surface);
    this.readerRootEl.style.setProperty("--br-border", palette.border);
    this.readerRootEl.classList.toggle("br-theme-dark", palette.isDark);

    this.readingRulerEl.classList.toggle("is-visible", s.readingRulerEnabled);
    this.readingRulerEl.style.top = `${this.readingRulerY}px`;

    this.viewportWrapEl.classList.toggle(
      "br-spotlight-enabled",
      s.paragraphSpotlightEnabled
    );
    this.viewportWrapEl.style.setProperty(
      "--br-spotlight-opacity",
      String(s.spotlightDimOpacity)
    );

    applyViewportOverlayFilters(this.dimmerOverlayEl, s);
  }

  // ---- Keyboard, Mouse & Touch Input Wiring ----

  private bindInteractionHandlers(): void {
    this.registerDomEvent(this.readerRootEl, "keydown", (e: KeyboardEvent) => {
      this.handleKeyDown(e);
    });

    this.registerDomEvent(
      this.viewportWrapEl,
      "click",
      (e: MouseEvent) => {
        if (!this.typoPopoverEl.hasClass("is-hidden")) {
          this.toggleTypographyPopover(false);
          return;
        }
        if (e.altKey || e.shiftKey) {
          this.caretController.handlePointerSnapClick(e);
          return;
        }
        if (Date.now() < this.suppressNextTapUntil) return;
        const target = e.target as HTMLElement;
        if (
          target.closest(
            "a, button, mark, .br-pdf-hl, .br-snip-box, .br-selection-pill, .br-margin-card, .br-mobile-fab"
          )
        ) {
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;

        if (Platform.isMobile) {
          this.handleTapZone(
            e.clientX,
            e.clientY,
            this.viewportWrapEl.getBoundingClientRect()
          );
        }
      }
    );

    this.registerDomEvent(
      this.viewportWrapEl,
      "touchstart",
      (e: TouchEvent) => {
        const winSel = window.getSelection();
        const epubSel =
          this.format === "epub" && this.adapter
            ? (this.adapter as EpubAdapter).getActiveWindow()?.getSelection()
            : null;
        if (
          (winSel && !winSel.isCollapsed) ||
          (epubSel && !epubSel.isCollapsed) ||
          Boolean(this.activeSelection)
        ) {
          this.suppressNextTapUntil = Date.now() + 420;
        }
        if (e.touches.length === 1) {
          this.touchStartX = e.touches[0].clientX;
          this.touchStartY = e.touches[0].clientY;
          this.touchStartTime = Date.now();
        }
      },
      { passive: true }
    );

    this.registerDomEvent(
      this.viewportWrapEl,
      "touchend",
      (e: TouchEvent) => {
        if (!this.plugin.settings.mobileSwipeNavigation) return;
        if (e.changedTouches.length !== 1) return;
        // Ignore Android system edge-back gesture zones (outer 22px)
        if (
          this.touchStartX < 22 ||
          this.touchStartX > window.innerWidth - 22
        ) {
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;

        const dx = e.changedTouches[0].clientX - this.touchStartX;
        const dy = e.changedTouches[0].clientY - this.touchStartY;
        const dt = Date.now() - this.touchStartTime;

        if (dt < 550 && Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0) void this.adapter?.nextPage();
          else void this.adapter?.prevPage();
        }
      },
      { passive: true }
    );

    this.registerDomEvent(this.readerRootEl, "mousemove", (e: MouseEvent) => {
      if (this.zenController.isActive() && e.clientY < 56) {
        this.zenController.revealTemporarily();
      }
    });

    this.registerDomEvent(window, "blur", () => {
      this.sessionTimer.setFocused(false);
      this.eyeBreakController.setPaused(true);
    });
    this.registerDomEvent(window, "focus", () => {
      this.sessionTimer.setFocused(true);
      this.eyeBreakController.setPaused(false);
    });
    this.registerDomEvent(document, "visibilitychange", () => {
      const hidden = document.hidden;
      this.sessionTimer.setFocused(!hidden);
      this.eyeBreakController.setPaused(hidden);
      if (hidden) {
        void this.scratchpad.flushPendingNoteSave();
        this.persistCurrentState(true);
      }
    });
  }

  private handleTapZone(
    clientX: number,
    _clientY: number,
    rect: DOMRect
  ): void {
    const s = this.plugin.settings;
    if (rect.width <= 0) return;
    const relPct = ((clientX - rect.left) / rect.width) * 100;

    if (s.mobileTapZonesEnabled && relPct <= s.mobileLeftZonePct) {
      void this.adapter?.prevPage();
    } else if (s.mobileTapZonesEnabled && relPct >= 100 - s.mobileRightZonePct) {
      void this.adapter?.nextPage();
    } else if (
      (s.mobileTapZonesEnabled || s.mobileImmersiveMode) &&
      relPct > s.mobileLeftZonePct &&
      relPct < 100 - s.mobileRightZonePct
    ) {
      this.setMobileHudVisible(!this.mobileHudVisible);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }

    this.sessionTimer.recordActivity();
    this.zenController.notifyKeyboardReading();

    // Ctrl / Cmd shortcuts
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      this.scratchpad.focusEditor();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      this.openQuickJumpModal();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      this.toggleSearchBar(true);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g") {
      e.preventDefault();
      this.openGoToPageOrQuickJump();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void this.navigateHistoryBack();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
      e.preventDefault();
      void this.navigateHistoryForward();
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // Multi-key chord resolution (`gg`, `]h`, `[h`, `]n`, `[n`, `]m`, `[m`, `]c`, `[c`)
    if (this.pendingChord) {
      const chord = `${this.pendingChord}${e.key}`;
      this.clearChord();
      if (this.executeChord(chord)) {
        e.preventDefault();
        return;
      }
    }

    if (e.key === "g" || e.key === "]" || e.key === "[") {
      e.preventDefault();
      this.pendingChord = e.key;
      if (this.chordTimer !== null) window.clearTimeout(this.chordTimer);
      this.chordTimer = window.setTimeout(() => this.clearChord(), 900);
      return;
    }

    // Active Caret Mode bindings
    if (this.caretController.isActive()) {
      switch (e.key) {
        case "Escape":
          e.preventDefault();
          this.caretController.exit();
          this.hideSelectionPill();
          return;
        case "v":
          e.preventDefault();
          this.toggleCaretMode();
          return;
        case "h":
          e.preventDefault();
          this.caretController.stepChar(-1);
          return;
        case "l":
          e.preventDefault();
          this.caretController.stepChar(1);
          return;
        case "w":
          e.preventDefault();
          this.caretController.stepWord(1);
          return;
        case "b":
          e.preventDefault();
          this.caretController.stepWord(-1);
          return;
        case ")":
          e.preventDefault();
          this.caretController.stepSentence(1);
          return;
        case "(":
          e.preventDefault();
          this.caretController.stepSentence(-1);
          return;
        case "j":
          e.preventDefault();
          this.caretController.stepLine(1);
          return;
        case "k":
          e.preventDefault();
          this.caretController.stepLine(-1);
          return;
      }
    }

    // Semantic highlight slots 1-6, comment `c`, cite `y` when text is selected
    const currentSel = this.adapter?.extractSelection() ?? this.activeSelection;
    if (currentSel && currentSel.text.trim()) {
      if (/^[1-6]$/.test(e.key)) {
        e.preventDefault();
        const cat = resolveCategoryBySlotOrId(
          this.plugin.settings,
          Number(e.key)
        );
        void this.createHighlightFromSelection(cat.id, false);
        return;
      }
      if (e.key === "c") {
        e.preventDefault();
        void this.createHighlightFromSelection(
          this.plugin.settings.highlightCategories[0].id,
          true
        );
        return;
      }
      if (e.key === "y") {
        e.preventDefault();
        void this.copyCitationFromActiveSelection();
        return;
      }
    }

    switch (e.key) {
      case "Escape":
        if (!this.typoPopoverEl.hasClass("is-hidden")) {
          e.preventDefault();
          this.toggleTypographyPopover(false);
        } else if (!this.searchBarEl.hasClass("is-hidden")) {
          e.preventDefault();
          this.toggleSearchBar(false);
        } else if (this.scratchpad.getIsOpen()) {
          e.preventDefault();
          this.scratchpad.setOpen(false);
        } else if (this.zenController.isActive()) {
          e.preventDefault();
          this.zenController.setActive(false);
        }
        return;
      case "Tab":
        e.preventDefault();
        this.scratchpad.focusEditor();
        return;
      case "v":
        e.preventDefault();
        this.toggleCaretMode();
        return;
      case "j":
      case "ArrowDown":
        e.preventDefault();
        if (this.plugin.settings.readingRulerEnabled) {
          this.stepReadingRuler(28);
        } else if (this.plugin.settings.paragraphSpotlightEnabled) {
          this.stepParagraphSpotlight(1);
        } else {
          this.adapter?.scrollByDelta(64);
        }
        return;
      case "k":
      case "ArrowUp":
        e.preventDefault();
        if (this.plugin.settings.readingRulerEnabled) {
          this.stepReadingRuler(-28);
        } else if (this.plugin.settings.paragraphSpotlightEnabled) {
          this.stepParagraphSpotlight(-1);
        } else {
          this.adapter?.scrollByDelta(-64);
        }
        return;
      case "d":
        e.preventDefault();
        this.scrollWithOverlapLine(Math.round(this.viewportWrapEl.clientHeight * 0.48));
        return;
      case "u":
        e.preventDefault();
        this.scrollWithOverlapLine(-Math.round(this.viewportWrapEl.clientHeight * 0.48));
        return;
      case " ":
        e.preventDefault();
        if (e.shiftKey) void this.adapter?.prevPage();
        else {
          if (
            this.plugin.settings.showScrollOverlapLine &&
            this.currentStateEntry?.layoutMode === "single-scroll"
          ) {
            this.scrollWithOverlapLine(
              Math.round(this.viewportWrapEl.clientHeight * 0.88)
            );
          } else {
            void this.adapter?.nextPage();
          }
        }
        return;
      case "PageDown":
      case "l":
      case "ArrowRight":
        e.preventDefault();
        void this.adapter?.nextPage();
        return;
      case "PageUp":
      case "h":
      case "ArrowLeft":
        e.preventDefault();
        void this.adapter?.prevPage();
        return;
      case "G":
        e.preventDefault();
        void this.adapter?.goToLocation({
          page: this.bookMetadata.totalPages ?? 999999,
          fraction: 1,
        });
        return;
      case ":":
        e.preventDefault();
        this.openGoToPageOrQuickJump();
        return;
      case "/":
        e.preventDefault();
        this.toggleSearchBar(true);
        return;
      case "n":
        if (this.searchMatches.length > 0) {
          e.preventDefault();
          void this.stepSearchMatch(1);
        }
        return;
      case "N":
        if (this.searchMatches.length > 0) {
          e.preventDefault();
          void this.stepSearchMatch(-1);
        }
        return;
      case "m":
        e.preventDefault();
        this.openAddBookmarkPrompt();
        return;
      case "'":
        e.preventDefault();
        this.openBookmarksModal();
        return;
      case "L":
        e.preventDefault();
        void this.toggleLiquidMode();
        return;
      case "r":
        e.preventDefault();
        this.toggleSnipMode();
        return;
      case "z":
        e.preventDefault();
        this.toggleZenMode();
        return;
      case "+":
      case "=":
        e.preventDefault();
        void this.adjustDisplaySize(1);
        return;
      case "-":
        e.preventDefault();
        void this.adjustDisplaySize(-1);
        return;
      case "0":
        e.preventDefault();
        void this.resetDisplaySize();
        return;
      case "?":
        e.preventDefault();
        new KeyboardCheatsheetModal(this.app).open();
        return;
    }
  }

  private clearChord(): void {
    this.pendingChord = "";
    if (this.chordTimer !== null) {
      window.clearTimeout(this.chordTimer);
      this.chordTimer = null;
    }
  }

  private executeChord(chord: string): boolean {
    switch (chord) {
      case "gg":
        void this.adapter?.goToLocation({ page: 1, fraction: 0 });
        return true;
      case "]h":
        this.jumpRelativeAnchor(1);
        return true;
      case "[h":
        this.jumpRelativeAnchor(-1);
        return true;
      case "]n":
        this.jumpRelativeNotePage(1);
        return true;
      case "[n":
        this.jumpRelativeNotePage(-1);
        return true;
      case "]m":
        this.jumpRelativeBookmark(1);
        return true;
      case "[m":
        this.jumpRelativeBookmark(-1);
        return true;
      case "]c":
        this.jumpRelativeTocChapter(1);
        return true;
      case "[c":
        this.jumpRelativeTocChapter(-1);
        return true;
      default:
        return false;
    }
  }

  private jumpRelativeAnchor(dir: -1 | 1): void {
    const anchors = Object.values(this.sidecarDoc?.meta.anchors ?? {}).sort(
      (a, b) => (a.page ?? 0) - (b.page ?? 0)
    );
    if (anchors.length === 0) {
      new Notice("No highlights in this book yet.");
      return;
    }
    const curPage = this.currentLocation.page ?? 1;
    const match =
      dir > 0
        ? anchors.find((a) => (a.page ?? 0) > curPage) ?? anchors[0]
        : [...anchors].reverse().find((a) => (a.page ?? 0) < curPage) ??
          anchors[anchors.length - 1];
    void this.jumpToDeepLink({
      page: match.page,
      cfi: match.cfi,
      anchorId: match.id,
    });
  }

  private jumpRelativeNotePage(dir: -1 | 1): void {
    const notePages = (this.sidecarDoc?.sections ?? [])
      .filter((s) => s.notes.trim().length > 0 && s.page !== undefined)
      .map((s) => s.page!)
      .sort((a, b) => a - b);
    if (notePages.length === 0) {
      new Notice("No pages with notes yet.");
      return;
    }
    const cur = this.currentLocation.page ?? 1;
    const target =
      dir > 0
        ? notePages.find((p) => p > cur) ?? notePages[0]
        : [...notePages].reverse().find((p) => p < cur) ??
          notePages[notePages.length - 1];
    void this.adapter?.goToLocation({ page: target });
  }

  private jumpRelativeBookmark(dir: -1 | 1): void {
    const bms = [...(this.sidecarDoc?.meta.bookmarks ?? [])].sort(
      (a, b) => (a.page ?? 0) - (b.page ?? 0)
    );
    if (bms.length === 0) {
      new Notice("No bookmarks in this book yet.");
      return;
    }
    const cur = this.currentLocation.page ?? 1;
    const target =
      dir > 0
        ? bms.find((b) => (b.page ?? 0) > cur) ?? bms[0]
        : [...bms].reverse().find((b) => (b.page ?? 0) < cur) ??
          bms[bms.length - 1];
    void this.jumpToDeepLink({ page: target.page, cfi: target.cfi });
  }

  private jumpRelativeTocChapter(dir: -1 | 1): void {
    const flat: TocEntry[] = [];
    const walk = (entries: TocEntry[]) => {
      for (const e of entries) {
        flat.push(e);
        if (e.children) walk(e.children);
      }
    };
    walk(this.tocEntries);
    if (flat.length === 0) return;

    if (this.format === "pdf") {
      const cur = this.currentLocation.page ?? 1;
      const withPages = flat.filter((t) => t.page !== undefined);
      if (withPages.length === 0) return;
      const target =
        dir > 0
          ? withPages.find((t) => t.page! > cur) ?? withPages[0]
          : [...withPages].reverse().find((t) => t.page! < cur) ??
            withPages[withPages.length - 1];
      void this.adapter?.goToLocation({ page: target.page });
    } else if (this.adapter) {
      const epub = this.adapter as EpubAdapter;
      if (dir > 0) void epub.nextSection();
      else void epub.prevSection();
    }
  }

  private async navigateHistoryBack(): Promise<void> {
    if (this.format === "pdf" && this.adapter) {
      await (this.adapter as PdfAdapter).historyBack();
    } else if (this.format === "epub" && this.adapter) {
      (this.adapter as EpubAdapter).historyBack();
    }
  }

  private async navigateHistoryForward(): Promise<void> {
    if (this.format === "pdf" && this.adapter) {
      await (this.adapter as PdfAdapter).historyForward();
    } else if (this.format === "epub" && this.adapter) {
      (this.adapter as EpubAdapter).historyForward();
    }
  }

  private scrollWithOverlapLine(deltaY: number): void {
    const h = this.viewportWrapEl.clientHeight;
    if (this.plugin.settings.showScrollOverlapLine) {
      const markerY = deltaY > 0 ? Math.max(24, h - 42) : 42;
      showOverlapContextLine(this.viewportWrapEl, markerY);
    }
    this.adapter?.scrollByDelta(deltaY);
  }

  private stepReadingRuler(deltaPx: number): void {
    const h = Math.max(200, this.viewportWrapEl.clientHeight);
    this.readingRulerY = Math.max(40, Math.min(h - 60, this.readingRulerY + deltaPx));
    this.readingRulerEl.style.top = `${this.readingRulerY}px`;
    if (this.readingRulerY > h - 90) {
      this.adapter?.scrollByDelta(70);
    } else if (this.readingRulerY < 70) {
      this.adapter?.scrollByDelta(-70);
    }
  }

  private stepParagraphSpotlight(dir: -1 | 1): void {
    const blocks = Array.from(
      this.viewportEl.querySelectorAll<HTMLElement>(".br-liquid-block")
    );
    if (blocks.length === 0) {
      this.adapter?.scrollByDelta(dir * 72);
      return;
    }
    blocks.forEach((b) => b.removeClass("is-spotlight"));
    this.activeSpotlightIdx = Math.max(
      0,
      Math.min(blocks.length - 1, this.activeSpotlightIdx + dir)
    );
    const active = blocks[this.activeSpotlightIdx];
    active.addClass("is-spotlight");
    active.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}
