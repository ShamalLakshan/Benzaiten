import { App } from "obsidian";
import { READING_STATE_FILENAME, SAVE_DEBOUNCE_MS } from "../constants";
import { ReadingStateEntry, ReadingStateIndex } from "../types";

export class ReadingStateStore {
  private app: App;
  private pluginDir: string;
  private index: ReadingStateIndex = { version: 1, entries: {} };
  private loaded = false;
  private saveTimer: number | null = null;
  private dirty = false;
  private activeFlush: Promise<void> | null = null;

  constructor(app: App, pluginDir: string) {
    this.app = app;
    this.pluginDir = pluginDir.replace(/\/$/, "");
  }

  private get filePath(): string {
    return `${this.pluginDir}/${READING_STATE_FILENAME}`;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(this.filePath)) {
        const raw = await adapter.read(this.filePath);
        const parsed = JSON.parse(raw) as Partial<ReadingStateIndex>;
        if (parsed && parsed.entries && typeof parsed.entries === "object") {
          this.index = {
            version: Number(parsed.version ?? 1),
            entries: parsed.entries,
          };
        }
      }
    } catch (err) {
      console.warn("[Benzaiten] Failed to load reading-state.json:", err);
    }
    this.loaded = true;
  }

  getEntry(filePath: string): ReadingStateEntry | null {
    return this.index.entries[filePath] ?? null;
  }

  getAllEntries(): ReadingStateEntry[] {
    return Object.values(this.index.entries);
  }

  findByFingerprintOrHash(params: {
    contentHash?: string | null;
    pdfFingerprint?: string | null;
    epubIdentifier?: string | null;
  }): ReadingStateEntry | null {
    for (const entry of Object.values(this.index.entries)) {
      if (params.contentHash && entry.contentHash === params.contentHash) {
        return entry;
      }
      if (params.pdfFingerprint && entry.pdfFingerprint === params.pdfFingerprint) {
        return entry;
      }
      if (params.epubIdentifier && entry.epubIdentifier === params.epubIdentifier) {
        return entry;
      }
    }
    return null;
  }

  upsertEntry(entry: ReadingStateEntry, immediate = false): void {
    this.index.entries[entry.filePath] = { ...entry };
    this.dirty = true;
    if (immediate) {
      void this.flush();
    } else {
      this.scheduleSave();
    }
  }

  renamePath(oldPath: string, newPath: string): void {
    const existing = this.index.entries[oldPath];
    if (!existing) return;
    delete this.index.entries[oldPath];
    this.index.entries[newPath] = { ...existing, filePath: newPath };
    this.dirty = true;
    this.scheduleSave();
  }

  removePath(filePath: string): void {
    if (this.index.entries[filePath]) {
      delete this.index.entries[filePath];
      this.dirty = true;
      this.scheduleSave();
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, SAVE_DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.activeFlush) {
      await this.activeFlush;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const run = (async () => {
      try {
        const adapter = this.app.vault.adapter;
        if (!(await adapter.exists(this.pluginDir))) {
          await adapter.mkdir(this.pluginDir);
        }
        await adapter.write(this.filePath, JSON.stringify(this.index, null, 2));
      } catch (err) {
        console.error("[Benzaiten] Failed to save reading-state.json:", err);
        this.dirty = true;
      } finally {
        this.activeFlush = null;
      }
    })();
    this.activeFlush = run;
    await run;
    if (this.dirty) {
      await this.flush();
    }
  }
}
