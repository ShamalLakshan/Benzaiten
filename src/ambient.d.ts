declare module "pdfjs-worker-source" {
  const content: string;
  export default content;
}

declare module "foliate-js/view.js" {
  export function makeBook(file: File | Blob | string): Promise<unknown>;
  export class View extends HTMLElement {
    book: {
      metadata?: {
        title?: string | Record<string, string>;
        author?: string | Array<string | { name?: string | Record<string, string> }> | { name?: string | Record<string, string> };
        identifier?: string;
        language?: string | string[];
      };
      toc?: Array<{ label: string; href: string; subitems?: unknown[] }>;
      sections?: Array<{ id?: unknown; cfi?: string; linear?: string; size?: number }>;
      dir?: string;
      getCover?: () => Promise<Blob | null>;
    };
    isFixedLayout: boolean;
    lastLocation: {
      fraction?: number;
      tocItem?: { label?: string; href?: string; id?: number };
      pageItem?: { label?: string };
      cfi?: string;
      range?: Range;
      section?: { current: number; total: number };
    } | null;
    history: {
      back(): void;
      forward(): void;
      canGoBack: boolean;
      canGoForward: boolean;
    };
    renderer: HTMLElement & {
      open(book: unknown): void;
      goTo(target: unknown): Promise<void>;
      prev(distance?: number): Promise<void>;
      next(distance?: number): Promise<void>;
      prevSection(): Promise<void>;
      nextSection(): Promise<void>;
      setStyles(styles: string | [string, string]): void;
      getContents(): Array<{ index: number; doc: Document; overlayer?: unknown }>;
      scrollToAnchor(anchor: Range | Element | number, select?: boolean): Promise<void>;
      focusView(): void;
      destroy(): void;
    };
    open(book: File | Blob | string): Promise<void>;
    close(): void;
    init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
    goTo(target: string | number | { fraction: number }): Promise<unknown>;
    goToFraction(frac: number): Promise<void>;
    prev(distance?: number): Promise<void>;
    next(distance?: number): Promise<void>;
    goLeft(): Promise<void>;
    goRight(): Promise<void>;
    getCFI(index: number, range?: Range): string;
    addAnnotation(annotation: { value: string; [k: string]: unknown }, remove?: boolean): Promise<{ index: number; label: string } | undefined>;
    deleteAnnotation(annotation: { value: string }): Promise<unknown>;
    showAnnotation(annotation: { value: string }): Promise<void>;
    search(opts: { query: string; index?: number }): AsyncGenerator<
      | "done"
      | { progress: number }
      | { label: string; subitems: Array<{ cfi: string; excerpt: { pre: string; match: string; post: string } }> }
    >;
    clearSearch(): void;
    deselect(): void;
  }
}

declare module "foliate-js/overlayer.js" {
  export interface OverlayerRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  }
  export class Overlayer {
    constructor(doc: Document);
    element: SVGSVGElement;
    add(
      key: string,
      range: Range | ((root: Node) => Range),
      draw: (rects: OverlayerRect[], options?: Record<string, unknown>) => SVGElement,
      options?: Record<string, unknown>
    ): void;
    remove(key: string): void;
    redraw(): void;
    static highlight(rects: OverlayerRect[], options?: Record<string, unknown>): SVGElement;
    static underline(rects: OverlayerRect[], options?: Record<string, unknown>): SVGElement;
    static outline(rects: OverlayerRect[], options?: Record<string, unknown>): SVGElement;
  }
}

declare module "foliate-js/epubcfi.js" {
  export const isCFI: RegExp;
  export function fromRange(range: Range, filter?: (node: Node) => number): string;
  export function toRange(doc: Document, cfi: unknown, filter?: (node: Node) => number): Range;
  export function parse(cfi: string): unknown;
}
