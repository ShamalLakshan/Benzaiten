import { describe, expect, it } from "vitest";
import {
  createDefaultSidecarDocument,
  mergeSidecarDocuments,
  parseSidecarMarkdown,
  serializeSidecarMarkdown,
} from "../src/persistence/sidecarParser";

describe("sidecarParser Three-Zone Hybrid Markdown", () => {
  it("round-trips frontmatter, callouts, comments, page notes, unmanaged sections, and meta JSON", () => {
    const doc = createDefaultSidecarDocument({
      sourceFileLink: "[[Quantitative_Genetics.pdf]]",
      format: "pdf",
      title: "Introduction to Quantitative Genetics",
      author: "D. S. Falconer",
      contentHash8kb: "sha256:4a91f0c8e27b3d",
      pdfFingerprint: "9f8c2a1e4b7d60c3a5e2f1d8c7b6a594",
      totalPages: 464,
      lastPage: 42,
      lastScrollRatio: 0.34,
      progressPercent: 9.1,
      cropBox: {
        odd: [0.08, 0.07, 0.92, 0.93],
        even: [0.08, 0.07, 0.92, 0.93],
      },
      zoomLevel: 1.25,
      totalReadingMinutes: 185,
      lastOpened: "2026-12-08T14:32:00+05:30",
    });

    doc.overview = "Key reference for variance components and heritability estimation.";
    doc.meta.anchors["hl-a1b2c3"] = {
      id: "hl-a1b2c3",
      type: "highlight",
      category: "concept",
      page: 42,
      rects: [[0.142, 0.312, 0.851, 0.348]],
      textRange: [104, 128],
      selector: {
        exact:
          "The value observed when a character is measured on an individual is the phenotypic value of that individual.",
        prefix: "the basic model. ",
        suffix: " In order to analyze",
      },
      comment: "Link this directly to [[Phenotypic Variance Decomposition]] in chapter 8.",
      created: "2026-12-08T14:20:11Z",
    };
    doc.meta.bookmarks.push({
      id: "bm-1",
      page: 42,
      label: "P = G + E Definition",
      created: "2026-12-08T14:25:00Z",
    });
    doc.sections.push({
      key: "Page 42",
      heading: "Page 42",
      page: 42,
      highlightIds: ["hl-a1b2c3"],
      notes: "- Remember $P = G + E$.\n- Re-check Table 4.1.",
    });
    doc.unmanagedSections = [
      {
        heading: "My Personal Glossary",
        body: "- Additive variance: $V_A$",
      },
    ];

    const md = serializeSidecarMarkdown(doc);
    expect(md).toContain('source_file: "[[Quantitative_Genetics.pdf]]"');
    expect(md).toContain("> [!quote|concept] Core Concept ^hl-a1b2c3");
    expect(md).toContain("### Page Notes");
    expect(md).toContain("## My Personal Glossary");
    expect(md).toContain("<!-- benzaiten-meta");

    const parsed = parseSidecarMarkdown(md);
    expect(parsed.metaParseFailed).toBe(false);
    expect(parsed.document.frontmatter.last_page).toBe(42);
    expect(parsed.document.frontmatter.crop_box?.odd).toEqual([0.08, 0.07, 0.92, 0.93]);
    expect(parsed.document.overview).toContain("variance components");
    expect(parsed.document.meta.anchors["hl-a1b2c3"].comment).toContain(
      "Phenotypic Variance Decomposition"
    );
    expect(parsed.document.meta.bookmarks[0].label).toBe("P = G + E Definition");
    expect(parsed.document.sections.find((s) => s.page === 42)?.notes).toContain(
      "Remember $P = G + E$"
    );
    expect(parsed.document.unmanagedSections?.[0].heading).toBe("My Personal Glossary");
  });

  it("syncs manual markdown comment edits back into anchor metadata and recovers corrupted JSON via fallback", () => {
    const doc = createDefaultSidecarDocument({
      sourceFileLink: "[[Book.pdf]]",
      format: "pdf",
      title: "Book",
      author: "Author",
      contentHash8kb: "sha256:abc",
    });
    doc.meta.anchors["hl-111"] = {
      id: "hl-111",
      type: "highlight",
      category: "question",
      page: 5,
      selector: { exact: "Test quote", prefix: "", suffix: "" },
      comment: "Original comment",
      created: "2026-12-08T10:00:00Z",
    };

    const md = serializeSidecarMarkdown(doc)
      .replace("Original comment", "Edited manually in Obsidian")
      .replace('"version": 1,', '"version": BROKEN_JSON');

    const recovered = parseSidecarMarkdown(md, doc.meta);
    expect(recovered.metaParseFailed).toBe(true);
    expect(recovered.usedFallbackMeta).toBe(true);
    expect(recovered.document.meta.anchors["hl-111"].comment).toBe(
      "Edited manually in Obsidian"
    );
  });

  it("merges multi-device sync documents without dropping highlights", () => {
    const laptop = createDefaultSidecarDocument({
      sourceFileLink: "[[Book.pdf]]",
      format: "pdf",
      title: "Book",
      author: "Author",
      contentHash8kb: "sha256:abc",
      lastPage: 40,
      totalReadingMinutes: 60,
      lastOpened: "2026-12-08T10:00:00Z",
    });
    laptop.meta.anchors["hl-laptop"] = {
      id: "hl-laptop",
      type: "highlight",
      category: "concept",
      page: 12,
      selector: { exact: "Laptop quote", prefix: "", suffix: "" },
      created: "2026-12-08T09:50:00Z",
    };

    const phone = createDefaultSidecarDocument({
      sourceFileLink: "[[Book.pdf]]",
      format: "pdf",
      title: "Book",
      author: "Author",
      contentHash8kb: "sha256:abc",
      lastPage: 55,
      totalReadingMinutes: 85,
      lastOpened: "2026-12-08T12:00:00Z",
    });
    phone.meta.anchors["hl-phone"] = {
      id: "hl-phone",
      type: "highlight",
      category: "quote",
      page: 54,
      selector: { exact: "Phone quote", prefix: "", suffix: "" },
      created: "2026-12-08T11:55:00Z",
    };

    const merged = mergeSidecarDocuments(laptop, phone);
    expect(merged.frontmatter.last_page).toBe(55);
    expect(merged.frontmatter.total_reading_minutes).toBe(85);
    expect(merged.meta.anchors["hl-laptop"]).toBeDefined();
    expect(merged.meta.anchors["hl-phone"]).toBeDefined();
  });
});
