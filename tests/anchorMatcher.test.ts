import { describe, expect, it } from "vitest";
import {
  buildTextQuoteSelector,
  matchTextQuoteSelector,
} from "../src/persistence/anchorMatcher";

describe("anchorMatcher Dual-Anchor Fuzzy Text Matching", () => {
  it("disambiguates identical quotes using surrounding prefix and suffix", () => {
    const pageText =
      "First section: the model holds under equilibrium. Second section: the model holds under selection.";
    const secondStart = pageText.indexOf("the model holds", 40);
    const selector = buildTextQuoteSelector(
      pageText,
      secondStart,
      secondStart + "the model holds".length,
      18
    );

    const match = matchTextQuoteSelector(pageText, selector);
    expect(match).not.toBeNull();
    expect(match!.start).toBe(secondStart);
  });

  it("matches whitespace-normalized text across reflow boundaries", () => {
    const ocrText = "In order to   analyze\n  phenotypic   variance cleanly.";
    const match = matchTextQuoteSelector(ocrText, {
      exact: "analyze phenotypic variance",
      prefix: "order to ",
      suffix: " cleanly",
    });
    expect(match).not.toBeNull();
    expect(ocrText.slice(match!.start, match!.end)).toContain("variance");
  });

  it("matches Liquid Mode de-hyphenated text back onto hyphenated PDF line-wraps", () => {
    const pdfText = "The quantitative genetics of popu-\nlation dynamics is vital.";
    const match = matchTextQuoteSelector(pdfText, {
      exact: "genetics of population dynamics",
      prefix: "quantitative ",
      suffix: " is vital",
    });
    expect(match).not.toBeNull();
    expect(pdfText.slice(match!.start, match!.end)).toContain("popu-");
  });

  it("matches quotes cleanly across paragraph boundaries joined by newlines", () => {
    const liquidText =
      "First paragraph ends cleanly.\nSecond paragraph starts right after it.";
    const match = matchTextQuoteSelector(liquidText, {
      exact: "ends cleanly. Second paragraph starts",
      prefix: "First paragraph ",
      suffix: " right after it.",
    });
    expect(match).not.toBeNull();
    expect(liquidText.slice(match!.start, match!.end)).toBe(
      "ends cleanly.\nSecond paragraph starts"
    );
  });
});
