export const PLUGIN_ID = "benzaiten";
export const READER_VIEW_TYPE = "benzaiten-reader-view";
export const LIBRARY_VIEW_TYPE = "benzaiten-library-view";
export const BOOK_EXTENSIONS = ["pdf", "epub"] as const;

export const SIDECAR_META_PREFIX = "<!-- benzaiten-meta";
export const SIDECAR_META_SUFFIX = "-->";
export const SIDECAR_SCHEMA_VERSION = 1;

export const READING_STATE_FILENAME = "reading-state.json";
export const SAVE_DEBOUNCE_MS = 1500;
export const INACTIVITY_PAUSE_MS = 2 * 60 * 1000;
export const EYE_BREAK_INTERVAL_MS = 20 * 60 * 1000;
export const EYE_BREAK_DURATION_MS = 20 * 1000;
export const NARROW_VIEWPORT_BREAKPOINT_PX = 640;

export const DEFAULT_HIGHLIGHT_CATEGORIES = [
  {
    id: "concept",
    slot: 1,
    label: "Core Concept",
    color: "#E7B416",
    darkColor: "#A67C00",
    calloutType: "quote|concept",
    tag: "#concept",
  },
  {
    id: "question",
    slot: 2,
    label: "Question / Unclear",
    color: "#E06C75",
    darkColor: "#9E3B42",
    calloutType: "question|unclear",
    tag: "#question",
  },
  {
    id: "quote",
    slot: 3,
    label: "Key Quote",
    color: "#4AA3DF",
    darkColor: "#266D9E",
    calloutType: "quote|key-quote",
    tag: "#quote",
  },
  {
    id: "evidence",
    slot: 4,
    label: "Example / Evidence",
    color: "#57B87B",
    darkColor: "#2E7D4B",
    calloutType: "example|evidence",
    tag: "#evidence",
  },
  {
    id: "definition",
    slot: 5,
    label: "Definition",
    color: "#A678DE",
    darkColor: "#6B449E",
    calloutType: "info|definition",
    tag: "#definition",
  },
  {
    id: "action",
    slot: 6,
    label: "Action / Follow-up",
    color: "#36B5B0",
    darkColor: "#1D7874",
    calloutType: "todo|follow-up",
    tag: "#follow-up",
  },
] as const;
