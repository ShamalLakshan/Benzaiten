export type BookFormat = "pdf" | "epub";

export type ReadingStatus =
  | "unread"
  | "reading"
  | "paused"
  | "finished"
  | "reference";

export type ViewMode = "fixed" | "liquid";

export type LayoutMode =
  | "single-scroll"
  | "single-snap"
  | "two-page-spread";

export type FitMode = "width" | "height" | "content-width" | "custom";

export type PaletteId =
  | "warm-paper"
  | "classic-sepia"
  | "soft-sage"
  | "charcoal-dark"
  | "warm-oled"
  | "high-contrast"
  | "custom";

export type SidecarTopology = "co-located" | "centralized";

export type ColumnOverride = "auto" | "1" | "2" | "3";

export type FontFamilyChoice =
  | "system-serif"
  | "system-sans"
  | "atkinson"
  | "literata"
  | "charis";

export type NormalizedRect = [number, number, number, number];
export type CropBox = [number, number, number, number];

export interface PaletteDefinition {
  id: PaletteId;
  name: string;
  background: string;
  foreground: string;
  mutedForeground: string;
  accent: string;
  surface: string;
  border: string;
  isDark: boolean;
  contrastRatio: number;
}

export interface HighlightCategory {
  id: string;
  slot: number;
  label: string;
  color: string;
  darkColor: string;
  calloutType: string;
  tag: string;
}

export interface TextQuoteSelector {
  exact: string;
  prefix: string;
  suffix: string;
}

export interface BookLocation {
  format: BookFormat;
  page?: number;
  totalPages?: number;
  cfi?: string | null;
  scrollRatio: number;
  fraction: number;
  label?: string;
  textAnchor?: TextQuoteSelector;
}

export interface BookAnchor {
  id: string;
  type: "highlight" | "snip";
  category: string;
  page?: number;
  cfi?: string;
  rects?: NormalizedRect[];
  textRange?: [number, number];
  selector?: TextQuoteSelector;
  comment?: string;
  imagePath?: string;
  created: string;
  updated?: string;
}

export interface BookBookmark {
  id: string;
  page?: number;
  cfi?: string;
  label: string;
  created: string;
}

export interface TocEntry {
  id: string;
  label: string;
  page?: number;
  cfi?: string;
  level: number;
  children?: TocEntry[];
}

export interface SearchMatch {
  id: string;
  page?: number;
  cfi?: string;
  snippet: string;
  matchText: string;
  range?: [number, number];
}

export interface SelectionInfo {
  text: string;
  page?: number;
  cfi?: string;
  rects?: NormalizedRect[];
  textRange?: [number, number];
  selector?: TextQuoteSelector;
}

export interface BookMetadata {
  title: string;
  author: string;
  totalPages?: number;
  pdfFingerprint?: string;
  epubIdentifier?: string;
}

export interface CropBoxPair {
  odd: CropBox;
  even: CropBox;
}

export interface SidecarFrontmatter {
  book_reader_schema: number;
  source_file: string;
  format: BookFormat;
  pdf_fingerprint?: string | null;
  epub_identifier?: string | null;
  content_hash_8kb: string;
  title: string;
  author: string;
  reading_status: ReadingStatus;
  last_page: number | null;
  total_pages: number | null;
  last_cfi: string | null;
  last_scroll_ratio: number;
  progress_percent: number;
  view_mode: ViewMode;
  crop_box: CropBoxPair | null;
  zoom_level: number;
  total_reading_minutes: number;
  last_opened: string;
  tags: string[];
  [key: string]: unknown;
}

export interface SidecarPageSection {
  key: string; // e.g. "Page 42" or "Chapter 4"
  heading: string; // raw heading text after "## "
  page?: number;
  highlightIds: string[];
  notes: string;
  rawExtraBeforeNotes?: string;
}

export interface SidecarMetaPayload {
  version: number;
  anchors: Record<string, BookAnchor>;
  bookmarks: BookBookmark[];
}

export interface SidecarDocument {
  frontmatter: SidecarFrontmatter;
  overview: string;
  sections: SidecarPageSection[];
  meta: SidecarMetaPayload;
  preamble?: string;
  unmanagedSections?: Array<{ heading: string; body: string }>;
}

export interface ReadingStateEntry {
  filePath: string;
  format: BookFormat;
  title: string;
  author: string;
  readingStatus: ReadingStatus;
  lastPage: number | null;
  totalPages: number | null;
  lastCfi: string | null;
  lastScrollRatio: number;
  progressPercent: number;
  viewMode: ViewMode;
  layoutMode: LayoutMode;
  fitMode: FitMode;
  zoomLevel: number;
  cropBox: CropBoxPair | null;
  autoCrop: boolean;
  columnOverride: ColumnOverride;
  contentHash: string;
  pdfFingerprint?: string | null;
  epubIdentifier?: string | null;
  totalReadingMinutes: number;
  lastOpened: string;
  sidecarPath?: string | null;
  annotationCount: number;
}

export interface ReadingStateIndex {
  version: number;
  entries: Record<string, ReadingStateEntry>;
}

export interface BookReaderSettings {
  interceptPdfByDefault: boolean;
  interceptEpubByDefault: boolean;
  sidecarSuffix: string;
  sidecarTopology: SidecarTopology;
  centralizedFolder: string;
  snipsSubfolder: string;
  keepSidecarRenamedWithBook: boolean;
  autoRelinkByFingerprint: boolean;

  libraryIncludeFolders: string[];
  libraryExcludeFolders: string[];

  paletteId: PaletteId;
  customBackground: string;
  customForeground: string;
  customAccent: string;

  inkWeightGamma: number;
  lutEnabled: boolean;
  preserveImagesInDarkLut: boolean;
  darkPageAutoSkip: boolean;
  scannedPageThresholdChars: number;
  autoCropByDefault: boolean;
  cropPadding: number;

  defaultDesktopPdfViewMode: ViewMode;
  autoLiquidOnNarrowViewport: boolean;
  defaultLayoutMode: LayoutMode;
  defaultFitMode: FitMode;
  twoPageCoverOffset: boolean;
  discreteSnapPaging: boolean;
  showScrollOverlapLine: boolean;

  lineMeasureCh: number;
  lineHeight: number;
  paragraphSpacingEm: number;
  textAlign: "left" | "justify";
  hyphenation: boolean;
  fontFamily: FontFamilyChoice;
  fontSizePx: number;
  darkModeOpticalCompensation: boolean;

  readingRulerEnabled: boolean;
  paragraphSpotlightEnabled: boolean;
  spotlightDimOpacity: number;
  viewportBrightness: number;
  viewportWarmth: number;
  eyeBreakReminderEnabled: boolean;
  trackSessionTime: boolean;

  mobileTapZonesEnabled: boolean;
  mobileLeftZonePct: number;
  mobileRightZonePct: number;
  mobileSwipeNavigation: boolean;
  mobileMaxDpr: number;
  mobileImmersiveMode: boolean;

  desktopPageBuffer: number;
  mobilePageBuffer: number;

  citationTemplate: string;
  exportTemplate: string;
  highlightCategories: HighlightCategory[];
}
