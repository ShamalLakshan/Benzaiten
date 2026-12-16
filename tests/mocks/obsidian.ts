export class TAbstractFile {
  path = "";
  name = "";
  parent: TFolder | null = null;
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

export class TFile extends TAbstractFile {
  basename = "";
  extension = "";
  stat = { ctime: 0, mtime: 0, size: 0 };
}

export class Notice {
  constructor(_msg: string) {}
}

export const Platform = {
  isMobile: false,
  isDesktop: true,
  isAndroidApp: false,
  isIosApp: false,
};

export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
}

export function setIcon(_el: HTMLElement, _iconId: string): void {}

export class Component {
  load(): void {}
  unload(): void {}
  addChild<T extends Component>(c: T): T {
    return c;
  }
  register(_cb: () => void): void {}
  registerEvent(_evt: unknown): void {}
  registerDomEvent(_el: unknown, _type: string, _cb: unknown): void {}
}

export class ItemView extends Component {
  leaf: unknown;
  containerEl = document.createElement("div");
  contentEl = document.createElement("div");
  app: unknown;
  constructor(leaf?: unknown) {
    super();
    this.leaf = leaf;
  }
}

export class FileView extends ItemView {
  file: TFile | null = null;
}

export class Modal {
  app: unknown;
  contentEl = document.createElement("div");
  constructor(app: unknown) {
    this.app = app;
  }
  open(): void {}
  close(): void {}
}

export class FuzzySuggestModal<T> extends Modal {
  setPlaceholder(_s: string): void {}
}

export class PluginSettingTab {
  app: unknown;
  plugin: unknown;
  containerEl = document.createElement("div");
  constructor(app: unknown, plugin: unknown) {
    this.app = app;
    this.plugin = plugin;
  }
}

export class Plugin extends Component {
  app: unknown;
  manifest = { id: "benzaiten", dir: ".obsidian/plugins/benzaiten" };
}

export class MarkdownView extends ItemView {
  file: TFile | null = null;
  getMode(): string {
    return "preview";
  }
}

export class Menu {
  addItem(_cb: (item: unknown) => void): this {
    return this;
  }
  addSeparator(): this {
    return this;
  }
  showAtMouseEvent(_e: MouseEvent): void {}
}

export class Setting {
  constructor(_el: HTMLElement) {}
  setName(_n: string): this {
    return this;
  }
  setDesc(_d: string): this {
    return this;
  }
  addToggle(_cb: (t: unknown) => void): this {
    return this;
  }
  addText(_cb: (t: unknown) => void): this {
    return this;
  }
  addTextArea(_cb: (t: unknown) => void): this {
    return this;
  }
  addDropdown(_cb: (d: unknown) => void): this {
    return this;
  }
  addSlider(_cb: (s: unknown) => void): this {
    return this;
  }
  addColorPicker(_cb: (c: unknown) => void): this {
    return this;
  }
}

export const MarkdownRenderer = {
  async render(): Promise<void> {},
};
