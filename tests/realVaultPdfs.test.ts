import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  buildLiquidPageModel,
  detectRepeatingHeadersFooters,
  joinPdfRawItems,
  PdfRawTextItem,
} from "../src/pdf/liquidReflow";
import {
  buildTextQuoteSelector,
  matchTextQuoteSelector,
} from "../src/persistence/anchorMatcher";
import { computePartialHash8kb } from "../src/persistence/fingerprint";

const VAULT_ROOT =
  [
    path.resolve(__dirname, "..", "EReader"),
    path.resolve(__dirname, "..", "..", "EReader"),
  ].find((dir) => existsSync(dir)) ?? path.resolve(__dirname, "..", "..", "EReader");

const TEST_BOOKS = [
  {
    relPath: "1984/1984_75th_anniversary_-_George_Orwell.pdf",
    expectedMinPages: 290,
    proseSamplePage: 9,
    expectedPhrase: "cold day in April",
  },
  {
    relPath: "BraveNewWorld/Brave_New_World_-_Aldous_Huxley.pdf",
    expectedMinPages: 200,
    proseSamplePage: 5,
    expectedPhrase: "CENTRAL LONDON HATCHERY",
  },
  {
    relPath:
      "FallOfEmpires/The_Fate_of_Empires_and_Search_for_Survival_-_John_Bagot_Glubb.pdf",
    expectedMinPages: 70,
    proseSamplePage: 9,
    expectedPhrase: "learn by experience",
  },
];

const HAS_LOCAL_VAULT_PDFS = TEST_BOOKS.every((book) =>
  existsSync(path.join(VAULT_ROOT, book.relPath))
);

describe.skipIf(!HAS_LOCAL_VAULT_PDFS)(
  "Integration tests against real EReader vault PDFs",
  () => {
  for (const book of TEST_BOOKS) {
    it(`loads, fingerprints, extracts outline, and reflows ${path.basename(
      book.relPath
    )}`, async () => {
      const fullPath = path.join(VAULT_ROOT, book.relPath);
      const buf = readFileSync(fullPath);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

      const hash = await computePartialHash8kb(ab);
      expect(hash).toMatch(/^sha256:[0-9a-f]{32}$/);

      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(ab),
        useSystemFonts: true,
        verbosity: 0,
      });
      const pdfDoc = await loadingTask.promise;

      try {
        expect(pdfDoc.numPages).toBeGreaterThanOrEqual(book.expectedMinPages);
        expect(pdfDoc.fingerprints?.[0]).toBeTruthy();

        const outline = await pdfDoc.getOutline();
        expect(Array.isArray(outline)).toBe(true);
        expect(outline.length).toBeGreaterThan(0);

        // Page 1 is a cover image across all three books -> handled cleanly as image-only page
        const p1 = await pdfDoc.getPage(1);
        const vp1 = p1.getViewport({ scale: 1 });
        const tc1 = await p1.getTextContent();
        const coverModel = buildLiquidPageModel({
          pageNumber: 1,
          pageWidth: vp1.width,
          pageHeight: vp1.height,
          items: tc1.items as PdfRawTextItem[],
        });
        expect(coverModel.isImageOnly).toBe(true);

        // Sample repeating headers/footers across pages 4..12
        const samplePages = [];
        for (let p = 4; p <= Math.min(12, pdfDoc.numPages); p++) {
          const pg = await pdfDoc.getPage(p);
          const vp = pg.getViewport({ scale: 1 });
          const tc = await pg.getTextContent();
          samplePages.push({
            pageWidth: vp.width,
            pageHeight: vp.height,
            items: tc.items as PdfRawTextItem[],
          });
        }
        const repeated = detectRepeatingHeadersFooters(samplePages);

        // Verify Liquid Mode reflow & dual-anchor text matching on prose page
        const prosePage = await pdfDoc.getPage(book.proseSamplePage);
        const proseVp = prosePage.getViewport({ scale: 1 });
        const proseTc = await prosePage.getTextContent();
        const proseModel = buildLiquidPageModel({
          pageNumber: book.proseSamplePage,
          pageWidth: proseVp.width,
          pageHeight: proseVp.height,
          items: proseTc.items as PdfRawTextItem[],
          repeatingHeadersFooters: repeated,
          fontStyles: proseTc.styles,
        });

        expect(proseModel.isImageOnly).toBe(false);
        expect(proseModel.blocks.length).toBeGreaterThan(0);

        const joinedLiquidText = proseModel.blocks
          .filter((b): b is Exclude<typeof b, { kind: "figure" }> => b.kind !== "figure")
          .map((b) => b.runs.map((r) => r.text).join(""))
          .join("\n");

        expect(joinedLiquidText).toContain(book.expectedPhrase);
        expect(joinedLiquidText).not.toContain("OceanofPDF.com");

        // Verify cross-mode fuzzy selector match back against raw PDF text
        const idx = joinedLiquidText.indexOf(book.expectedPhrase);
        const selector = buildTextQuoteSelector(
          joinedLiquidText,
          idx,
          idx + book.expectedPhrase.length
        );
        const rawJoined = joinPdfRawItems(proseTc.items as PdfRawTextItem[]);
        const backMatch = matchTextQuoteSelector(rawJoined, selector);
        expect(backMatch).not.toBeNull();
      } finally {
        await pdfDoc.cleanup();
        await loadingTask.destroy();
      }
    });
  }
});
