# Benzaiten — Obsidian PDF & EPUB Reader

**Benzaiten** (弁才天), named after the Japanese goddess of wisdom, eloquence, literature, and the arts, is an eye-safe PDF and EPUB reading plugin designed equally for **Obsidian Desktop and Mobile**. Read comfortably on your phone with touch gestures and reflowable pages, then revisit your highlights, snips, and structured Markdown notes on desktop without friction.

## Screenshots

| | |
| :---: | :---: |
| ![Warm Paper palette with .notes.md sidecar](screenshots/Screenshot_20261216_121031.png)<br>*Warm Paper palette alongside `.notes.md` sidecar* | ![Continuous reading in Warm Paper palette](screenshots/Screenshot_20261216_121057.png)<br>*Continuous reading in Warm Paper palette* |
| ![Charcoal Dark palette with highlights and sidecar](screenshots/Screenshot_20261216_121207.png)<br>*Charcoal Dark palette with synced highlights* | ![Per-page Scratchpad and TOC/Annotations sidebar](screenshots/Screenshot_20261216_121307.png)<br>*Per-page Scratchpad, Annotations, and TOC sidebar* |
| ![Floating selection popover](screenshots/Screenshot_20261216_121221.png)<br>*Selection popover (6 highlight slots, Note, Cite, Find)* | ![Palette and reading comfort menu](screenshots/Screenshot_20261216_121316.png)<br>*Palettes & reading comfort controls* |
| ![Keyboard shortcuts modal](screenshots/Screenshot_20261216_121342.png)<br>*Built-in keyboard shortcuts cheatsheet (`?`)* | ![Keyboard shortcuts detail](screenshots/Screenshot_20261216_121347.png)<br>*Navigation, caret selection & annotation shortcuts* |

## Features

### Read Anywhere (Mobile & Desktop)
- **Mobile-First Ergonomics:** Reflowable Liquid Mode fills narrow mobile viewports, paired with configurable touch tap zones (left/center/right), horizontal swipe paging, a pull-up bottom-sheet scratchpad, and canvas DPR caps to keep Android and iOS WebViews fast and crash-free.
- **PDF Engine (`pdfjs-dist` with an inline Web Worker):** Zero external CDN requests and zero extra worker files in your vault.
  - **Reflowable Liquid Mode (`L`):** Client-side Tier 1 (`getStructTree()`) and Tier 2 heuristic layout linearization (2-column detection, line merging, soft-hyphen de-hyphenation, drop-cap merging, repeating header/footer suppression, and inline figure snapshots for scanned/complex vector pages).
  - **Fixed Auto-Cropped Mode:** Single-page continuous scroll, discrete page snap, two-page spread, sampled multi-page margin cropping with odd/even asymmetry, and per-page crop override.
- **EPUB Engine (`foliate-js`):** Native EPUB parsing, chapter navigation, continuous scrolled or paginated layouts, and synchronized theme CSS injection.
- **Seamless Sync & Continuity:** Fingerprint + partial-hash book matching, automatic `.notes.md` sidecar merging across devices, and persisted reading position (`reading-state.json`).

### Eye-Safe Palettes & Comfort
- **Six High-Contrast Built-in Palettes** (+ custom hex support):
  - **Warm Paper** (`12.6:1`) · **Classic Sepia** (`9.8:1`) · **Soft Sage** (`11.4:1`)
  - **Charcoal Dark** (`11.8:1`) · **Warm OLED Dark** (`11.7:1`) · **High Contrast Dark** (`19.3:1`)
- **Image-Safe 256-Entry Luminance LUT:** Remaps PDF paper and ink colors while preserving photos and diagrams using CTM operator-list image bounding extraction, automatic dark-page/plate skipping, and configurable **Ink Weight / Gamma** thickening.
- **Reading Comfort Controls:** Dark-mode optical font weight/spacing compensation, viewport warmth (blue-light filter), brightness overlay, Reading Ruler, Zen Mode (`z`), active reading timer, and a 20-20-20 eye-break reminder.

### Obsidian Knowledge Workflow (Desktop Study & Notes)
- **Three-Zone `.notes.md` Sidecar Files:** Plain Markdown alongside each book (or in a centralized mirror folder) containing YAML frontmatter, human-readable callouts + page notes, and structured `<!-- benzaiten-meta ... -->` anchors (`hl-*`, `snip-*`, bookmarks).
- **Cross-Mode Dual-Anchor Matching:** Highlights created while reading on mobile in Liquid Mode or EPUB map reliably back to exact pages and coordinates when revisiting on desktop (and vice versa) using quote/prefix/suffix selectors and normalized page geometry.
- **6 Semantic Highlight Slots (`1`–`6`):** Customizable labels and colors (*Core Concept*, *Question / Unclear*, *Key Quote*, *Example / Evidence*, *Definition*, *Action / Follow-up*), plus **Rectangular PNG Area Snips** (`r` or `Shift+Drag`) for figures and equations.
- **Margin Scratchpad, Citations & Deep Links:** Dockable Markdown scratchpad (`Tab` / `Ctrl+Shift+N`), formatted Markdown citations (`y`), filtered Study Notes export, Book Library shelf with IndexedDB cover caching, and bidirectional `obsidian://benzaiten?file=...&page=...&anchor=...` links back to exact book passages.

## Desktop Keyboard Shortcuts

Press `?` inside Benzaiten at any time to open the built-in shortcut cheatsheet.

| Shortcut | Action |
| :--- | :--- |
| `j` / `k` / `↑` / `↓` | Scroll line or step Reading Ruler |
| `d` / `u` | Half-page scroll down / up |
| `Space` / `Shift+Space` | Next / previous page |
| `h` / `l` / `PageUp` / `PageDown` | Previous / next page (or caret char in caret mode) |
| `gg` / `G` | Jump to start / end of book |
| `:` or `Ctrl+G` | Go to specific page |
| `/` or `Ctrl+F` (`n` / `N`) | Search in book (next / previous match) |
| `Ctrl+Shift+O` | Fuzzy Quick-Jump (TOC, notes, bookmarks) |
| `v` | Toggle Caret Mode; press `v` again to anchor visual selection (`w`/`b`, `)`/`(`, `j`/`k`) |
| `Alt+Click` / `Alt+Shift+Click` | Snap-select sentence / paragraph |
| `1` – `6` | Highlight selection using category slot `1`–`6` |
| `c` | Highlight selection and attach a comment |
| `y` | Copy formatted Markdown citation |
| `r` or `Shift+Drag` | Capture rectangular PNG area snip (PDF) |
| `m` / `'` | Add bookmark / Bookmark quick-switcher |
| `]h` / `[h`, `]n` / `[n`, `]m` / `[m`, `]c` / `[c` | Jump to next / previous highlight, page note, bookmark, or chapter |
| `L` | Toggle PDF Fixed Layout ↔ Liquid Mode |
| `+` / `-` / `0` | Increase / decrease / reset text size (Liquid/EPUB) or zoom (Fixed PDF) |
| `z` | Toggle Zen Mode |
| `Ctrl+Shift+N` or `Tab` | Focus per-page Markdown scratchpad |

## Installation

### From Obsidian Community Plugins (once listed)
1. Open **Settings → Community plugins → Browse**.
2. Search for **Benzaiten**.
3. Click **Install**, then **Enable**.

### Manual Installation ([GitHub Releases](https://github.com/ShamalLakshan/benzaiten/releases))
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest release.
2. Copy them into `<YourVault>/.obsidian/plugins/benzaiten/`.
3. Reload Obsidian and enable **Benzaiten** in **Settings → Community plugins**.

### Via BRAT
1. Install the **BRAT** community plugin in Obsidian.
2. Open **BRAT: Add a beta plugin for testing** and enter `ShamalLakshan/benzaiten`.
3. Enable **Benzaiten** in **Settings → Community plugins**.

## Building & Testing from Source

```bash
git clone https://github.com/ShamalLakshan/benzaiten.git
cd benzaiten
npm install
npm run typecheck
npm run build
npm test
```

If an adjacent `../EReader/.obsidian` Obsidian vault exists on disk, `esbuild.config.mjs` automatically syncs `main.js`, `manifest.json`, and `styles.css` into `../EReader/.obsidian/plugins/benzaiten/` after each build.

## Acknowledgments

- [PDF.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) for client-side PDF parsing and rendering.
- [foliate-js](https://github.com/johnfactotum/foliate-js) for EPUB parsing and reflowable rendering.
- [monkey-around](https://github.com/pjeby/monkey-around)

## License

MIT License — see [LICENSE](LICENSE).
