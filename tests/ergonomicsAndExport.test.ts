import { describe, expect, it } from "vitest";
import {
  BUILTIN_PALETTES,
  computeContrastRatio,
  resolveEffectiveFontSizePx,
} from "../src/ergonomics/palettes";
import {
  buildDeepLinkUri,
  exportFilteredHighlightsMarkdown,
  formatCitation,
} from "../src/export/citationFormatter";
import { KeyboardCaretController } from "../src/interaction/keyboardCaret";
import { chooseMobileSelectionDock } from "../src/interaction/mobileLayout";
import { DEFAULT_SETTINGS } from "../src/settings/defaultSettings";
import { BookAnchor } from "../src/types";

describe("Palettes, Citations, Study Export & Keyboard Caret", () => {
  it("ensures all built-in palettes maintain WCAG AA >= 7:1 contrast ratio", () => {
    for (const pal of Object.values(BUILTIN_PALETTES)) {
      const ratio = computeContrastRatio(pal.background, pal.foreground);
      expect(ratio).toBeGreaterThanOrEqual(7.0);
    }
  });

  it("formats citations and exports filtered study notes cleanly", () => {
    const citation = formatCitation(DEFAULT_SETTINGS.citationTemplate, {
      quote: "Phenotypic value equals genotypic plus environmental value.",
      title: "Quantitative Genetics",
      author: "D. S. Falconer",
      location: "p. 42",
      page: 42,
      sidecarFile: "Quantitative_Genetics.notes.md",
      anchorId: "hl-abc123",
      sourceFile: "Books/Quantitative_Genetics.pdf",
    });

    expect(citation).toContain("[[Quantitative_Genetics.notes.md#^hl-abc123|Source]]");
    expect(citation).toContain("D. S. Falconer");

    const anchors: BookAnchor[] = [
      {
        id: "hl-1",
        type: "highlight",
        category: "concept",
        page: 10,
        selector: { exact: "Concept one", prefix: "", suffix: "" },
        comment: "Important foundation",
        created: "2026-12-08T10:00:00Z",
      },
      {
        id: "hl-2",
        type: "highlight",
        category: "quote",
        page: 35,
        selector: { exact: "Quote two", prefix: "", suffix: "" },
        created: "2026-12-08T10:05:00Z",
      },
    ];

    const exported = exportFilteredHighlightsMarkdown({
      title: "Test Book",
      author: "Author",
      sourceFilePath: "Test Book.pdf",
      sidecarFileName: "Test Book.notes.md",
      anchors,
      categories: DEFAULT_SETTINGS.highlightCategories,
      template: DEFAULT_SETTINGS.exportTemplate,
      selectedCategoryIds: new Set(["concept"]),
      onlyWithComments: true,
    });

    expect(exported).toContain("Concept one");
    expect(exported).toContain("Important foundation");
    expect(exported).not.toContain("Quote two");

    const uri = buildDeepLinkUri("benzaiten", "Books/Test.pdf", {
      page: 42,
      anchorId: "hl-1",
    });
    expect(uri).toContain("obsidian://benzaiten?");
    expect(uri).toContain("page=42");
    expect(uri).toContain("anchor=hl-1");
  });

  it("drives KeyboardCaretController char/word/sentence stepping and visual selection", () => {
    const container = document.createElement("div");
    const textRoot = document.createElement("div");
    const p = document.createElement("p");
    p.textContent = "First sentence here. Second sentence follows quickly.";
    textRoot.appendChild(p);
    container.appendChild(textRoot);
    document.body.appendChild(container);

    // Mock Range.getClientRects in JSDOM so caret positioning works deterministically
    Range.prototype.getClientRects = function () {
      return [new DOMRect(10, 20, 8, 16)] as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = function () {
      return new DOMRect(10, 20, 80, 16);
    };

    const caret = new KeyboardCaretController({
      getTextRoot: () => textRoot,
      getDocument: () => document,
      getWindow: () => window,
      getViewportContainer: () => container,
    });

    // Enter caret mode
    expect(caret.toggleOrAnchor()).toEqual({
      caretMode: true,
      visualAnchored: false,
    });

    // Anchor visual selection
    expect(caret.toggleOrAnchor()).toEqual({
      caretMode: true,
      visualAnchored: true,
    });

    caret.stepWord(1);
    caret.stepWord(1);
    const sel1 = window.getSelection()?.toString() ?? "";
    expect(sel1.trim()).toBe("First sentence");

    caret.stepSentence(1);
    const sel2 = window.getSelection()?.toString() ?? "";
    expect(sel2).toContain("First sentence here.");

    caret.exit();
    expect(caret.isActive()).toBe(false);
    expect(window.getSelection()?.toString()).toBe("");
    container.remove();
  });

  it("docks the mobile selection pill away from Android/iOS native copy menus and defaults to immersive reading", () => {
    expect(DEFAULT_SETTINGS.mobileImmersiveMode).toBe(true);

    const wrapHeight = 720;
    // Upper-middle selection (Android bar spawns above it): dock at bottom
    expect(chooseMobileSelectionDock(270, 315, wrapHeight)).toBe("bottom");
    // Very top selection (Android bar flips below selection): dock at bottom
    expect(chooseMobileSelectionDock(45, 95, wrapHeight)).toBe("bottom");
    // Lower-half selection (Android bar spawns directly above it): dock cleanly at top
    expect(chooseMobileSelectionDock(460, 520, wrapHeight)).toBe("top");

    // Effective reflow font sizing clamps cleanly across Liquid PDF and EPUB zoom
    expect(resolveEffectiveFontSizePx(18, 1.0)).toBe(18);
    expect(resolveEffectiveFontSizePx(18, 1.3)).toBe(23);
    expect(resolveEffectiveFontSizePx(10, 0.5)).toBe(11);
    expect(resolveEffectiveFontSizePx(32, 2.0)).toBe(40);
  });
});
