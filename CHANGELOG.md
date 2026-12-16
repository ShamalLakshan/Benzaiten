# Changelog

## 1.0.0 — Initial Release

- Official release of **Benzaiten** (`benzaiten`) for Obsidian Desktop and Mobile (`isDesktopOnly: false`), designed for reading comfortably on mobile and revisiting Markdown notes on desktop.
- **Unified PDF & EPUB Reading:**
  - Client-side PDF engine (`pdfjs-dist` with an inline, zero-vault-asset Web Worker) supporting offline Reflowable Liquid Mode (`getStructTree()` Tier 1 + heuristic Tier 2 column linearization, soft-hyphen merging, repeating header/footer suppression, and inline snapshot fallback for complex vector/scanned pages) and Fixed Auto-Cropped mode (Single Scroll, Discrete Snap, Two-Page Spread).
  - Native EPUB engine (`foliate-js`) with chapter navigation, pagination, and continuous scrolled layouts.
- **Mobile & Touch Ergonomics:**
  - Full-width Liquid Mode reflow on narrow screens, mobile tap zones, horizontal swipe paging, bottom-sheet Margin Scratchpad, and configurable canvas DPR caps for Android/iOS WebViews.
- **Eye-Safe Palettes & Comfort:**
  - Six built-in high-contrast (>= 9.8:1) palettes: Warm Paper, Classic Sepia, Soft Sage, Charcoal Dark, Warm OLED Dark, and High Contrast Dark, plus custom hex palette support.
  - 256-entry image-safe canvas LUT with CTM image extraction so photos and figures remain true-color while paper and ink recolor smoothly.
  - Dark-mode optical font compensation, blue-light warmth overlay, viewport brightness dimmer, Reading Ruler, Zen Mode, 20-20-20 eye-break reminder, and active reading timer.
- **Knowledge Management & Annotations:**
  - Three-zone `.notes.md` sidecar files (YAML frontmatter, human-readable callouts + page notes, and hidden `<!-- benzaiten-meta ... -->` anchor JSON) with multi-device merge support.
  - Cross-mode dual-anchor quote + geometry matching across Liquid PDF, Fixed PDF, and EPUB views.
  - 6 customizable semantic highlight slots (`1`–`6`), rectangular PNG area snips, dockable Margin Scratchpad with live Markdown preview, citation formatter, filtered Study Notes exporter, and `obsidian://benzaiten` deep links.
- **Navigation & Library:**
  - Book Library shelf with IndexedDB cover caching, fuzzy Quick-Jump (`Ctrl+Shift+O`), in-book search (`/`), keyboard navigation & visual caret selection, and `reading-state.json` continuity.
