import {
  BookAnchor,
  BookLocation,
  BookMetadata,
  ColumnOverride,
  CropBoxPair,
  FitMode,
  LayoutMode,
  SearchMatch,
  SelectionInfo,
  TocEntry,
  ViewMode,
} from "../types";

export interface AdapterRenderSettings {
  viewMode: ViewMode;
  layoutMode: LayoutMode;
  fitMode: FitMode;
  zoomLevel: number;
  autoCrop: boolean;
  cropBox: CropBoxPair | null;
  columnOverride: ColumnOverride;
}

export interface BookDocumentAdapter {
  readonly format: "pdf" | "epub";

  open(options?: { initialLocation?: Partial<BookLocation>; render?: Partial<AdapterRenderSettings> }): Promise<void>;
  close(): Promise<void>;

  getMetadata(): BookMetadata;
  getToc(): Promise<TocEntry[]>;
  getCurrentLocation(): BookLocation;
  goToLocation(target: {
    page?: number;
    cfi?: string;
    scrollRatio?: number;
    fraction?: number;
    selector?: { exact: string; prefix: string; suffix: string };
    pulseAnchorId?: string;
  }): Promise<void>;

  nextPage(): Promise<void>;
  prevPage(): Promise<void>;
  scrollByDelta(deltaY: number): void;

  setViewMode(mode: ViewMode): Promise<void>;
  setLayoutMode(mode: LayoutMode): Promise<void>;
  setFitMode(fit: FitMode, zoom?: number): Promise<void>;
  setZoom(zoom: number): Promise<void>;
  refreshTheme(): Promise<void>;

  search(
    query: string,
    options?: { caseSensitive?: boolean; regex?: boolean }
  ): Promise<SearchMatch[]>;
  goToSearchMatch(match: SearchMatch): Promise<void>;

  extractSelection(): SelectionInfo | null;
  renderAnnotationLayer(anchors: BookAnchor[]): void;
  pulseAnchor(anchorId: string): void;

  onLocationChange(cb: (loc: BookLocation) => void): () => void;
  onSelectionChange(cb: (sel: SelectionInfo | null) => void): () => void;
}
