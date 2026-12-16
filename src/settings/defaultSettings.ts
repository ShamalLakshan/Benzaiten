import { DEFAULT_HIGHLIGHT_CATEGORIES } from "../constants";
import { BookReaderSettings } from "../types";

export const DEFAULT_CITATION_TEMPLATE =
  '> "{{quote}}"\n> — {{title}} ({{author}}), {{location}} [[{{sidecarFile}}#^{{anchorId}}|Source]]';

export const DEFAULT_EXPORT_TEMPLATE = `# Study Notes: {{title}}

**Author:** {{author}}  
**Source:** {{sourceFile}}  
**Exported:** {{date}}

---

{{items}}
`;

export const DEFAULT_SETTINGS: BookReaderSettings = {
  interceptPdfByDefault: false,
  interceptEpubByDefault: true,
  sidecarSuffix: ".notes.md",
  sidecarTopology: "co-located",
  centralizedFolder: "ReadingNotes",
  snipsSubfolder: "Snips",
  keepSidecarRenamedWithBook: true,
  autoRelinkByFingerprint: true,

  libraryIncludeFolders: [],
  libraryExcludeFolders: [".obsidian", ".trash"],

  paletteId: "warm-paper",
  customBackground: "#F5F1E6",
  customForeground: "#2A2622",
  customAccent: "#8B5E34",

  inkWeightGamma: 1.1,
  lutEnabled: true,
  preserveImagesInDarkLut: true,
  darkPageAutoSkip: true,
  scannedPageThresholdChars: 25,
  autoCropByDefault: true,
  cropPadding: 0.025,

  defaultDesktopPdfViewMode: "fixed",
  autoLiquidOnNarrowViewport: true,
  defaultLayoutMode: "single-scroll",
  defaultFitMode: "width",
  twoPageCoverOffset: true,
  discreteSnapPaging: false,
  showScrollOverlapLine: true,

  lineMeasureCh: 64,
  lineHeight: 1.65,
  paragraphSpacingEm: 0.9,
  textAlign: "left",
  hyphenation: false,
  fontFamily: "literata",
  fontSizePx: 18,
  darkModeOpticalCompensation: true,

  readingRulerEnabled: false,
  paragraphSpotlightEnabled: false,
  spotlightDimOpacity: 0.4,
  viewportBrightness: 1.0,
  viewportWarmth: 0.0,
  eyeBreakReminderEnabled: false,
  trackSessionTime: true,

  mobileTapZonesEnabled: true,
  mobileLeftZonePct: 25,
  mobileRightZonePct: 25,
  mobileSwipeNavigation: true,
  mobileMaxDpr: 2.0,
  mobileImmersiveMode: true,

  desktopPageBuffer: 2,
  mobilePageBuffer: 1,

  citationTemplate: DEFAULT_CITATION_TEMPLATE,
  exportTemplate: DEFAULT_EXPORT_TEMPLATE,
  highlightCategories: DEFAULT_HIGHLIGHT_CATEGORIES.map((cat) => ({ ...cat })),
};
