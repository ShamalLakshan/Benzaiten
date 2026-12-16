import { describe, expect, it } from "vitest";
import {
  buildLiquidPageModel,
  detectRepeatingHeadersFooters,
  PdfRawTextItem,
} from "../src/pdf/liquidReflow";

function makeItem(
  str: string,
  x: number,
  yTop: number,
  fontSize = 12,
  width = str.length * fontSize * 0.5,
  pageHeight = 800,
  mcid?: number
): PdfRawTextItem {
  return {
    str,
    transform: [fontSize, 0, 0, fontSize, x, pageHeight - yTop],
    width,
    height: fontSize,
    mcid: mcid ?? null,
  };
}

describe("Client-Side PDF Liquid Mode Reflow Engine", () => {
  it("uses Tier 1 Tagged PDF structTree when marked content IDs are present", () => {
    const items = [
      makeItem("Chapter One", 72, 90, 22, 140, 800, 1),
      makeItem("First tagged paragraph.", 72, 140, 12, 160, 800, 2),
      makeItem("Bullet item one.", 90, 170, 12, 120, 800, 3),
    ];
    const structTree = {
      role: "Document",
      children: [
        { role: "H1", children: [{ type: "content", id: 1 }] },
        { role: "P", children: [{ type: "content", id: 2 }] },
        { role: "LI", children: [{ type: "content", id: 3 }] },
      ],
    };

    const model = buildLiquidPageModel({
      pageNumber: 1,
      pageWidth: 600,
      pageHeight: 800,
      items,
      structTree,
    });

    expect(model.usedStructTree).toBe(true);
    expect(model.blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "list-item"]);
    if (model.blocks[0].kind === "heading") {
      expect(model.blocks[0].level).toBe(1);
      expect(model.blocks[0].runs[0].text).toBe("Chapter One");
    }
  });

  it("linearizes 2-column untagged PDFs, merges lines, strips soft hyphens, and removes headers/footers", () => {
    const pages = [1, 2, 3, 4].map((p) => ({
      pageWidth: 600,
      pageHeight: 800,
      items: [
        makeItem("Journal of Genetics", 72, 35, 9, 120),
        makeItem(`Page ${p}`, 280, 770, 9, 40),
        makeItem("Body line one in column", 72, 120, 12, 180),
      ],
    }));
    const repeated = detectRepeatingHeadersFooters(pages);

    const items: PdfRawTextItem[] = [
      makeItem("Journal of Genetics", 72, 35, 9, 120),
      // Full-width title
      makeItem("Two-Column Study", 180, 80, 20, 220),
      // Left column
      makeItem("Left column starts with a hyphen-", 72, 140, 12, 195),
      makeItem("ated word and continues smoothly.", 72, 158, 12, 195),
      // Right column at overlapping Y
      makeItem("Right column comes second in", 330, 140, 12, 195),
      makeItem("reading order after left column.", 330, 158, 12, 195),
      // Footer page number
      makeItem("42", 295, 770, 9, 16),
    ];

    const model = buildLiquidPageModel({
      pageNumber: 42,
      pageWidth: 600,
      pageHeight: 800,
      items,
      repeatingHeadersFooters: repeated,
    });

    expect(model.usedStructTree).toBe(false);
    expect(model.detectedColumns).toBe(2);

    const texts = model.blocks
      .filter((b): b is Exclude<typeof b, { kind: "figure" }> => b.kind !== "figure")
      .map((b) => b.runs.map((r) => r.text).join(""));

    expect(texts[0]).toBe("Two-Column Study");
    expect(texts[1]).toContain("hyphenated word");
    expect(texts[2]).toContain("Right column comes second");
    expect(texts.join(" ")).not.toContain("Journal of Genetics");
    expect(texts.join(" ")).not.toContain("42");
  });

  it("merges drop caps cleanly onto the first paragraph without turning them into fake headings", () => {
    const items = [
      makeItem("I", 77, 165, 36, 15),
      makeItem("T WAS A BRIGHT cold day in April.", 92, 165, 12, 280),
      makeItem("The clocks were striking thirteen.", 92, 182, 12, 260),
    ];

    const model = buildLiquidPageModel({
      pageNumber: 9,
      pageWidth: 612,
      pageHeight: 792,
      items,
    });

    expect(model.blocks.length).toBe(1);
    expect(model.blocks[0].kind).toBe("paragraph");
    if (model.blocks[0].kind === "paragraph") {
      const full = model.blocks[0].runs.map((r) => r.text).join("");
      expect(full).toContain("IT WAS A BRIGHT cold day in April.");
    }
  });

  it("marks scanned / image-only pages cleanly", () => {
    const model = buildLiquidPageModel({
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      items: [],
      imageRegions: [[0.05, 0.05, 0.95, 0.95]],
      scannedThresholdChars: 25,
    });

    expect(model.isImageOnly).toBe(true);
    expect(model.blocks[0].kind).toBe("figure");
  });
});
