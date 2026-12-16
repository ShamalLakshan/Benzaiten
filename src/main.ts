import {
  MarkdownView,
  Notice,
  Plugin,
  TAbstractFile,
  TFile,
  WorkspaceLeaf,
} from "obsidian";
import {
  BOOK_EXTENSIONS,
  LIBRARY_VIEW_TYPE,
  PLUGIN_ID,
  READER_VIEW_TYPE,
} from "./constants";
import { CoverCache } from "./persistence/coverCache";
import { ReadingStateStore } from "./persistence/readingStateStore";
import { SidecarManager } from "./persistence/sidecarManager";
import { parseSidecarMarkdown } from "./persistence/sidecarParser";
import { BookReaderSettingTab } from "./settings/BookReaderSettingTab";
import { DEFAULT_SETTINGS } from "./settings/defaultSettings";
import { BookReaderSettings } from "./types";
import { applyWebViewPolyfills } from "./utils/polyfills";
import { BookReaderView, ReaderDeepLinkTarget } from "./views/BookReaderView";
import { LibraryView } from "./views/LibraryView";

export default class BookReaderPlugin extends Plugin {
  settings: BookReaderSettings = { ...DEFAULT_SETTINGS };
  stateStore!: ReadingStateStore;
  sidecarManager!: SidecarManager;
  coverCache!: CoverCache;

  private nativePdfBypassPaths = new Set<string>();

  async onload(): Promise<void> {
    applyWebViewPolyfills();
    await this.loadSettings();

    const pluginDir =
      this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${PLUGIN_ID}`;
    this.stateStore = new ReadingStateStore(this.app, pluginDir);
    this.sidecarManager = new SidecarManager(
      this.app,
      () => this.settings,
      this.stateStore
    );
    this.coverCache = new CoverCache();

    this.registerView(
      READER_VIEW_TYPE,
      (leaf) => new BookReaderView(leaf, this)
    );
    this.registerView(
      LIBRARY_VIEW_TYPE,
      (leaf) => new LibraryView(leaf, this)
    );

    if (this.settings.interceptEpubByDefault) {
      try {
        this.registerExtensions(["epub"], READER_VIEW_TYPE);
      } catch (err) {
        console.warn("[Benzaiten] Could not register .epub extension:", err);
      }
    }

    this.addRibbonIcon("library", "Open Benzaiten library", () => {
      void this.activateLibraryView();
    });

    this.addSettingTab(new BookReaderSettingTab(this.app, this));

    this.registerHoverLinkSource(PLUGIN_ID, {
      display: "Benzaiten",
      defaultMod: false,
    });

    this.registerCommands();
    this.registerWorkspaceHooks();
    this.registerDeepLinkHandlers();
  }

  onunload(): void {
    document.body.classList.remove("br-zen-active", "br-zen-faded");
    void this.stateStore?.flush();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<BookReaderSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(loaded ?? {}),
      highlightCategories:
        loaded?.highlightCategories && loaded.highlightCategories.length > 0
          ? loaded.highlightCategories
          : DEFAULT_SETTINGS.highlightCategories.map((c) => ({ ...c })),
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  markNativePdfBypass(filePath: string): void {
    this.nativePdfBypassPaths.add(filePath);
    window.setTimeout(() => this.nativePdfBypassPaths.delete(filePath), 3000);
  }

  async openBookInReader(
    file: TFile,
    target?: ReaderDeepLinkTarget,
    inSplitLeaf = false
  ): Promise<void> {
    // Reuse an existing leaf showing this book if already open
    const existingLeaf = this.app.workspace
      .getLeavesOfType(READER_VIEW_TYPE)
      .find((leaf) => {
        const view = leaf.view as BookReaderView;
        return view.file?.path === file.path;
      });

    if (existingLeaf) {
      this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
      if (target) {
        await (existingLeaf.view as BookReaderView).jumpToDeepLink(target);
      }
      return;
    }

    const leaf = inSplitLeaf
      ? this.app.workspace.getLeaf("split")
      : this.app.workspace.getLeaf(false);

    await leaf.setViewState({
      type: READER_VIEW_TYPE,
      active: true,
      state: {
        file: file.path,
        page: target?.page,
        cfi: target?.cfi,
        anchorId: target?.anchorId,
      },
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  async activateLibraryView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(LIBRARY_VIEW_TYPE)[0];
    if (existing) {
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.setViewState({
      type: LIBRARY_VIEW_TYPE,
      active: true,
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  async refreshOpenReaders(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(READER_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof BookReaderView) {
        await view.refreshErgonomics();
      }
    }
  }

  private getActiveBookReaderView(): BookReaderView | null {
    const active = this.app.workspace.getActiveViewOfType(BookReaderView);
    if (active) return active;
    const leaf = this.app.workspace.getLeavesOfType(READER_VIEW_TYPE)[0];
    return leaf ? (leaf.view as BookReaderView) : null;
  }

  private registerCommands(): void {
    this.addCommand({
      id: "open-library",
      name: "Open library",
      callback: () => void this.activateLibraryView(),
    });

    this.addCommand({
      id: "open-current-file",
      name: "Open current PDF/EPUB in Benzaiten",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok =
          file instanceof TFile &&
          BOOK_EXTENSIONS.includes(file.extension.toLowerCase() as "pdf" | "epub");
        if (ok && !checking) {
          void this.openBookInReader(file);
        }
        return ok;
      },
    });

    this.addCommand({
      id: "toggle-pdf-liquid-mode",
      name: "Toggle PDF fixed or liquid mode",
      checkCallback: (checking) => {
        const view = this.getActiveBookReaderView();
        if (view && !checking) {
          void view.toggleLiquidMode();
        }
        return Boolean(view);
      },
    });

    this.addCommand({
      id: "toggle-zen-mode",
      name: "Toggle reading zen mode",
      checkCallback: (checking) => {
        const view = this.getActiveBookReaderView();
        if (view && !checking) {
          view.toggleZenMode();
        }
        return Boolean(view);
      },
    });

    this.addCommand({
      id: "quick-jump-in-book",
      name: "Fuzzy quick-jump in current book",
      checkCallback: (checking) => {
        const view = this.getActiveBookReaderView();
        if (view && !checking) {
          view.openQuickJumpModal();
        }
        return Boolean(view);
      },
    });

    this.addCommand({
      id: "toggle-caret-selection-mode",
      name: "Toggle keyboard caret selection mode",
      checkCallback: (checking) => {
        const view = this.getActiveBookReaderView();
        if (view && !checking) {
          view.toggleCaretMode();
        }
        return Boolean(view);
      },
    });

    this.addCommand({
      id: "toggle-area-snip-mode",
      name: "Toggle rectangular area snip mode",
      checkCallback: (checking) => {
        const view = this.getActiveBookReaderView();
        if (view && !checking) {
          view.toggleSnipMode();
        }
        return Boolean(view);
      },
    });

    this.addCommand({
      id: "export-study-notes",
      name: "Export filtered highlights to study note",
      checkCallback: (checking) => {
        const view = this.getActiveBookReaderView();
        if (view && !checking) {
          view.openStudyExportModal();
        }
        return Boolean(view);
      },
    });
  }

  private registerWorkspaceHooks(): void {
    // Context menu for PDFs, EPUBs, and .notes.md sidecars
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile)) return;
        const ext = file.extension.toLowerCase();

        if (ext === "pdf" || ext === "epub") {
          menu.addItem((item) =>
            item
              .setTitle("Open in Benzaiten")
              .setIcon("book-open")
              .onClick(() => void this.openBookInReader(file))
          );

          if (ext === "pdf") {
            menu.addItem((item) =>
              item
                .setTitle("Open in Obsidian native PDF viewer")
                .setIcon("file-text")
                .onClick(async () => {
                  this.markNativePdfBypass(file.path);
                  const leaf = this.app.workspace.getLeaf(false);
                  await leaf.setViewState({
                    type: "pdf",
                    active: true,
                    state: { file: file.path },
                  });
                })
            );
          }
        } else if (this.sidecarManager.isSidecarFile(file)) {
          menu.addItem((item) =>
            item
              .setTitle("Open paired book in Benzaiten")
              .setIcon("book-open")
              .onClick(async () => {
                const book = await this.sidecarManager.resolveBookForSidecar(file);
                if (book) {
                  await this.openBookInReader(book, undefined, true);
                } else {
                  new Notice("Could not locate paired book file.");
                }
              })
          );
        }
      })
    );

    // Optional default PDF interception without colliding with registerExtensions
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (!leaf || !this.settings.interceptPdfByDefault) return;
        this.maybeInterceptPdfLeaf(leaf);
      })
    );

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        if (!this.settings.interceptPdfByDefault) return;
        for (const leaf of this.app.workspace.getLeavesOfType("pdf")) {
          this.maybeInterceptPdfLeaf(leaf);
        }
      })
    );

    // Keep state index & sidecars synced across renames/deletes
    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        void this.sidecarManager.handleVaultRename(file, oldPath);
      })
    );

    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        if (file instanceof TFile) {
          this.stateStore.removePath(file.path);
        }
      })
    );
  }

  private maybeInterceptPdfLeaf(leaf: WorkspaceLeaf): void {
    if (leaf.view.getViewType() !== "pdf") return;
    const file = (leaf.view as unknown as { file?: TFile }).file;
    if (!(file instanceof TFile) || file.extension.toLowerCase() !== "pdf") {
      return;
    }
    if (this.nativePdfBypassPaths.has(file.path)) return;

    void leaf.setViewState({
      type: READER_VIEW_TYPE,
      active: true,
      state: { file: file.path },
    });
  }

  private registerDeepLinkHandlers(): void {
    // obsidian://benzaiten?file=...&page=...&cfi=...&anchor=...
    this.registerObsidianProtocolHandler(PLUGIN_ID, async (params) => {
      const filePath = params.file;
      if (!filePath) return;
      const abstract = this.app.vault.getAbstractFileByPath(filePath);
      if (!(abstract instanceof TFile)) {
        new Notice(`Book not found: ${filePath}`);
        return;
      }
      const pageNum = params.page ? parseInt(params.page, 10) : undefined;
      await this.openBookInReader(abstract, {
        page: pageNum && !Number.isNaN(pageNum) ? pageNum : undefined,
        cfi: params.cfi || undefined,
        anchorId: params.anchor || undefined,
      });
    });

    // Bidirectional Deep Linking: clicking ## Page N or ^hl-... inside .notes.md opens book at exact location
    this.registerDomEvent(document, "click", (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!mdView?.file || !this.sidecarManager.isSidecarFile(mdView.file)) {
        return;
      }
      if (!mdView.contentEl.contains(target)) return;

      const textContext = target.closest(".HyperMD-header-2, h2, .callout, .cm-callout, blockquote, p")?.textContent ?? "";
      const anchorMatch = /\^((?:hl|snip)-[A-Za-z0-9_-]+)/.exec(textContext);
      const pageMatch = /(?:^|\s)Page\s+(\d+)\b/i.exec(textContext);

      if (!anchorMatch && !pageMatch) return;
      // Only trigger bidirectional jump on Alt+Click in editor or direct click on callout title / heading in reading mode
      const inReadingMode = mdView.getMode() === "preview";
      const clickedHeadingOrCalloutTitle = Boolean(
        target.closest("h2, .callout-title, .cm-blockid")
      );
      if (!e.altKey && !(inReadingMode && clickedHeadingOrCalloutTitle)) {
        return;
      }

      e.preventDefault();
      void this.jumpFromSidecarContext(
        mdView.file,
        anchorMatch?.[1],
        pageMatch ? Number(pageMatch[1]) : undefined
      );
    });

    // Hover Preview support for anchor references inside notes
    this.registerDomEvent(document, "mouseover", (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const link = target.closest<HTMLElement>("a.internal-link");
      if (!link) return;
      const href = link.getAttribute("data-href") ?? "";
      if (!href.includes("#^hl-") && !href.includes("#^snip-")) return;

      const activeFile = this.app.workspace.getActiveFile();
      this.app.workspace.trigger("hover-link", {
        event: e,
        source: PLUGIN_ID,
        hoverParent: this,
        targetEl: link,
        linktext: href,
        sourcePath: activeFile?.path ?? "",
      });
    });
  }

  private async jumpFromSidecarContext(
    sidecarFile: TFile,
    anchorId?: string,
    pageFromHeading?: number
  ): Promise<void> {
    const bookFile = await this.sidecarManager.resolveBookForSidecar(sidecarFile);
    if (!bookFile) {
      new Notice("Could not locate paired book for this notes file.");
      return;
    }

    let page = pageFromHeading;
    let cfi: string | undefined;

    if (anchorId) {
      const raw = await this.app.vault.read(sidecarFile);
      const parsed = parseSidecarMarkdown(raw);
      const anchor = parsed.document.meta.anchors[anchorId];
      if (anchor) {
        page = anchor.page ?? page;
        cfi = anchor.cfi;
      }
    }

    await this.openBookInReader(
      bookFile,
      { page, cfi, anchorId },
      true
    );
  }
}
