import { ItemView, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { BOOK_EXTENSIONS, LIBRARY_VIEW_TYPE } from "../constants";
import type BookReaderPlugin from "../main";
import { BookFormat, ReadingStateEntry, ReadingStatus } from "../types";

type SortKey = "lastOpened" | "title" | "progress" | "annotations";

export class LibraryView extends ItemView {
  private plugin: BookReaderPlugin;
  private searchQuery = "";
  private formatFilter: "all" | BookFormat = "all";
  private statusFilter: "all" | ReadingStatus = "all";
  private sortKey: SortKey = "lastOpened";

  private rootEl!: HTMLElement;
  private contentAreaEl!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, plugin: BookReaderPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return LIBRARY_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Book Library";
  }

  getIcon(): string {
    return "library";
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("br-library-view");
    this.rootEl = this.contentEl.createDiv({ cls: "br-library-root" });

    this.buildHeader();
    this.contentAreaEl = this.rootEl.createDiv({ cls: "br-library-body" });

    await this.plugin.stateStore.load();
    await this.renderLibrary();

    this.registerEvent(
      this.app.vault.on("create", () => void this.renderLibrary())
    );
    this.registerEvent(
      this.app.vault.on("delete", () => void this.renderLibrary())
    );
    this.registerEvent(
      this.app.vault.on("rename", () => void this.renderLibrary())
    );
  }

  private buildHeader(): void {
    const header = this.rootEl.createDiv({ cls: "br-library-header" });
    const titleRow = header.createDiv({ cls: "br-library-title-row" });
    titleRow.createEl("h2", { text: "Benzaiten library" });

    const refreshBtn = titleRow.createEl("button", {
      cls: "br-icon-btn",
      attr: { "aria-label": "Refresh library", title: "Refresh library" },
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", () => void this.renderLibrary());

    const controls = header.createDiv({ cls: "br-library-controls" });
    const search = controls.createEl("input", {
      type: "search",
      cls: "br-library-search",
      value: this.searchQuery,
      attr: { placeholder: "Search books by title, author, or folder..." },
    });
    search.addEventListener("input", () => {
      this.searchQuery = search.value;
      void this.renderLibrary();
    });

    const formatSel = controls.createEl("select", { cls: "br-library-select" });
    for (const [val, lbl] of [
      ["all", "All Formats"],
      ["pdf", "PDF"],
      ["epub", "EPUB"],
    ] as const) {
      formatSel.createEl("option", { value: val, text: lbl });
    }
    formatSel.value = this.formatFilter;
    formatSel.addEventListener("change", () => {
      this.formatFilter = formatSel.value as "all" | BookFormat;
      void this.renderLibrary();
    });

    const statusSel = controls.createEl("select", { cls: "br-library-select" });
    for (const [val, lbl] of [
      ["all", "All Statuses"],
      ["reading", "Reading"],
      ["unread", "Unread"],
      ["paused", "Paused"],
      ["finished", "Finished"],
      ["reference", "Reference"],
    ] as const) {
      statusSel.createEl("option", { value: val, text: lbl });
    }
    statusSel.value = this.statusFilter;
    statusSel.addEventListener("change", () => {
      this.statusFilter = statusSel.value as "all" | ReadingStatus;
      void this.renderLibrary();
    });

    const sortSel = controls.createEl("select", { cls: "br-library-select" });
    for (const [val, lbl] of [
      ["lastOpened", "Sort: Last Opened"],
      ["title", "Sort: Title"],
      ["progress", "Sort: Progress %"],
      ["annotations", "Sort: Annotations"],
    ] as const) {
      sortSel.createEl("option", { value: val, text: lbl });
    }
    sortSel.value = this.sortKey;
    sortSel.addEventListener("change", () => {
      this.sortKey = sortSel.value as SortKey;
      void this.renderLibrary();
    });
  }

  private getFilteredBooks(): Array<{
    file: TFile;
    format: BookFormat;
    state: ReadingStateEntry | null;
  }> {
    const s = this.plugin.settings;
    const include = s.libraryIncludeFolders
      .map((f) => f.trim().replace(/^\/|\/$/g, ""))
      .filter(Boolean);
    const exclude = s.libraryExcludeFolders
      .map((f) => f.trim().replace(/^\/|\/$/g, ""))
      .filter(Boolean);

    const files = this.app.vault.getFiles().filter((f) => {
      const ext = f.extension.toLowerCase();
      if (!BOOK_EXTENSIONS.includes(ext as BookFormat)) return false;
      if (include.length > 0 && !include.some((inc) => f.path.startsWith(inc))) {
        return false;
      }
      if (exclude.some((exc) => f.path.startsWith(exc))) {
        return false;
      }
      return true;
    });

    const q = this.searchQuery.trim().toLowerCase();
    const mapped = files.map((file) => {
      const format = file.extension.toLowerCase() as BookFormat;
      const state = this.plugin.stateStore.getEntry(file.path);
      return { file, format, state };
    });

    const filtered = mapped.filter(({ file, format, state }) => {
      if (this.formatFilter !== "all" && format !== this.formatFilter) {
        return false;
      }
      const status = state?.readingStatus ?? "unread";
      if (this.statusFilter !== "all" && status !== this.statusFilter) {
        return false;
      }
      if (q) {
        const hay = `${file.basename} ${file.path} ${state?.title ?? ""} ${
          state?.author ?? ""
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      switch (this.sortKey) {
        case "title":
          return (a.state?.title || a.file.basename).localeCompare(
            b.state?.title || b.file.basename
          );
        case "progress":
          return (b.state?.progressPercent ?? 0) - (a.state?.progressPercent ?? 0);
        case "annotations":
          return (b.state?.annotationCount ?? 0) - (a.state?.annotationCount ?? 0);
        case "lastOpened":
        default: {
          const at = a.state ? Date.parse(a.state.lastOpened) || 0 : 0;
          const bt = b.state ? Date.parse(b.state.lastOpened) || 0 : 0;
          if (bt !== at) return bt - at;
          return a.file.basename.localeCompare(b.file.basename);
        }
      }
    });

    return filtered;
  }

  async renderLibrary(): Promise<void> {
    if (!this.contentAreaEl) return;
    this.contentAreaEl.empty();

    const items = this.getFilteredBooks();

    // Pinned "Continue Reading" shelf
    const recent = items
      .filter((x) => x.state && x.state.readingStatus !== "finished")
      .sort((a, b) => {
        const at = Date.parse(a.state?.lastOpened ?? "") || 0;
        const bt = Date.parse(b.state?.lastOpened ?? "") || 0;
        return bt - at;
      })
      .slice(0, 6);

    if (recent.length > 0 && !this.searchQuery.trim() && this.statusFilter === "all") {
      const shelfSec = this.contentAreaEl.createDiv({ cls: "br-shelf-section" });
      shelfSec.createEl("h3", { text: "Continue Reading" });
      const shelfGrid = shelfSec.createDiv({ cls: "br-continue-shelf" });
      for (const item of recent) {
        this.renderBookCard(shelfGrid, item.file, item.format, item.state, true);
      }
    }

    const allSec = this.contentAreaEl.createDiv({ cls: "br-all-books-section" });
    allSec.createEl("h3", { text: `All Books (${items.length})` });

    if (items.length === 0) {
      allSec.createDiv({
        cls: "br-muted-text",
        text: "No PDF or EPUB files found matching current filters.",
      });
      return;
    }

    const grid = allSec.createDiv({ cls: "br-books-grid" });
    for (const item of items) {
      this.renderBookCard(grid, item.file, item.format, item.state, false);
    }
  }

  private renderBookCard(
    parent: HTMLElement,
    file: TFile,
    format: BookFormat,
    state: ReadingStateEntry | null,
    isShelfCard: boolean
  ): void {
    const card = parent.createDiv({
      cls: isShelfCard ? "br-book-card br-shelf-card" : "br-book-card",
    });

    const coverEl = card.createDiv({ cls: "br-book-cover" });
    const placeholder = coverEl.createDiv({
      cls: "br-book-cover-placeholder",
      text: format.toUpperCase(),
    });
    void this.loadCoverInto(file, format, coverEl, placeholder);

    const meta = card.createDiv({ cls: "br-book-meta" });
    const title = state?.title || file.basename.replace(/_/g, " ");
    meta.createDiv({ cls: "br-book-title", text: title });

    if (state?.author) {
      meta.createDiv({ cls: "br-book-author", text: state.author });
    } else {
      meta.createDiv({
        cls: "br-book-author",
        text: file.parent?.path && file.parent.path !== "/" ? file.parent.path : "Vault root",
      });
    }

    const pct = state?.progressPercent ?? 0;
    const progressBar = meta.createDiv({ cls: "br-book-progress-track" });
    const progressFill = progressBar.createDiv({ cls: "br-book-progress-fill" });
    progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;

    const statsRow = meta.createDiv({ cls: "br-book-stats" });
    const locLabel =
      format === "pdf" && state?.totalPages
        ? `Page ${state.lastPage ?? 1} / ${state.totalPages} · ${pct.toFixed(0)}%`
        : state
        ? `${pct.toFixed(0)}%`
        : "Unread";
    statsRow.createSpan({ text: locLabel });

    if (state?.annotationCount) {
      statsRow.createSpan({
        cls: "br-book-note-badge",
        text: `${state.annotationCount} notes`,
      });
    }

    if (state?.lastOpened) {
      const d = new Date(state.lastOpened);
      if (!Number.isNaN(d.getTime())) {
        meta.createDiv({
          cls: "br-book-last-opened",
          text: `Opened ${d.toLocaleDateString()}`,
        });
      }
    }

    const actions = meta.createDiv({ cls: "br-book-card-actions" });
    const statusSel = actions.createEl("select", { cls: "br-status-mini-select" });
    for (const st of [
      "unread",
      "reading",
      "paused",
      "finished",
      "reference",
    ] as const) {
      statusSel.createEl("option", { value: st, text: st });
    }
    statusSel.value = state?.readingStatus ?? "unread";
    statusSel.addEventListener("click", (e) => e.stopPropagation());
    statusSel.addEventListener("change", () => {
      const nextStatus = statusSel.value as ReadingStatus;
      const updated: ReadingStateEntry = state
        ? { ...state, readingStatus: nextStatus }
        : {
            filePath: file.path,
            format,
            title,
            author: "",
            readingStatus: nextStatus,
            lastPage: format === "pdf" ? 1 : null,
            totalPages: null,
            lastCfi: null,
            lastScrollRatio: 0,
            progressPercent: 0,
            viewMode: format === "pdf" ? "fixed" : "liquid",
            layoutMode: this.plugin.settings.defaultLayoutMode,
            fitMode: this.plugin.settings.defaultFitMode,
            zoomLevel: 1,
            cropBox: null,
            autoCrop: this.plugin.settings.autoCropByDefault,
            columnOverride: "auto",
            contentHash: "",
            totalReadingMinutes: 0,
            lastOpened: new Date().toISOString(),
            annotationCount: 0,
          };
      this.plugin.stateStore.upsertEntry(updated, true);
      void this.renderLibrary();
    });

    if (state?.sidecarPath) {
      const notesBtn = actions.createEl("button", {
        cls: "br-mini-btn",
        text: "Notes",
      });
      notesBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sc = this.app.vault.getAbstractFileByPath(state.sidecarPath!);
        if (sc instanceof TFile) {
          void this.app.workspace.getLeaf("split").openFile(sc);
        }
      });
    }

    card.addEventListener("click", () => {
      void this.plugin.openBookInReader(file);
    });
  }

  private async loadCoverInto(
    file: TFile,
    format: BookFormat,
    coverEl: HTMLElement,
    placeholder: HTMLElement
  ): Promise<void> {
    const cacheKey = `${file.path}:${file.stat.mtime}:${file.stat.size}`;
    let dataUrl = await this.plugin.coverCache.getCover(cacheKey);

    if (!dataUrl) {
      try {
        const buf = await this.app.vault.readBinary(file);
        if (format === "pdf") {
          const { PdfAdapter } = await import("../adapters/PdfAdapter");
          dataUrl = await PdfAdapter.renderCoverThumbnail(buf, 220);
        } else {
          const { EpubAdapter } = await import("../adapters/EpubAdapter");
          dataUrl = await EpubAdapter.extractCoverThumbnail(buf, file.name);
        }
        if (dataUrl) {
          await this.plugin.coverCache.setCover(cacheKey, dataUrl);
        }
      } catch {
        dataUrl = null;
      }
    }

    if (dataUrl && coverEl.isConnected) {
      placeholder.remove();
      coverEl.createEl("img", {
        cls: "br-book-cover-img",
        attr: { src: dataUrl, alt: file.basename },
      });
    }
  }
}
