import { App, FuzzySuggestModal, Modal, Notice, Setting, TFile } from "obsidian";
import { exportFilteredHighlightsMarkdown } from "../export/citationFormatter";
import {
  BookAnchor,
  BookBookmark,
  BookReaderSettings,
  CropBoxPair,
  HighlightCategory,
  TocEntry,
} from "../types";

export interface QuickJumpItem {
  kind: "toc" | "highlight" | "bookmark" | "page";
  label: string;
  sublabel?: string;
  page?: number;
  cfi?: string;
  anchorId?: string;
}

export class BookQuickJumpModal extends FuzzySuggestModal<QuickJumpItem> {
  private items: QuickJumpItem[];
  private onChoose: (item: QuickJumpItem) => void;

  constructor(
    app: App,
    items: QuickJumpItem[],
    onChoose: (item: QuickJumpItem) => void,
    placeholder = "Jump to chapter, highlight, comment, bookmark, or page..."
  ) {
    super(app);
    this.items = items;
    this.onChoose = onChoose;
    this.setPlaceholder(placeholder);
  }

  getItems(): QuickJumpItem[] {
    return this.items;
  }

  getItemText(item: QuickJumpItem): string {
    return `${item.kind} ${item.label} ${item.sublabel ?? ""} ${
      item.page ? `page ${item.page}` : ""
    }`;
  }

  renderSuggestion(match: { item: QuickJumpItem }, el: HTMLElement): void {
    const { item } = match;
    const row = el.createDiv({ cls: "br-qj-row" });
    row.createSpan({
      cls: `br-qj-badge br-qj-${item.kind}`,
      text: item.kind.toUpperCase(),
    });
    const textCol = row.createDiv({ cls: "br-qj-text" });
    textCol.createDiv({ cls: "br-qj-title", text: item.label });
    if (item.sublabel) {
      textCol.createDiv({ cls: "br-qj-sub", text: item.sublabel });
    }
  }

  onChooseItem(item: QuickJumpItem): void {
    this.onChoose(item);
  }
}

export function buildQuickJumpItems(params: {
  toc: TocEntry[];
  anchors: BookAnchor[];
  bookmarks: BookBookmark[];
  totalPages?: number;
}): QuickJumpItem[] {
  const items: QuickJumpItem[] = [];

  const flattenToc = (entries: TocEntry[]) => {
    for (const t of entries) {
      const indent = "  ".repeat(Math.max(0, t.level - 1));
      items.push({
        kind: "toc",
        label: `${indent}${t.label}`,
        sublabel: t.page ? `Page ${t.page}` : undefined,
        page: t.page,
        cfi: t.cfi,
      });
      if (t.children) flattenToc(t.children);
    }
  };
  flattenToc(params.toc);

  for (const bm of params.bookmarks) {
    items.push({
      kind: "bookmark",
      label: bm.label,
      sublabel: bm.page ? `Page ${bm.page}` : "Bookmark",
      page: bm.page,
      cfi: bm.cfi,
    });
  }

  for (const anchor of params.anchors) {
    const quote = anchor.selector?.exact?.trim() || "(Area Snip)";
    const preview = quote.length > 80 ? `${quote.slice(0, 77)}...` : quote;
    items.push({
      kind: "highlight",
      label: preview,
      sublabel: [
        anchor.page ? `Page ${anchor.page}` : "EPUB",
        anchor.comment ? `Note: ${anchor.comment.slice(0, 50)}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      page: anchor.page,
      cfi: anchor.cfi,
      anchorId: anchor.id,
    });
  }

  if (params.totalPages && params.totalPages > 0) {
    for (let p = 1; p <= params.totalPages; p++) {
      items.push({
        kind: "page",
        label: `Page ${p}`,
        page: p,
      });
    }
  }

  return items;
}

export class GoToPageModal extends Modal {
  private totalPages: number;
  private currentPage: number;
  private onSubmit: (page: number) => void;

  constructor(
    app: App,
    currentPage: number,
    totalPages: number,
    onSubmit: (page: number) => void
  ) {
    super(app);
    this.currentPage = currentPage;
    this.totalPages = totalPages;
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Go to Page" });

    let val = String(this.currentPage);
    const input = contentEl.createEl("input", {
      type: "number",
      cls: "br-modal-input",
      value: val,
      attr: { min: "1", max: String(this.totalPages) },
    });
    input.addEventListener("input", () => {
      val = input.value;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.commit(val);
      }
    });

    const footer = contentEl.createDiv({ cls: "br-modal-actions" });
    footer.createSpan({
      cls: "br-muted-text",
      text: `1 – ${this.totalPages}`,
    });
    const btn = footer.createEl("button", { cls: "mod-cta", text: "Jump" });
    btn.addEventListener("click", () => this.commit(val));

    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 10);
  }

  private commit(raw: string): void {
    const num = parseInt(raw, 10);
    if (!Number.isNaN(num) && num >= 1 && num <= this.totalPages) {
      this.close();
      this.onSubmit(num);
    } else {
      new Notice(`Enter a page between 1 and ${this.totalPages}.`);
    }
  }
}

export class BookmarkPromptModal extends Modal {
  private defaultLabel: string;
  private onSubmit: (label: string) => void;

  constructor(app: App, defaultLabel: string, onSubmit: (label: string) => void) {
    super(app);
    this.defaultLabel = defaultLabel;
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Add Bookmark" });

    let label = this.defaultLabel;
    const input = contentEl.createEl("input", {
      type: "text",
      cls: "br-modal-input",
      value: label,
      attr: { placeholder: "Bookmark label..." },
    });
    input.addEventListener("input", () => {
      label = input.value;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.close();
        this.onSubmit(label.trim() || this.defaultLabel);
      }
    });

    const footer = contentEl.createDiv({ cls: "br-modal-actions" });
    const btn = footer.createEl("button", { cls: "mod-cta", text: "Save Bookmark" });
    btn.addEventListener("click", () => {
      this.close();
      this.onSubmit(label.trim() || this.defaultLabel);
    });

    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 10);
  }
}

export class AnchorEditorModal extends Modal {
  private anchor: BookAnchor;
  private categories: HighlightCategory[];
  private callbacks: {
    onSave: (category: string, comment: string) => void;
    onDelete: () => void;
    onCopyCitation: () => void;
  };

  constructor(
    app: App,
    anchor: BookAnchor,
    categories: HighlightCategory[],
    callbacks: {
      onSave: (category: string, comment: string) => void;
      onDelete: () => void;
      onCopyCitation: () => void;
    }
  ) {
    super(app);
    this.anchor = anchor;
    this.categories = categories;
    this.callbacks = callbacks;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", {
      text: this.anchor.type === "snip" ? "Edit Area Snip" : "Edit Highlight & Comment",
    });

    if (this.anchor.selector?.exact) {
      contentEl.createEl("blockquote", {
        cls: "br-modal-quote",
        text: this.anchor.selector.exact,
      });
    }

    let selectedCat = this.anchor.category;
    let commentText = this.anchor.comment ?? "";

    const swatchRow = contentEl.createDiv({ cls: "br-modal-swatches" });
    for (const cat of this.categories) {
      const btn = swatchRow.createEl("button", {
        cls: "br-swatch-chip",
        text: `${cat.slot}. ${cat.label}`,
      });
      btn.style.borderColor = cat.color;
      btn.classList.toggle("is-active", cat.id === selectedCat);
      btn.addEventListener("click", () => {
        selectedCat = cat.id;
        swatchRow
          .querySelectorAll(".br-swatch-chip")
          .forEach((b) => b.classList.remove("is-active"));
        btn.addClass("is-active");
      });
    }

    const textarea = contentEl.createEl("textarea", {
      cls: "br-modal-textarea",
      attr: { rows: "4", placeholder: "Add comment, [[wikilink]], or question..." },
    });
    textarea.value = commentText;
    textarea.addEventListener("input", () => {
      commentText = textarea.value;
    });
    textarea.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        this.close();
        this.callbacks.onSave(selectedCat, commentText);
      }
    });

    const footer = contentEl.createDiv({ cls: "br-modal-actions" });
    const delBtn = footer.createEl("button", {
      cls: "mod-warning",
      text: "Delete",
    });
    delBtn.addEventListener("click", () => {
      this.close();
      this.callbacks.onDelete();
    });

    const copyBtn = footer.createEl("button", { text: "Copy Citation" });
    copyBtn.addEventListener("click", () => {
      this.callbacks.onCopyCitation();
    });

    const saveBtn = footer.createEl("button", {
      cls: "mod-cta",
      text: "Save",
    });
    saveBtn.addEventListener("click", () => {
      this.close();
      this.callbacks.onSave(selectedCat, commentText);
    });

    window.setTimeout(() => textarea.focus(), 10);
  }
}

export class StudyExportModal extends Modal {
  private params: {
    title: string;
    author: string;
    bookFile: TFile;
    sidecarFileName: string;
    anchors: BookAnchor[];
    settings: BookReaderSettings;
    totalPages?: number;
  };

  constructor(
    app: App,
    params: {
      title: string;
      author: string;
      bookFile: TFile;
      sidecarFileName: string;
      anchors: BookAnchor[];
      settings: BookReaderSettings;
      totalPages?: number;
    }
  ) {
    super(app);
    this.params = params;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Export Study Notes" });

    const selectedCats = new Set<string>(
      this.params.settings.highlightCategories.map((c) => c.id)
    );
    let pageStart = 1;
    let pageEnd = this.params.totalPages ?? 9999;
    let onlyWithComments = false;
    const defaultFolder = this.params.bookFile.parent?.path
      ? `${this.params.bookFile.parent.path}/`
      : "";
    let destPath = `${defaultFolder}${this.params.bookFile.basename} - Study Summary.md`;

    const catWrap = contentEl.createDiv({ cls: "br-export-cats" });
    for (const cat of this.params.settings.highlightCategories) {
      const label = catWrap.createEl("label", { cls: "br-export-cat-check" });
      const cb = label.createEl("input", { type: "checkbox" });
      cb.checked = true;
      cb.addEventListener("change", () => {
        if (cb.checked) selectedCats.add(cat.id);
        else selectedCats.delete(cat.id);
      });
      label.createSpan({ text: cat.label });
    }

    if (this.params.totalPages) {
      new Setting(contentEl)
        .setName("Page Range")
        .addText((t) =>
          t.setValue(String(pageStart)).onChange((v) => {
            const n = parseInt(v, 10);
            if (!Number.isNaN(n)) pageStart = n;
          })
        )
        .addText((t) =>
          t.setValue(String(pageEnd)).onChange((v) => {
            const n = parseInt(v, 10);
            if (!Number.isNaN(n)) pageEnd = n;
          })
        );
    }

    new Setting(contentEl)
      .setName("Only include annotations with comments")
      .addToggle((t) =>
        t.setValue(onlyWithComments).onChange((v) => {
          onlyWithComments = v;
        })
      );

    new Setting(contentEl)
      .setName("Output Note Path")
      .addText((t) =>
        t.setValue(destPath).onChange((v) => {
          destPath = v.trim();
        })
      );

    const footer = contentEl.createDiv({ cls: "br-modal-actions" });
    const exportBtn = footer.createEl("button", {
      cls: "mod-cta",
      text: "Create Study Note",
    });
    exportBtn.addEventListener("click", async () => {
      if (!destPath.endsWith(".md")) destPath += ".md";
      const content = exportFilteredHighlightsMarkdown({
        title: this.params.title,
        author: this.params.author,
        sourceFilePath: this.params.bookFile.path,
        sidecarFileName: this.params.sidecarFileName,
        anchors: this.params.anchors,
        categories: this.params.settings.highlightCategories,
        template: this.params.settings.exportTemplate,
        selectedCategoryIds: selectedCats,
        pageStart,
        pageEnd,
        onlyWithComments,
      });

      const existing = this.app.vault.getAbstractFileByPath(destPath);
      let outFile: TFile;
      if (existing instanceof TFile) {
        await this.app.vault.modify(existing, content);
        outFile = existing;
      } else {
        outFile = await this.app.vault.create(destPath, content);
      }

      this.close();
      new Notice(`Exported study notes to ${outFile.path}`);
      await this.app.workspace.getLeaf("split").openFile(outFile);
    });
  }
}

export class CropAdjustModal extends Modal {
  private crop: CropBoxPair;
  private autoCrop: boolean;
  private onApply: (crop: CropBoxPair | null, autoCrop: boolean) => void;

  constructor(
    app: App,
    currentCrop: CropBoxPair | null,
    autoCrop: boolean,
    onApply: (crop: CropBoxPair | null, autoCrop: boolean) => void
  ) {
    super(app);
    this.crop = currentCrop
      ? {
          odd: [...currentCrop.odd],
          even: [...currentCrop.even],
        }
      : {
          odd: [0.06, 0.06, 0.94, 0.94],
          even: [0.06, 0.06, 0.94, 0.94],
        };
    this.autoCrop = autoCrop;
    this.onApply = onApply;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "PDF Margin Crop Box (Odd / Even)" });

    new Setting(contentEl)
      .setName("Automatic Ink-Bounds Cropping")
      .setDesc("Automatically trim margins when no manual crop override is set.")
      .addToggle((t) =>
        t.setValue(this.autoCrop).onChange((v) => {
          this.autoCrop = v;
        })
      );

    const addBoxControls = (label: string, box: [number, number, number, number]) => {
      contentEl.createEl("h4", { text: label });
      const labels = ["Left (0..0.45)", "Top (0..0.45)", "Right (0.55..1)", "Bottom (0.55..1)"];
      labels.forEach((lbl, idx) => {
        new Setting(contentEl).setName(lbl).addSlider((s) =>
          s
            .setLimits(idx < 2 ? 0 : 0.55, idx < 2 ? 0.45 : 1, 0.01)
            .setValue(box[idx])
            .setDynamicTooltip()
            .onChange((v) => {
              box[idx] = Number(v.toFixed(2));
            })
        );
      });
    };

    addBoxControls("Odd Pages", this.crop.odd);
    addBoxControls("Even Pages", this.crop.even);

    const footer = contentEl.createDiv({ cls: "br-modal-actions" });
    const resetBtn = footer.createEl("button", { text: "Reset / Auto" });
    resetBtn.addEventListener("click", () => {
      this.close();
      this.onApply(null, true);
    });

    const applyBtn = footer.createEl("button", { cls: "mod-cta", text: "Apply Crop" });
    applyBtn.addEventListener("click", () => {
      this.close();
      this.onApply(this.crop, false);
    });
  }
}

export class ImageLightboxModal extends Modal {
  private url: string;
  private caption: string;

  constructor(app: App, url: string, caption: string) {
    super(app);
    this.url = url;
    this.caption = caption;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("br-lightbox-modal");
    contentEl.createEl("h4", { text: this.caption });
    contentEl.createEl("img", {
      cls: "br-lightbox-img",
      attr: { src: this.url, alt: this.caption },
    });
  }
}

export class KeyboardCheatsheetModal extends Modal {
  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("br-cheatsheet-modal");
    contentEl.createEl("h2", { text: "Benzaiten keyboard shortcuts" });

    const groups: Array<{ title: string; rows: Array<[string, string]> }> = [
      {
        title: "Navigation",
        rows: [
          ["j / k / ↑ / ↓", "Scroll line or step Reading Ruler"],
          ["d / u", "Half-page scroll down / up"],
          ["Space / Shift+Space", "Next / Previous page"],
          ["h / l / PageUp / PageDown", "Previous / Next page (or caret char)"],
          ["gg / G", "Jump to book start / end"],
          [": or Ctrl+G", "Go to specific page"],
          ["Ctrl+O / Ctrl+I", "Internal link history back / forward"],
          ["/ or Ctrl+F (n / N)", "Search in book (next / prev match)"],
          ["Ctrl+Shift+O", "Fuzzy Quick-Jump (TOC, notes, bookmarks)"],
        ],
      },
      {
        title: "Keyboard Caret & Smart Selection",
        rows: [
          ["v", "Enter Caret Mode; press v again to anchor Visual selection"],
          ["h / l", "Move caret left / right by character"],
          ["w / b", "Jump caret forward / backward by word"],
          [") / (", "Jump caret forward / backward by sentence"],
          ["j / k (in caret mode)", "Move caret down / up by visual line"],
          ["Alt+Click / Alt+Shift+Click", "Snap select sentence / paragraph"],
          ["Esc", "Exit caret mode / return focus from notes"],
        ],
      },
      {
        title: "Annotations & Bookmarks",
        rows: [
          ["1 – 6", "Apply semantic highlight slot to selection"],
          ["c", "Highlight selection & attach comment"],
          ["y", "Copy formatted Markdown citation"],
          ["r or Shift+Drag", "Capture rectangular area snip (PDF)"],
          ["m / '", "Add bookmark / Bookmark quick-switcher"],
          ["]h / [h", "Jump to next / prev highlight"],
          ["]n / [n", "Jump to next / prev page with notes"],
          ["]m / [m", "Jump to next / prev bookmark"],
          ["]c / [c", "Jump to next / prev chapter"],
        ],
      },
      {
        title: "View & Eye Comfort",
        rows: [
          ["L", "Toggle PDF Fixed Layout ↔ Liquid Mode"],
          ["+ / - / 0", "Increase / decrease / reset text size or zoom"],
          ["z", "Toggle Zen Mode (auto-fade Obsidian chrome)"],
          ["Ctrl+Shift+N / Tab", "Focus per-page Markdown scratchpad"],
          ["?", "Show this keyboard cheatsheet"],
        ],
      },
    ];

    for (const g of groups) {
      contentEl.createEl("h3", { text: g.title });
      const table = contentEl.createEl("table", { cls: "br-cheatsheet-table" });
      for (const [keys, desc] of g.rows) {
        const tr = table.createEl("tr");
        tr.createEl("td", { cls: "br-kbd-cell" }).createEl("code", { text: keys });
        tr.createEl("td", { text: desc });
      }
    }
  }
}
