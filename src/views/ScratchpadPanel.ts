import { App, Component, MarkdownRenderer, TFile, setIcon } from "obsidian";
import {
  BookAnchor,
  BookBookmark,
  BookReaderSettings,
  SidecarDocument,
  TocEntry,
} from "../types";

export interface ScratchpadPanelCallbacks {
  onSavePageNotes: (sectionKey: string, text: string, page?: number) => Promise<void>;
  onJumpToLocation: (target: { page?: number; cfi?: string; anchorId?: string }) => void;
  onEditAnchor: (anchor: BookAnchor) => void;
  onDeleteAnchor: (anchorId: string) => void;
  onCopyCitation: (anchor: BookAnchor) => void;
  onDeleteBookmark: (bookmark: BookBookmark) => void;
  onOpenSidecarFile: () => void;
  onExportStudyNotes: () => void;
  onReturnFocusToReader: () => void;
}

export class ScratchpadPanel extends Component {
  private app: App;
  private rootEl: HTMLElement;
  private getSettings: () => BookReaderSettings;
  private callbacks: ScratchpadPanelCallbacks;

  private activeTab: "notes" | "inspector" | "toc" = "notes";
  private isOpen = false;
  private isPinned = false;
  private isPreviewMode = false;

  private currentSectionKey = "Page 1";
  private currentPage: number | undefined = 1;
  private sidecarDoc: SidecarDocument | null = null;
  private sidecarPath = "";
  private tocEntries: TocEntry[] = [];

  private inspectorCategoryFilter = "all";
  private inspectorCommentsOnly = false;
  private inspectorSearch = "";

  private tabBarEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private textareaEl: HTMLTextAreaElement | null = null;
  private previewEl: HTMLElement | null = null;
  private suggestMenuEl: HTMLElement | null = null;
  private noteSaveTimer: number | null = null;

  // Mobile bottom sheet drag state
  private dragHandleEl!: HTMLElement;

  constructor(
    app: App,
    parentEl: HTMLElement,
    getSettings: () => BookReaderSettings,
    callbacks: ScratchpadPanelCallbacks
  ) {
    super();
    this.app = app;
    this.getSettings = getSettings;
    this.callbacks = callbacks;

    this.rootEl = parentEl.createDiv({ cls: "br-scratchpad-drawer" });
    this.buildShell();
  }

  private buildShell(): void {
    this.dragHandleEl = this.rootEl.createDiv({ cls: "br-sheet-handle" });
    this.dragHandleEl.createDiv({ cls: "br-sheet-pill" });
    this.bindBottomSheetDrag();

    const header = this.rootEl.createDiv({ cls: "br-drawer-header" });
    this.tabBarEl = header.createDiv({ cls: "br-drawer-tabs" });

    const tabs: Array<{ id: "notes" | "inspector" | "toc"; label: string }> = [
      { id: "notes", label: "Notes" },
      { id: "inspector", label: "Annotations" },
      { id: "toc", label: "TOC / Marks" },
    ];
    for (const t of tabs) {
      const btn = this.tabBarEl.createEl("button", {
        cls: "br-drawer-tab",
        text: t.label,
      });
      btn.dataset.tab = t.id;
      btn.addEventListener("click", () => {
        this.activeTab = t.id;
        this.renderBody();
      });
    }

    const headerActions = header.createDiv({ cls: "br-drawer-header-actions" });
    const openFileBtn = headerActions.createEl("button", {
      cls: "br-icon-btn",
      attr: { "aria-label": "Open .notes.md sidecar", title: "Open .notes.md sidecar" },
    });
    setIcon(openFileBtn, "file-text");
    openFileBtn.addEventListener("click", () => this.callbacks.onOpenSidecarFile());

    const closeBtn = headerActions.createEl("button", {
      cls: "br-icon-btn",
      attr: { "aria-label": "Close panel", title: "Close panel (Esc)" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.setOpen(false));

    this.bodyEl = this.rootEl.createDiv({ cls: "br-drawer-body" });
  }

  private bindBottomSheetDrag(): void {
    let startY = 0;
    let startHeight = 0;
    let dragging = false;

    this.dragHandleEl.addEventListener("pointerdown", (e) => {
      dragging = true;
      startY = e.clientY;
      startHeight = this.rootEl.getBoundingClientRect().height;
      this.dragHandleEl.setPointerCapture(e.pointerId);
    });

    this.dragHandleEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dy = startY - e.clientY;
      const nextH = Math.max(160, Math.min(window.innerHeight * 0.85, startHeight + dy));
      this.rootEl.style.setProperty("--br-sheet-height", `${nextH}px`);
    });

    this.dragHandleEl.addEventListener("pointerup", (e) => {
      if (!dragging) return;
      dragging = false;
      const dy = e.clientY - startY;
      if (dy > 90) {
        this.setOpen(false);
      }
    });
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.rootEl.classList.toggle("is-open", open);
    if (open) {
      this.renderBody();
    }
  }

  toggleOpen(): boolean {
    this.setOpen(!this.isOpen);
    return this.isOpen;
  }

  getIsOpen(): boolean {
    return this.isOpen;
  }

  focusEditor(): void {
    if (!this.isOpen) this.setOpen(true);
    this.activeTab = "notes";
    this.isPreviewMode = false;
    this.renderBody();
    window.setTimeout(() => {
      this.textareaEl?.focus();
    }, 20);
  }

  setData(params: {
    doc: SidecarDocument | null;
    sidecarPath: string;
    toc: TocEntry[];
  }): void {
    this.sidecarDoc = params.doc;
    this.sidecarPath = params.sidecarPath;
    this.tocEntries = params.toc;
    if (this.isOpen) this.renderBody();
  }

  setActiveLocation(sectionKey: string, page?: number): void {
    if (this.isPinned) return;
    if (this.currentSectionKey === sectionKey && this.currentPage === page) return;
    void this.flushPendingNoteSave();
    this.currentSectionKey = sectionKey;
    this.currentPage = page;
    if (this.isOpen && this.activeTab === "notes") {
      this.renderBody();
    }
  }

  async flushPendingNoteSave(): Promise<void> {
    if (this.noteSaveTimer !== null) {
      window.clearTimeout(this.noteSaveTimer);
      this.noteSaveTimer = null;
      if (this.textareaEl) {
        await this.callbacks.onSavePageNotes(
          this.currentSectionKey,
          this.textareaEl.value,
          this.currentPage
        );
      }
    }
  }

  private renderBody(): void {
    this.tabBarEl.querySelectorAll<HTMLElement>(".br-drawer-tab").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === this.activeTab);
    });

    this.bodyEl.empty();
    this.textareaEl = null;
    this.previewEl = null;

    if (this.activeTab === "notes") {
      this.renderNotesTab();
    } else if (this.activeTab === "inspector") {
      this.renderInspectorTab();
    } else {
      this.renderTocTab();
    }
  }

  private renderNotesTab(): void {
    const topBar = this.bodyEl.createDiv({ cls: "br-notes-topbar" });
    topBar.createSpan({
      cls: "br-notes-section-title",
      text: this.currentSectionKey,
    });

    const controls = topBar.createDiv({ cls: "br-notes-controls" });
    const pinBtn = controls.createEl("button", {
      cls: `br-chip-btn ${this.isPinned ? "is-active" : ""}`,
      text: this.isPinned ? "Pinned" : "Pin Note",
    });
    pinBtn.addEventListener("click", () => {
      this.isPinned = !this.isPinned;
      this.renderBody();
    });

    const previewBtn = controls.createEl("button", {
      cls: `br-chip-btn ${this.isPreviewMode ? "is-active" : ""}`,
      text: this.isPreviewMode ? "Edit" : "Preview",
    });
    previewBtn.addEventListener("click", async () => {
      await this.flushPendingNoteSave();
      this.isPreviewMode = !this.isPreviewMode;
      this.renderBody();
    });

    // Existing highlights for current page/section
    const anchors = Object.values(this.sidecarDoc?.meta.anchors ?? {}).filter((a) =>
      this.currentPage !== undefined
        ? a.page === this.currentPage
        : true
    );
    if (anchors.length > 0 && this.currentPage !== undefined) {
      const list = this.bodyEl.createDiv({ cls: "br-page-anchors-list" });
      for (const anchor of anchors) {
        this.renderAnchorCard(list, anchor);
      }
    }

    const sec = this.sidecarDoc?.sections.find(
      (s) => s.key === this.currentSectionKey
    );
    const notesText = sec?.notes ?? "";

    const editorLabel = this.bodyEl.createDiv({
      cls: "br-notes-editor-label",
      text: `Scratchpad — ${this.currentSectionKey}`,
    });
    void editorLabel;

    if (this.isPreviewMode) {
      this.previewEl = this.bodyEl.createDiv({ cls: "br-notes-preview markdown-rendered" });
      if (!notesText.trim()) {
        this.previewEl.createDiv({
          cls: "br-muted-text",
          text: "No notes for this page yet. Switch to Edit to write Markdown, [[wikilinks]], #tags, or $math$.",
        });
      } else {
        void MarkdownRenderer.render(
          this.app,
          notesText,
          this.previewEl,
          this.sidecarPath,
          this
        );
        this.previewEl.addEventListener("click", (e) => {
          const link = (e.target as HTMLElement).closest("a.internal-link");
          if (!link) return;
          e.preventDefault();
          const href = link.getAttribute("data-href") ?? link.getAttribute("href");
          if (href) {
            void this.app.workspace.openLinkText(href, this.sidecarPath);
          }
        });
        this.previewEl.addEventListener("mouseover", (e) => {
          const link = (e.target as HTMLElement).closest<HTMLElement>("a.internal-link");
          if (!link) return;
          const href = link.getAttribute("data-href") ?? link.getAttribute("href");
          if (!href) return;
          this.app.workspace.trigger("hover-link", {
            event: e,
            source: "benzaiten",
            hoverParent: this,
            targetEl: link,
            linktext: href,
            sourcePath: this.sidecarPath,
          });
        });
      }
      return;
    }

    const editorWrap = this.bodyEl.createDiv({ cls: "br-notes-editor-wrap" });
    this.textareaEl = editorWrap.createEl("textarea", {
      cls: "br-notes-textarea",
      attr: {
        placeholder: `Notes for ${this.currentSectionKey}... Supports [[wikilinks]], #tags, $math$, and checklists.`,
        rows: "10",
      },
    });
    this.textareaEl.value = notesText;

    this.suggestMenuEl = editorWrap.createDiv({ cls: "br-suggest-menu is-hidden" });

    this.textareaEl.addEventListener("input", () => {
      if (!this.textareaEl) return;
      this.updateInlineSuggestions(this.textareaEl);
      if (this.noteSaveTimer !== null) window.clearTimeout(this.noteSaveTimer);
      const val = this.textareaEl.value;
      const key = this.currentSectionKey;
      const page = this.currentPage;
      this.noteSaveTimer = window.setTimeout(() => {
        this.noteSaveTimer = null;
        void this.callbacks.onSavePageNotes(key, val, page);
      }, 900);
    });

    this.textareaEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (this.suggestMenuEl && !this.suggestMenuEl.hasClass("is-hidden")) {
          this.suggestMenuEl.addClass("is-hidden");
          return;
        }
        void this.flushPendingNoteSave();
        this.callbacks.onReturnFocusToReader();
      }
    });
  }

  private updateInlineSuggestions(textarea: HTMLTextAreaElement): void {
    if (!this.suggestMenuEl) return;
    const pos = textarea.selectionStart;
    const before = textarea.value.slice(0, pos);
    const wikiMatch = /\[\[([^\[\]\n]{1,40})$/.exec(before);
    const tagMatch = /(?:^|\s)#([A-Za-z0-9_/-]{1,30})$/.exec(before);

    if (wikiMatch) {
      const q = wikiMatch[1].toLowerCase();
      const files = this.app.vault
        .getMarkdownFiles()
        .filter((f) => f.basename.toLowerCase().includes(q))
        .slice(0, 6);
      if (files.length === 0) {
        this.suggestMenuEl.addClass("is-hidden");
        return;
      }
      this.suggestMenuEl.empty();
      this.suggestMenuEl.removeClass("is-hidden");
      for (const f of files) {
        const item = this.suggestMenuEl.createDiv({
          cls: "br-suggest-item",
          text: f.basename,
        });
        item.addEventListener("mousedown", (e) => {
          e.preventDefault();
          const prefix = textarea.value.slice(0, pos - wikiMatch[1].length);
          const suffix = textarea.value.slice(pos);
          textarea.value = `${prefix}${f.basename}]]${suffix}`;
          const nextPos = prefix.length + f.basename.length + 2;
          textarea.setSelectionRange(nextPos, nextPos);
          this.suggestMenuEl?.addClass("is-hidden");
          textarea.dispatchEvent(new Event("input"));
        });
      }
      return;
    }

    if (tagMatch) {
      const q = tagMatch[1].toLowerCase();
      const metadataCache = this.app.metadataCache as unknown as {
        getTags?: () => Record<string, number>;
      };
      const allTags = Object.keys(metadataCache.getTags?.() ?? {})
        .filter((t) => t.toLowerCase().includes(q))
        .slice(0, 6);
      if (allTags.length === 0) {
        this.suggestMenuEl.addClass("is-hidden");
        return;
      }
      this.suggestMenuEl.empty();
      this.suggestMenuEl.removeClass("is-hidden");
      for (const tag of allTags) {
        const item = this.suggestMenuEl.createDiv({
          cls: "br-suggest-item",
          text: tag,
        });
        item.addEventListener("mousedown", (e) => {
          e.preventDefault();
          const cleanTag = tag.replace(/^#/, "");
          const prefix = textarea.value.slice(0, pos - tagMatch[1].length);
          const suffix = textarea.value.slice(pos);
          textarea.value = `${prefix}${cleanTag} ${suffix}`;
          const nextPos = prefix.length + cleanTag.length + 1;
          textarea.setSelectionRange(nextPos, nextPos);
          this.suggestMenuEl?.addClass("is-hidden");
          textarea.dispatchEvent(new Event("input"));
        });
      }
      return;
    }

    this.suggestMenuEl.addClass("is-hidden");
  }

  private renderInspectorTab(): void {
    const settings = this.getSettings();
    const filterBar = this.bodyEl.createDiv({ cls: "br-inspector-filters" });

    const searchInput = filterBar.createEl("input", {
      type: "search",
      cls: "br-inspector-search",
      value: this.inspectorSearch,
      attr: { placeholder: "Filter highlights or comments..." },
    });
    searchInput.addEventListener("input", () => {
      this.inspectorSearch = searchInput.value;
      this.renderInspectorList(listEl);
    });

    const chips = filterBar.createDiv({ cls: "br-inspector-chips" });
    const allChip = chips.createEl("button", {
      cls: `br-chip-btn ${this.inspectorCategoryFilter === "all" ? "is-active" : ""}`,
      text: "All",
    });
    allChip.addEventListener("click", () => {
      this.inspectorCategoryFilter = "all";
      this.renderBody();
    });

    for (const cat of settings.highlightCategories) {
      const chip = chips.createEl("button", {
        cls: `br-chip-btn ${this.inspectorCategoryFilter === cat.id ? "is-active" : ""}`,
        text: cat.label,
      });
      chip.style.borderColor = cat.color;
      chip.addEventListener("click", () => {
        this.inspectorCategoryFilter = cat.id;
        this.renderBody();
      });
    }

    const commentToggle = chips.createEl("button", {
      cls: `br-chip-btn ${this.inspectorCommentsOnly ? "is-active" : ""}`,
      text: "Has Comment",
    });
    commentToggle.addEventListener("click", () => {
      this.inspectorCommentsOnly = !this.inspectorCommentsOnly;
      this.renderBody();
    });

    const exportRow = filterBar.createDiv({ cls: "br-inspector-export-row" });
    const exportBtn = exportRow.createEl("button", {
      cls: "br-chip-btn",
      text: "Export Study Note",
    });
    exportBtn.addEventListener("click", () => this.callbacks.onExportStudyNotes());

    const listEl = this.bodyEl.createDiv({ cls: "br-inspector-list" });
    this.renderInspectorList(listEl);
  }

  private renderInspectorList(listEl: HTMLElement): void {
    listEl.empty();
    const anchors = Object.values(this.sidecarDoc?.meta.anchors ?? {}).sort((a, b) => {
      if (a.page !== undefined && b.page !== undefined && a.page !== b.page) {
        return a.page - b.page;
      }
      return a.created.localeCompare(b.created);
    });

    const q = this.inspectorSearch.trim().toLowerCase();
    const filtered = anchors.filter((a) => {
      if (
        this.inspectorCategoryFilter !== "all" &&
        a.category !== this.inspectorCategoryFilter
      ) {
        return false;
      }
      if (this.inspectorCommentsOnly && !(a.comment && a.comment.trim())) {
        return false;
      }
      if (q) {
        const hay = `${a.selector?.exact ?? ""} ${a.comment ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      listEl.createDiv({
        cls: "br-muted-text",
        text: "No annotations match the current filter.",
      });
      return;
    }

    for (const anchor of filtered) {
      this.renderAnchorCard(listEl, anchor);
    }
  }

  private renderAnchorCard(parent: HTMLElement, anchor: BookAnchor): void {
    const settings = this.getSettings();
    const cat =
      settings.highlightCategories.find((c) => c.id === anchor.category) ??
      settings.highlightCategories[0];

    const card = parent.createDiv({ cls: "br-anchor-card" });
    card.style.borderLeftColor = cat.color;

    const top = card.createDiv({ cls: "br-anchor-card-top" });
    top.createSpan({ cls: "br-anchor-cat", text: cat.label });
    top.createSpan({
      cls: "br-anchor-loc",
      text: anchor.page !== undefined ? `Page ${anchor.page}` : "EPUB",
    });

    if (anchor.type === "snip") {
      card.createDiv({
        cls: "br-anchor-quote",
        text: anchor.imagePath ? `Snip: ${anchor.imagePath}` : "Area Snip",
      });
    } else if (anchor.selector?.exact) {
      const q = anchor.selector.exact.trim();
      card.createDiv({
        cls: "br-anchor-quote",
        text: q.length > 160 ? `${q.slice(0, 157)}...` : q,
      });
    }

    if (anchor.comment?.trim()) {
      card.createDiv({
        cls: "br-anchor-comment",
        text: anchor.comment.trim(),
      });
    }

    const actions = card.createDiv({ cls: "br-anchor-actions" });
    const jumpBtn = actions.createEl("button", { cls: "br-mini-btn", text: "Jump" });
    jumpBtn.addEventListener("click", () =>
      this.callbacks.onJumpToLocation({
        page: anchor.page,
        cfi: anchor.cfi,
        anchorId: anchor.id,
      })
    );

    const editBtn = actions.createEl("button", { cls: "br-mini-btn", text: "Edit" });
    editBtn.addEventListener("click", () => this.callbacks.onEditAnchor(anchor));

    const citeBtn = actions.createEl("button", { cls: "br-mini-btn", text: "Cite" });
    citeBtn.addEventListener("click", () => this.callbacks.onCopyCitation(anchor));

    const delBtn = actions.createEl("button", { cls: "br-mini-btn", text: "Del" });
    delBtn.addEventListener("click", () => this.callbacks.onDeleteAnchor(anchor.id));
  }

  private renderTocTab(): void {
    const bookmarks = this.sidecarDoc?.meta.bookmarks ?? [];
    if (bookmarks.length > 0) {
      this.bodyEl.createEl("h4", { text: "Bookmarks" });
      const bmList = this.bodyEl.createDiv({ cls: "br-toc-list" });
      for (const bm of bookmarks) {
        const row = bmList.createDiv({ cls: "br-toc-item" });
        const label = row.createSpan({
          cls: "br-toc-label",
          text: `${bm.label} ${bm.page ? `(p. ${bm.page})` : ""}`,
        });
        label.addEventListener("click", () =>
          this.callbacks.onJumpToLocation({ page: bm.page, cfi: bm.cfi })
        );
        const del = row.createEl("button", { cls: "br-mini-btn", text: "×" });
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          this.callbacks.onDeleteBookmark(bm);
        });
      }
    }

    this.bodyEl.createEl("h4", { text: "Table of Contents" });
    if (this.tocEntries.length === 0) {
      this.bodyEl.createDiv({
        cls: "br-muted-text",
        text: "No embedded table of contents found.",
      });
      return;
    }

    const list = this.bodyEl.createDiv({ cls: "br-toc-list" });
    const renderNodes = (entries: TocEntry[]) => {
      for (const entry of entries) {
        const row = list.createDiv({ cls: "br-toc-item" });
        row.style.paddingLeft = `${(entry.level - 1) * 14 + 6}px`;
        row.createSpan({ cls: "br-toc-label", text: entry.label });
        if (entry.page) {
          row.createSpan({ cls: "br-toc-page", text: String(entry.page) });
        }
        row.addEventListener("click", () =>
          this.callbacks.onJumpToLocation({ page: entry.page, cfi: entry.cfi })
        );
        if (entry.children) renderNodes(entry.children);
      }
    };
    renderNodes(this.tocEntries);
  }
}
