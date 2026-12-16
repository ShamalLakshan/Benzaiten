import { App, TAbstractFile, TFile, normalizePath } from "obsidian";
import { BOOK_EXTENSIONS, SAVE_DEBOUNCE_MS } from "../constants";
import {
  BookAnchor,
  BookBookmark,
  BookFormat,
  BookReaderSettings,
  ReadingStateEntry,
  SidecarDocument,
  SidecarMetaPayload,
} from "../types";
import { computePartialHash8kb } from "./fingerprint";
import { ReadingStateStore } from "./readingStateStore";
import {
  createDefaultSidecarDocument,
  mergeSidecarDocuments,
  parseSidecarMarkdown,
  serializeSidecarMarkdown,
} from "./sidecarParser";

export class SidecarManager {
  private app: App;
  private getSettings: () => BookReaderSettings;
  private stateStore: ReadingStateStore;
  private lastValidMetaCache = new Map<string, SidecarMetaPayload>();
  private syncTimers = new Map<string, number>();

  constructor(
    app: App,
    getSettings: () => BookReaderSettings,
    stateStore: ReadingStateStore
  ) {
    this.app = app;
    this.getSettings = getSettings;
    this.stateStore = stateStore;
  }

  getExpectedSidecarPath(bookFile: TFile): string {
    const settings = this.getSettings();
    const suffix = settings.sidecarSuffix || ".notes.md";
    const baseName = `${bookFile.basename}${suffix}`;

    if (settings.sidecarTopology === "centralized") {
      const root = normalizePath(settings.centralizedFolder || "ReadingNotes");
      const parentPath = bookFile.parent?.path ?? "";
      return parentPath && parentPath !== "/"
        ? normalizePath(`${root}/${parentPath}/${baseName}`)
        : normalizePath(`${root}/${baseName}`);
    }

    const parentPath = bookFile.parent?.path ?? "";
    return parentPath && parentPath !== "/"
      ? normalizePath(`${parentPath}/${baseName}`)
      : normalizePath(baseName);
  }

  getSnipsFolderPath(bookFile: TFile): string {
    const settings = this.getSettings();
    const snipsName = settings.snipsSubfolder || "Snips";

    if (settings.sidecarTopology === "centralized") {
      const root = normalizePath(settings.centralizedFolder || "ReadingNotes");
      return normalizePath(`${root}/${snipsName}/${bookFile.basename}`);
    }

    const parentPath = bookFile.parent?.path ?? "";
    return parentPath && parentPath !== "/"
      ? normalizePath(`${parentPath}/${snipsName}`)
      : normalizePath(snipsName);
  }

  isSidecarFile(file: TFile): boolean {
    const suffix = this.getSettings().sidecarSuffix || ".notes.md";
    return file.path.endsWith(suffix);
  }

  async findSidecarForBook(
    bookFile: TFile,
    identity?: {
      contentHash?: string | null;
      pdfFingerprint?: string | null;
      epubIdentifier?: string | null;
    }
  ): Promise<TFile | null> {
    const expectedPath = this.getExpectedSidecarPath(bookFile);
    const direct = this.app.vault.getAbstractFileByPath(expectedPath);
    if (direct instanceof TFile) {
      return direct;
    }

    // Check reading-state cached sidecarPath
    const stateEntry = this.stateStore.getEntry(bookFile.path);
    if (stateEntry?.sidecarPath) {
      const cached = this.app.vault.getAbstractFileByPath(stateEntry.sidecarPath);
      if (cached instanceof TFile) {
        return cached;
      }
    }

    const settings = this.getSettings();
    if (!settings.autoRelinkByFingerprint || !identity) {
      return null;
    }

    const suffix = settings.sidecarSuffix || ".notes.md";
    const candidates = this.app.vault
      .getMarkdownFiles()
      .filter((f) => f.path.endsWith(suffix));

    for (const md of candidates) {
      const cache = this.app.metadataCache.getFileCache(md);
      const fm = cache?.frontmatter;
      if (!fm) continue;

      const matchesHash =
        identity.contentHash && fm.content_hash_8kb === identity.contentHash;
      const matchesPdf =
        identity.pdfFingerprint && fm.pdf_fingerprint === identity.pdfFingerprint;
      const matchesEpub =
        identity.epubIdentifier && fm.epub_identifier === identity.epubIdentifier;

      if (matchesHash || matchesPdf || matchesEpub) {
        await this.relinkSidecarSource(md, bookFile);
        return md;
      }
    }

    return null;
  }

  async relinkSidecarSource(sidecarFile: TFile, bookFile: TFile): Promise<void> {
    const link = this.buildSourceWikiLink(bookFile, sidecarFile.path);
    await this.app.fileManager.processFrontMatter(sidecarFile, (fm) => {
      fm.source_file = link;
    });
  }

  async resolveBookForSidecar(sidecarFile: TFile): Promise<TFile | null> {
    const cache = this.app.metadataCache.getFileCache(sidecarFile);
    const fm = cache?.frontmatter;
    let sourceLink = typeof fm?.source_file === "string" ? fm.source_file : "";

    if (!sourceLink) {
      const raw = await this.app.vault.read(sidecarFile);
      const parsed = parseSidecarMarkdown(raw);
      sourceLink = parsed.document.frontmatter.source_file;
    }

    const cleanLink = sourceLink
      .replace(/^\[\[/, "")
      .replace(/\]\]$/, "")
      .split("|")[0]
      .split("#")[0]
      .trim();

    if (cleanLink) {
      const direct = this.app.vault.getAbstractFileByPath(cleanLink);
      if (direct instanceof TFile) return direct;
      const resolved = this.app.metadataCache.getFirstLinkpathDest(
        cleanLink,
        sidecarFile.path
      );
      if (resolved instanceof TFile) return resolved;
    }

    // Auto-healing fingerprint lookup across vault book files
    const settings = this.getSettings();
    if (!settings.autoRelinkByFingerprint) return null;

    const raw = await this.app.vault.read(sidecarFile);
    const parsed = parseSidecarMarkdown(raw);
    const targetHash = parsed.document.frontmatter.content_hash_8kb;
    const targetPdfFp = parsed.document.frontmatter.pdf_fingerprint;
    const targetEpubId = parsed.document.frontmatter.epub_identifier;

    const stateHit = this.stateStore.findByFingerprintOrHash({
      contentHash: targetHash,
      pdfFingerprint: targetPdfFp,
      epubIdentifier: targetEpubId,
    });
    if (stateHit) {
      const candidate = this.app.vault.getAbstractFileByPath(stateHit.filePath);
      if (candidate instanceof TFile) {
        await this.relinkSidecarSource(sidecarFile, candidate);
        return candidate;
      }
    }

    if (!targetHash) return null;

    const format = parsed.document.frontmatter.format;
    const books = this.app.vault
      .getFiles()
      .filter((f) => f.extension.toLowerCase() === format);

    for (const book of books) {
      try {
        const buf = await this.app.vault.readBinary(book);
        const hash = await computePartialHash8kb(buf);
        if (hash === targetHash) {
          await this.relinkSidecarSource(sidecarFile, book);
          return book;
        }
      } catch {
        // Ignore unreadable file during scan
      }
    }

    return null;
  }

  async loadSidecar(
    bookFile: TFile,
    identity?: {
      contentHash?: string | null;
      pdfFingerprint?: string | null;
      epubIdentifier?: string | null;
    }
  ): Promise<{ file: TFile; doc: SidecarDocument } | null> {
    const file = await this.findSidecarForBook(bookFile, identity);
    if (!file) return null;

    const content = await this.app.vault.read(file);
    const fallback = this.lastValidMetaCache.get(file.path);
    const parsed = parseSidecarMarkdown(content, fallback);
    if (!parsed.metaParseFailed) {
      this.lastValidMetaCache.set(
        file.path,
        JSON.parse(JSON.stringify(parsed.document.meta)) as SidecarMetaPayload
      );
    }
    return { file, doc: parsed.document };
  }

  async ensureSidecar(
    bookFile: TFile,
    state: Partial<ReadingStateEntry> & {
      format: BookFormat;
      title: string;
      author: string;
      contentHash: string;
    }
  ): Promise<{ file: TFile; doc: SidecarDocument }> {
    const existing = await this.loadSidecar(bookFile, {
      contentHash: state.contentHash,
      pdfFingerprint: state.pdfFingerprint,
      epubIdentifier: state.epubIdentifier,
    });
    if (existing) {
      return existing;
    }

    const expectedPath = this.getExpectedSidecarPath(bookFile);
    const parentDir = expectedPath.includes("/")
      ? expectedPath.slice(0, expectedPath.lastIndexOf("/"))
      : "";
    if (parentDir) {
      await this.ensureFolderExists(parentDir);
    }

    const doc = createDefaultSidecarDocument({
      sourceFileLink: this.buildSourceWikiLink(bookFile, expectedPath),
      format: state.format,
      title: state.title,
      author: state.author,
      contentHash8kb: state.contentHash,
      pdfFingerprint: state.pdfFingerprint ?? null,
      epubIdentifier: state.epubIdentifier ?? null,
      totalPages: state.totalPages ?? null,
      lastPage: state.lastPage ?? (state.format === "pdf" ? 1 : null),
      lastCfi: state.lastCfi ?? null,
      lastScrollRatio: state.lastScrollRatio ?? 0,
      progressPercent: state.progressPercent ?? 0,
      viewMode: state.viewMode ?? "fixed",
      cropBox: state.cropBox ?? null,
      zoomLevel: state.zoomLevel ?? 1.0,
      totalReadingMinutes: state.totalReadingMinutes ?? 0,
      readingStatus: state.readingStatus ?? "reading",
      lastOpened: state.lastOpened ?? new Date().toISOString(),
    });

    const markdown = serializeSidecarMarkdown(
      doc,
      this.getSettings().highlightCategories
    );
    const file = await this.app.vault.create(expectedPath, markdown);
    this.lastValidMetaCache.set(
      file.path,
      JSON.parse(JSON.stringify(doc.meta)) as SidecarMetaPayload
    );

    const existingState = this.stateStore.getEntry(bookFile.path);
    if (existingState) {
      this.stateStore.upsertEntry({
        ...existingState,
        sidecarPath: file.path,
      });
    }

    return { file, doc };
  }

  async saveSidecarDocument(
    sidecarFile: TFile,
    doc: SidecarDocument
  ): Promise<void> {
    const categories = this.getSettings().highlightCategories;
    const fallback = this.lastValidMetaCache.get(sidecarFile.path);

    await this.app.vault.process(sidecarFile, (onDiskText) => {
      const onDiskParsed = parseSidecarMarkdown(onDiskText, fallback);
      // Merge concurrent remote/manual edits defensively before writing
      const merged = mergeSidecarDocuments(doc, {
        ...onDiskParsed.document,
        // Prefer our explicit mutation's anchors/notes/frontmatter over stale disk unless disk is newer
        frontmatter: {
          ...onDiskParsed.document.frontmatter,
          ...doc.frontmatter,
        },
        overview: doc.overview || onDiskParsed.document.overview,
        sections: doc.sections,
        meta: doc.meta,
        unmanagedSections:
          doc.unmanagedSections ?? onDiskParsed.document.unmanagedSections,
      });

      this.lastValidMetaCache.set(
        sidecarFile.path,
        JSON.parse(JSON.stringify(merged.meta)) as SidecarMetaPayload
      );
      return serializeSidecarMarkdown(merged, categories);
    });
  }

  async syncFrontmatterState(
    sidecarFile: TFile,
    entry: ReadingStateEntry
  ): Promise<void> {
    await this.app.fileManager.processFrontMatter(sidecarFile, (fm) => {
      fm.reading_status = entry.readingStatus;
      fm.last_page = entry.lastPage;
      fm.total_pages = entry.totalPages;
      fm.last_cfi = entry.lastCfi;
      fm.last_scroll_ratio = Number(entry.lastScrollRatio.toFixed(4));
      fm.progress_percent = Number(entry.progressPercent.toFixed(1));
      fm.view_mode = entry.viewMode;
      fm.crop_box = entry.cropBox;
      fm.zoom_level = Number(entry.zoomLevel.toFixed(2));
      fm.total_reading_minutes = Math.round(entry.totalReadingMinutes);
      fm.last_opened = entry.lastOpened;
    });
  }

  scheduleFrontmatterSync(sidecarFile: TFile, entry: ReadingStateEntry): void {
    const key = sidecarFile.path;
    const prev = this.syncTimers.get(key);
    if (prev !== undefined) window.clearTimeout(prev);

    const handle = window.setTimeout(() => {
      this.syncTimers.delete(key);
      void this.syncFrontmatterState(sidecarFile, entry);
    }, SAVE_DEBOUNCE_MS);
    this.syncTimers.set(key, handle);
  }

  async addOrUpdateAnchor(
    bookFile: TFile,
    state: ReadingStateEntry,
    anchor: BookAnchor,
    sectionHeading?: string
  ): Promise<{ file: TFile; doc: SidecarDocument }> {
    const { file, doc } = await this.ensureSidecar(bookFile, state);
    doc.meta.anchors[anchor.id] = anchor;
    if (sectionHeading) {
      const existing = doc.sections.find((s) => s.key === sectionHeading);
      if (!existing) {
        doc.sections.push({
          key: sectionHeading,
          heading: sectionHeading,
          page: anchor.page,
          highlightIds: [anchor.id],
          notes: "",
        });
      } else if (!existing.highlightIds.includes(anchor.id)) {
        existing.highlightIds.push(anchor.id);
      }
    }
    await this.saveSidecarDocument(file, doc);
    return { file, doc };
  }

  async deleteAnchor(
    bookFile: TFile,
    anchorId: string
  ): Promise<SidecarDocument | null> {
    const loaded = await this.loadSidecar(bookFile);
    if (!loaded) return null;
    delete loaded.doc.meta.anchors[anchorId];
    for (const sec of loaded.doc.sections) {
      sec.highlightIds = sec.highlightIds.filter((id) => id !== anchorId);
    }
    await this.saveSidecarDocument(loaded.file, loaded.doc);
    return loaded.doc;
  }

  async addOrRemoveBookmark(
    bookFile: TFile,
    state: ReadingStateEntry,
    bookmark: BookBookmark,
    remove = false
  ): Promise<{ file: TFile; doc: SidecarDocument }> {
    const { file, doc } = await this.ensureSidecar(bookFile, state);
    if (remove) {
      doc.meta.bookmarks = doc.meta.bookmarks.filter((b) => b.id !== bookmark.id);
    } else {
      const idx = doc.meta.bookmarks.findIndex((b) => b.id === bookmark.id);
      if (idx >= 0) doc.meta.bookmarks[idx] = bookmark;
      else doc.meta.bookmarks.push(bookmark);
    }
    await this.saveSidecarDocument(file, doc);
    return { file, doc };
  }

  async updatePageNotes(
    bookFile: TFile,
    state: ReadingStateEntry,
    sectionKey: string,
    notesText: string,
    pageNum?: number
  ): Promise<{ file: TFile; doc: SidecarDocument }> {
    const { file, doc } = await this.ensureSidecar(bookFile, state);
    let sec = doc.sections.find((s) => s.key === sectionKey);
    if (!sec) {
      sec = {
        key: sectionKey,
        heading: sectionKey,
        page: pageNum,
        highlightIds: [],
        notes: notesText,
      };
      doc.sections.push(sec);
    } else {
      sec.notes = notesText;
    }
    await this.saveSidecarDocument(file, doc);
    return { file, doc };
  }

  async saveSnipImage(
    bookFile: TFile,
    anchorId: string,
    pngBytes: ArrayBuffer
  ): Promise<string> {
    const folder = this.getSnipsFolderPath(bookFile);
    await this.ensureFolderExists(folder);
    const filename = `${bookFile.basename}-${anchorId}.png`;
    const targetPath = normalizePath(`${folder}/${filename}`);
    await this.app.vault.adapter.writeBinary(targetPath, pngBytes);
    return targetPath;
  }

  async handleVaultRename(file: TAbstractFile, oldPath: string): Promise<void> {
    if (!(file instanceof TFile)) return;
    const ext = file.extension.toLowerCase();
    if (!BOOK_EXTENSIONS.includes(ext as BookFormat)) return;

    this.stateStore.renamePath(oldPath, file.path);

    const settings = this.getSettings();
    const oldBasename = oldPath
      .split("/")
      .pop()
      ?.replace(new RegExp(`\\.${ext}$`, "i"), "");
    if (!oldBasename) return;

    const suffix = settings.sidecarSuffix || ".notes.md";
    const oldParent = oldPath.includes("/")
      ? oldPath.slice(0, oldPath.lastIndexOf("/"))
      : "";
    const expectedOldSidecar =
      settings.sidecarTopology === "co-located"
        ? normalizePath(
            oldParent ? `${oldParent}/${oldBasename}${suffix}` : `${oldBasename}${suffix}`
          )
        : normalizePath(
            oldParent
              ? `${settings.centralizedFolder}/${oldParent}/${oldBasename}${suffix}`
              : `${settings.centralizedFolder}/${oldBasename}${suffix}`
          );

    const sidecarFile = this.app.vault.getAbstractFileByPath(expectedOldSidecar);
    if (sidecarFile instanceof TFile) {
      if (settings.keepSidecarRenamedWithBook) {
        const newSidecarPath = this.getExpectedSidecarPath(file);
        const newParent = newSidecarPath.includes("/")
          ? newSidecarPath.slice(0, newSidecarPath.lastIndexOf("/"))
          : "";
        if (newParent) await this.ensureFolderExists(newParent);
        await this.app.fileManager.renameFile(sidecarFile, newSidecarPath);
        await this.relinkSidecarSource(sidecarFile, file);
        const entry = this.stateStore.getEntry(file.path);
        if (entry) {
          this.stateStore.upsertEntry({ ...entry, sidecarPath: newSidecarPath });
        }
      } else {
        await this.relinkSidecarSource(sidecarFile, file);
      }
    }
  }

  async ensureFolderExists(folderPath: string): Promise<void> {
    const clean = normalizePath(folderPath);
    if (!clean || clean === ".") return;
    const parts = clean.split("/");
    let curr = "";
    for (const part of parts) {
      curr = curr ? `${curr}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(curr);
      if (!existing) {
        try {
          await this.app.vault.createFolder(curr);
        } catch {
          // Folder may already exist on race condition
        }
      }
    }
  }

  private buildSourceWikiLink(bookFile: TFile, fromPath: string): string {
    const link = this.app.metadataCache.fileToLinktext(bookFile, fromPath, true);
    return `[[${link}]]`;
  }
}
