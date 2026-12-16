import { TextQuoteSelector } from "../types";

export interface TextMatchResult {
  start: number;
  end: number;
  score: number;
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function buildTextQuoteSelector(
  fullText: string,
  startOffset: number,
  endOffset: number,
  contextLen = 24
): TextQuoteSelector {
  const safeStart = Math.max(0, Math.min(startOffset, fullText.length));
  const safeEnd = Math.max(safeStart, Math.min(endOffset, fullText.length));
  const exact = fullText.slice(safeStart, safeEnd);
  const prefix = fullText.slice(Math.max(0, safeStart - contextLen), safeStart);
  const suffix = fullText.slice(safeEnd, Math.min(fullText.length, safeEnd + contextLen));
  return { exact, prefix, suffix };
}

/**
 * Matches a TextQuoteSelector inside a target text stream, first trying exact
 * substring matches scored by prefix/suffix similarity, then whitespace-normalized
 * matching for OCR/reflow resilience.
 */
export function matchTextQuoteSelector(
  haystack: string,
  selector: TextQuoteSelector
): TextMatchResult | null {
  const exact = selector.exact;
  if (!exact) return null;

  // 1. Exact candidate pass (handles repeated phrases via prefix/suffix scoring)
  const candidates: TextMatchResult[] = [];
  let pos = 0;
  while (pos <= haystack.length - exact.length) {
    const idx = haystack.indexOf(exact, pos);
    if (idx === -1) break;
    const score = scoreContext(haystack, idx, idx + exact.length, selector);
    candidates.push({ start: idx, end: idx + exact.length, score });
    pos = idx + 1;
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0];
  }

  // 2. Whitespace-collapsed / case-tolerant fallback pass
  const { collapsed, indexMap } = collapseWhitespaceWithMap(haystack);
  const normExact = normalizeWhitespace(exact);
  if (!normExact) return null;

  const normCandidates: TextMatchResult[] = [];
  let normPos = 0;
  const lowerCollapsed = collapsed.toLowerCase();
  const lowerExact = normExact.toLowerCase();

  while (normPos <= lowerCollapsed.length - lowerExact.length) {
    const idx = lowerCollapsed.indexOf(lowerExact, normPos);
    if (idx === -1) break;
    const origStart = indexMap[idx] ?? 0;
    const endIdx = Math.min(indexMap.length - 1, idx + lowerExact.length - 1);
    const origEnd = (indexMap[endIdx] ?? origStart) + 1;
    const score = scoreContext(haystack, origStart, origEnd, selector) * 0.9;
    normCandidates.push({ start: origStart, end: origEnd, score });
    normPos = idx + 1;
  }

  if (normCandidates.length > 0) {
    normCandidates.sort((a, b) => b.score - a.score);
    return normCandidates[0];
  }

  // 3. Soft-hyphen stripped fallback (matches Liquid Mode de-hyphenated text back to Fixed PDF)
  const dehyphenExact = normExact.replace(/-\s+/g, "");
  if (dehyphenExact.length >= 6) {
    const { collapsed: noHyphenText, indexMap: noHyphenMap } =
      collapseAndStripHyphensWithMap(haystack);
    const idx = noHyphenText.toLowerCase().indexOf(dehyphenExact.toLowerCase());
    if (idx !== -1) {
      const origStart = noHyphenMap[idx] ?? 0;
      const endIdx = Math.min(
        noHyphenMap.length - 1,
        idx + dehyphenExact.length - 1
      );
      const origEnd = (noHyphenMap[endIdx] ?? origStart) + 1;
      return {
        start: origStart,
        end: origEnd,
        score: 0.75,
      };
    }
  }

  return null;
}

function scoreContext(
  haystack: string,
  start: number,
  end: number,
  selector: TextQuoteSelector
): number {
  let score = 1.0;
  if (selector.prefix) {
    const actualPrefix = haystack.slice(
      Math.max(0, start - selector.prefix.length - 8),
      start
    );
    score += suffixMatchRatio(normalizeWhitespace(actualPrefix), normalizeWhitespace(selector.prefix));
  }
  if (selector.suffix) {
    const actualSuffix = haystack.slice(
      end,
      Math.min(haystack.length, end + selector.suffix.length + 8)
    );
    score += prefixMatchRatio(normalizeWhitespace(actualSuffix), normalizeWhitespace(selector.suffix));
  }
  return score;
}

function suffixMatchRatio(a: string, target: string): number {
  if (!target) return 0;
  let matches = 0;
  const len = Math.min(a.length, target.length);
  for (let i = 1; i <= len; i++) {
    if (a[a.length - i].toLowerCase() === target[target.length - i].toLowerCase()) {
      matches++;
    } else {
      break;
    }
  }
  return matches / target.length;
}

function prefixMatchRatio(a: string, target: string): number {
  if (!target) return 0;
  let matches = 0;
  const len = Math.min(a.length, target.length);
  for (let i = 0; i < len; i++) {
    if (a[i].toLowerCase() === target[i].toLowerCase()) {
      matches++;
    } else {
      break;
    }
  }
  return matches / target.length;
}

function collapseWhitespaceWithMap(input: string): {
  collapsed: string;
  indexMap: number[];
} {
  let collapsed = "";
  const indexMap: number[] = [];
  let inSpace = true;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      if (!inSpace && collapsed.length > 0) {
        collapsed += " ";
        indexMap.push(i);
        inSpace = true;
      }
    } else {
      collapsed += ch;
      indexMap.push(i);
      inSpace = false;
    }
  }

  if (collapsed.endsWith(" ")) {
    collapsed = collapsed.slice(0, -1);
    indexMap.pop();
  }

  return { collapsed, indexMap };
}

function collapseAndStripHyphensWithMap(input: string): {
  collapsed: string;
  indexMap: number[];
} {
  const cleaned = input.replace(/-\s+/g, "");
  // Build approximate map over cleaned string
  let collapsed = "";
  const indexMap: number[] = [];
  let rawIdx = 0;
  let i = 0;
  let inSpace = true;

  while (i < input.length) {
    if (input[i] === "-" && i + 1 < input.length && /\s/.test(input[i + 1])) {
      i++;
      while (i < input.length && /\s/.test(input[i])) i++;
      continue;
    }
    const ch = input[i];
    if (/\s/.test(ch)) {
      if (!inSpace && collapsed.length > 0) {
        collapsed += " ";
        indexMap.push(i);
        inSpace = true;
      }
    } else {
      collapsed += ch;
      indexMap.push(i);
      inSpace = false;
    }
    rawIdx++;
    i++;
  }
  void cleaned;
  void rawIdx;
  if (collapsed.endsWith(" ")) {
    collapsed = collapsed.slice(0, -1);
    indexMap.pop();
  }
  return { collapsed, indexMap };
}
