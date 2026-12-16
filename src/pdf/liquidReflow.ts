import { NormalizedRect } from "../types";

export interface PdfRawTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName?: string;
  hasEOL?: boolean;
  mcid?: number | null;
}

export interface PdfStructNode {
  role?: string;
  children?: Array<PdfStructNode | { type?: string; id?: number }>;
}

export interface PdfPageReflowInput {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  items: PdfRawTextItem[];
  structTree?: PdfStructNode | null;
  imageRegions?: NormalizedRect[];
  repeatingHeadersFooters?: Set<string>;
  columnOverride?: "auto" | "1" | "2" | "3";
  scannedThresholdChars?: number;
  fontStyles?: Record<string, { fontFamily?: string }>;
}

export interface LiquidRun {
  text: string;
  itemStart: number;
  itemEnd: number;
  rect: NormalizedRect;
  isBold?: boolean;
  isItalic?: boolean;
}

export type LiquidBlock =
  | {
      kind: "heading";
      level: 1 | 2 | 3 | 4 | 5 | 6;
      runs: LiquidRun[];
      yNorm: number;
    }
  | {
      kind: "paragraph" | "list-item" | "blockquote" | "footnote";
      runs: LiquidRun[];
      yNorm: number;
    }
  | {
      kind: "figure";
      rect: NormalizedRect;
      yNorm: number;
      pageNumber: number;
    };

export interface LiquidPageModel {
  pageNumber: number;
  isImageOnly: boolean;
  charCount: number;
  usedStructTree: boolean;
  detectedColumns: number;
  bodyFontSize: number;
  blocks: LiquidBlock[];
}

interface NormalizedItem {
  index: number;
  str: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  baselineY: number;
  fontSize: number;
  fontName: string;
  mcid: number | null;
  isBold: boolean;
  isItalic: boolean;
}

interface VisualLine {
  items: NormalizedItem[];
  left: number;
  right: number;
  top: number;
  bottom: number;
  baselineY: number;
  fontSize: number;
  text: string;
  columnIdx: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function normalizeTextItems(
  items: PdfRawTextItem[],
  pageWidth: number,
  pageHeight: number,
  fontStyles?: Record<string, { fontFamily?: string }>
): NormalizedItem[] {
  const safeW = Math.max(1, pageWidth);
  const safeH = Math.max(1, pageHeight);
  const out: NormalizedItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it.str !== "string") continue;
    if (it.str.length === 0) continue;

    const m = it.transform && it.transform.length >= 6 ? it.transform : [12, 0, 0, 12, 0, 0];
    const fontSize = Math.max(
      4,
      Math.hypot(m[0], m[1]) || Math.hypot(m[2], m[3]) || it.height || 12
    );
    const x = m[4];
    const yBaselineFromBottom = m[5];
    const w = Math.max(0, it.width || 0);

    const left = clamp01(x / safeW);
    const right = clamp01((x + w) / safeW);
    const baselineY = clamp01(1 - yBaselineFromBottom / safeH);
    const top = clamp01(1 - (yBaselineFromBottom + fontSize * 0.85) / safeH);
    const bottom = clamp01(1 - (yBaselineFromBottom - fontSize * 0.2) / safeH);

    const fontName = it.fontName ?? "";
    const fontFam = fontStyles?.[fontName]?.fontFamily ?? "";
    const fontHint = `${fontName} ${fontFam}`.toLowerCase();
    const isBold = /bold|black|heavy|semibold|demi/.test(fontHint);
    const isItalic = /italic|oblique|slant/.test(fontHint);

    out.push({
      index: i,
      str: it.str,
      left,
      right: Math.max(left, right),
      top,
      bottom: Math.max(top, bottom),
      baselineY,
      fontSize,
      fontName,
      mcid: it.mcid ?? null,
      isBold,
      isItalic,
    });
  }

  return out;
}

/**
 * Analyzes top/bottom 8% margin bands across sampled pages to detect running
 * headers, footers, page numbers, and recurring watermarks.
 */
export function detectRepeatingHeadersFooters(
  pages: Array<{ pageHeight: number; items: PdfRawTextItem[]; pageWidth?: number }>
): Set<string> {
  const counts = new Map<string, number>();
  const pageSets = new Map<string, Set<number>>();
  const edgeLineSets = new Map<string, Set<number>>();

  pages.forEach((p, pageIdx) => {
    const normItems = normalizeTextItems(
      p.items,
      p.pageWidth ?? 612,
      p.pageHeight
    );
    const allLines = groupIntoVisualLines(normItems);
    const topItems = normItems.filter((it) => it.baselineY <= 0.1 && it.str.trim());
    const botItems = normItems.filter((it) => it.baselineY >= 0.9 && it.str.trim());

    const collectBandLines = (bandItems: NormalizedItem[]) => {
      const lines = groupIntoVisualLines(bandItems);
      for (const l of lines) {
        const sig = normalizeHeaderSignature(l.text);
        if (!sig) continue;
        if (!pageSets.has(sig)) pageSets.set(sig, new Set());
        pageSets.get(sig)!.add(pageIdx);
      }
    };

    collectBandLines(topItems);
    collectBandLines(botItems);

    if (allLines.length > 0) {
      for (const edgeLine of [allLines[0], allLines[allLines.length - 1]]) {
        const t = edgeLine.text.trim();
        if (t.length >= 3 && t.length <= 48) {
          const sig = normalizeHeaderSignature(t);
          if (sig) {
            if (!edgeLineSets.has(sig)) edgeLineSets.set(sig, new Set());
            edgeLineSets.get(sig)!.add(pageIdx);
          }
        }
      }
    }
  });

  const minPages = Math.max(2, Math.min(3, Math.ceil(pages.length * 0.2)));
  for (const [sig, set] of pageSets.entries()) {
    counts.set(sig, set.size);
  }

  const repeated = new Set<string>();
  for (const [sig, cnt] of counts.entries()) {
    if (cnt >= minPages || sig === "#") {
      repeated.add(sig);
    }
  }
  const edgeMin = Math.max(2, Math.min(3, Math.ceil(pages.length * 0.25)));
  for (const [sig, set] of edgeLineSets.entries()) {
    if (set.size >= edgeMin) {
      repeated.add(`EDGE:${sig}`);
    }
  }
  return repeated;
}

export function normalizeHeaderSignature(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (/^\d{1,5}$/.test(trimmed)) return "#";
  if (/^(page|p\.)\s*\d+$/i.test(trimmed)) return "#";
  return trimmed
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function groupIntoVisualLines(items: NormalizedItem[]): VisualLine[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.baselineY - b.baselineY) > 0.004) {
      return a.baselineY - b.baselineY;
    }
    return a.left - b.left;
  });

  const lines: VisualLine[] = [];
  for (const item of sorted) {
    if (!item.str.trim() && item.right - item.left < 0.001) continue;

    let placed = false;
    // Try placing onto an existing recent line whose baseline matches and X doesn't jump across columns
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const line = lines[i];
      const tol = Math.max(0.0045, Math.min(line.fontSize, item.fontSize) / 1400);
      if (Math.abs(line.baselineY - item.baselineY) <= tol) {
        // Check if there is a wide column gutter between existing line end and item start
        const gap = item.left - line.right;
        if (gap < 0.06 || item.left < line.right) {
          line.items.push(item);
          line.left = Math.min(line.left, item.left);
          line.right = Math.max(line.right, item.right);
          line.top = Math.min(line.top, item.top);
          line.bottom = Math.max(line.bottom, item.bottom);
          placed = true;
          break;
        }
      }
    }

    if (!placed) {
      lines.push({
        items: [item],
        left: item.left,
        right: item.right,
        top: item.top,
        bottom: item.bottom,
        baselineY: item.baselineY,
        fontSize: item.fontSize,
        text: item.str,
        columnIdx: 0,
      });
    }
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.left - b.left);
    line.text = assembleLineText(line.items);
    // Weighted average font size by non-space char length
    let sizeSum = 0;
    let weightSum = 0;
    for (const it of line.items) {
      const len = it.str.trim().length;
      if (len > 0) {
        sizeSum += it.fontSize * len;
        weightSum += len;
      }
    }
    if (weightSum > 0) {
      line.fontSize = sizeSum / weightSum;
    }
  }

  return lines;
}

function assembleLineText(items: NormalizedItem[]): string {
  if (items.length === 0) return "";
  let out = "";
  let prev: NormalizedItem | null = null;

  for (const it of items) {
    const s = it.str;
    if (!s) continue;
    if (prev) {
      const gap = it.left - prev.right;
      const charSpaceThreshold = Math.max(0.003, (prev.fontSize / 612) * 0.16);
      const needsSpace =
        gap > charSpaceThreshold &&
        !out.endsWith(" ") &&
        !s.startsWith(" ");
      if (needsSpace) {
        out += " ";
      }
    }
    out += s;
    prev = it;
  }

  return out.replace(/\s+/g, " ").trim();
}

function hasDropCapLeadingItem(line: VisualLine, bodyFontSize: number): boolean {
  return (
    line.items.length > 1 &&
    line.items[0].str.trim().length <= 1 &&
    line.items[0].fontSize >= bodyFontSize * 1.25
  );
}

/**
 * Joins raw PDF text items into reading text respecting kerning pairs
 * (e.g. "C" + "ENTRAL" -> "CENTRAL") while inserting spaces on geometric gaps.
 */
export function joinPdfRawItems(items: PdfRawTextItem[]): string {
  let out = "";
  let prev: PdfRawTextItem | null = null;
  for (const it of items) {
    if (!it || typeof it.str !== "string" || it.str.length === 0) continue;
    if (prev) {
      const mPrev = prev.transform ?? [12, 0, 0, 12, 0, 0];
      const mCur = it.transform ?? [12, 0, 0, 12, 0, 0];
      const fs = Math.max(6, Math.hypot(mPrev[0], mPrev[1]) || prev.height || 12);
      const prevRight = mPrev[4] + (prev.width || 0);
      const sameLine = Math.abs(mCur[5] - mPrev[5]) <= fs * 0.5;
      const gap = mCur[4] - prevRight;
      const needsSpace =
        !out.endsWith(" ") &&
        !it.str.startsWith(" ") &&
        (prev.hasEOL || !sameLine || gap > fs * 0.16);
      if (needsSpace) out += " ";
    }
    out += it.str;
    prev = it;
  }
  return out;
}

function computeMedianBodyFontSize(lines: VisualLine[]): number {
  const weights: Array<{ size: number; weight: number }> = [];
  for (const l of lines) {
    const len = l.text.length;
    if (len >= 4) {
      weights.push({ size: l.fontSize, weight: len });
    }
  }
  if (weights.length === 0) return 12;
  weights.sort((a, b) => a.size - b.size);
  const total = weights.reduce((acc, w) => acc + w.weight, 0);
  let running = 0;
  for (const w of weights) {
    running += w.weight;
    if (running >= total / 2) return w.size;
  }
  return weights[Math.floor(weights.length / 2)].size;
}

/**
 * X-axis projection clustering to detect 1, 2, or 3 column intervals.
 * Only detects splits where distinct lines overlap vertically across a clean gutter.
 */
export function detectColumnIntervals(
  lines: VisualLine[],
  columnOverride: "auto" | "1" | "2" | "3" = "auto",
  bodyFontSize?: number
): Array<[number, number]> {
  if (columnOverride === "1" || lines.length < 4) {
    return [[0, 1]];
  }

  if (columnOverride === "2") {
    return [
      [0, 0.5],
      [0.5, 1],
    ];
  }
  if (columnOverride === "3") {
    return [
      [0, 0.333],
      [0.333, 0.666],
      [0.666, 1],
    ];
  }

  const refFont = bodyFontSize ?? computeMedianBodyFontSize(lines);
  // Exclude wide spans and large headings from column gutter detection
  const narrowLines = lines.filter(
    (l) =>
      l.right - l.left < 0.52 &&
      l.text.length >= 4 &&
      l.fontSize <= refFont * 1.15
  );
  if (narrowLines.length < 4) {
    return [[0, 1]];
  }

  // Check if lines actually overlap vertically in distinct horizontal halves/thirds
  let overlapPairs = 0;
  for (let i = 0; i < narrowLines.length; i++) {
    for (let j = i + 1; j < narrowLines.length; j++) {
      const a = narrowLines[i];
      const b = narrowLines[j];
      const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const xDisjoint = a.right < b.left - 0.02 || b.right < a.left - 0.02;
      if (yOverlap > 0 && xDisjoint) {
        overlapPairs++;
      }
    }
  }

  if (overlapPairs < 2) {
    return [[0, 1]];
  }

  // Build 100-bin horizontal occupancy profile from narrowLines
  const bins = new Int32Array(100);
  for (const l of narrowLines) {
    const startBin = Math.max(0, Math.floor(l.left * 100));
    const endBin = Math.min(99, Math.floor(l.right * 100));
    for (let b = startBin; b <= endBin; b++) {
      bins[b]++;
    }
  }

  // Look for gutters (bins with <= 1 occupancy) inside [0.22..0.78]
  const gutters: number[] = [];
  let runStart = -1;
  for (let b = 20; b <= 80; b++) {
    if (bins[b] <= 0) {
      if (runStart === -1) runStart = b;
    } else {
      if (runStart !== -1 && b - runStart >= 2) {
        gutters.push(((runStart + b - 1) / 2) / 100);
      }
      runStart = -1;
    }
  }
  if (runStart !== -1 && 80 - runStart >= 2) {
    gutters.push(((runStart + 80) / 2) / 100);
  }

  if (gutters.length === 0) return [[0, 1]];
  if (gutters.length === 1) {
    return [
      [0, gutters[0]],
      [gutters[0], 1],
    ];
  }
  // Up to 3 columns (2 strongest gutters)
  const g1 = gutters[0];
  const g2 = gutters[gutters.length - 1];
  if (g2 - g1 > 0.18) {
    return [
      [0, g1],
      [g1, g2],
      [g2, 1],
    ];
  }
  return [
    [0, g1],
    [g1, 1],
  ];
}

function mergeDropCapsIntoLines(
  lines: VisualLine[],
  bodyFontSize: number
): VisualLine[] {
  const consumed = new Set<number>();
  const result: VisualLine[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (consumed.has(i)) continue;
    const curr = lines[i];
    const trimmed = curr.text.trim();

    if (
      trimmed.length === 1 &&
      /[A-Za-z0-9]/.test(trimmed) &&
      curr.fontSize >= bodyFontSize * 1.35
    ) {
      // Find immediate adjacent line overlapping vertically just to the right
      let targetIdx = -1;
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const cand = lines[j];
        const yOverlap = Math.min(curr.bottom, cand.bottom) - Math.max(curr.top, cand.top);
        if (
          yOverlap > -0.01 &&
          cand.left >= curr.left &&
          cand.left <= curr.right + 0.04 &&
          cand.columnIdx === curr.columnIdx
        ) {
          targetIdx = j;
          break;
        }
      }
      if (targetIdx !== -1) {
        const target = lines[targetIdx];
        const gap = target.left - curr.right;
        const mergeSpace = gap > 0.008 ? " " : "";
        target.items = [...curr.items, ...target.items].sort((a, b) => a.left - b.left);
        target.left = Math.min(curr.left, target.left);
        target.top = Math.min(curr.top, target.top);
        target.text = `${trimmed}${mergeSpace}${target.text}`;
        consumed.add(i);
        continue;
      }
    }

    result.push(curr);
  }

  return result;
}

function lineToRuns(line: VisualLine, overrideText?: string): LiquidRun[] {
  if (line.items.length === 0) return [];
  const first = line.items[0];
  const last = line.items[line.items.length - 1];
  const itemStart = Math.min(...line.items.map((it) => it.index));
  const itemEnd = Math.max(...line.items.map((it) => it.index));
  return [
    {
      text: overrideText ?? line.text,
      itemStart,
      itemEnd,
      rect: [line.left, line.top, line.right, line.bottom],
      isBold: first.isBold && last.isBold,
      isItalic: first.isItalic && last.isItalic,
    },
  ];
}

function mergeRunsWithHyphenation(
  prevRuns: LiquidRun[],
  nextLine: VisualLine
): LiquidRun[] {
  const nextRuns = lineToRuns(nextLine);
  if (prevRuns.length === 0) return nextRuns;
  if (nextRuns.length === 0) return prevRuns;

  const lastPrev = prevRuns[prevRuns.length - 1];
  const firstNext = nextRuns[0];
  const prevTrimmed = lastPrev.text.trimEnd();
  const nextTrimmed = firstNext.text.trimStart();

  // Strip soft end-of-line hyphens when followed by a lowercase word continuation
  const endsWithWordHyphen =
    /[A-Za-z]{2}-$/.test(prevTrimmed) && /^[a-z]/.test(nextTrimmed);

  if (endsWithWordHyphen) {
    lastPrev.text = prevTrimmed.slice(0, -1);
    return [...prevRuns, ...nextRuns];
  }

  lastPrev.text = `${prevTrimmed} `;
  return [...prevRuns, ...nextRuns];
}

function tryBuildBlocksFromStructTree(
  structTree: PdfStructNode,
  normItems: NormalizedItem[]
): LiquidBlock[] | null {
  const byMcid = new Map<number, NormalizedItem[]>();
  for (const it of normItems) {
    if (it.mcid !== null && it.mcid !== undefined) {
      if (!byMcid.has(it.mcid)) byMcid.set(it.mcid, []);
      byMcid.get(it.mcid)!.push(it);
    }
  }
  if (byMcid.size === 0) return null;

  const blocks: LiquidBlock[] = [];

  const collectItems = (node: PdfStructNode | { type?: string; id?: number }): NormalizedItem[] => {
    const collected: NormalizedItem[] = [];
    if ("id" in node && typeof node.id === "number") {
      const mcidItems = byMcid.get(node.id);
      if (mcidItems) collected.push(...mcidItems);
      return collected;
    }
    const sNode = node as PdfStructNode;
    if (Array.isArray(sNode.children)) {
      for (const child of sNode.children) {
        collected.push(...collectItems(child));
      }
    }
    return collected;
  };

  const walk = (node: PdfStructNode) => {
    const role = (node.role ?? "").toUpperCase();
    const isBlockRole =
      /^H[1-6]?$/.test(role) ||
      role === "P" ||
      role === "LI" ||
      role === "LBODY" ||
      role === "BLOCKQUOTE" ||
      role === "CAPTION";

    if (isBlockRole) {
      const items = collectItems(node);
      if (items.length > 0) {
        const lines = groupIntoVisualLines(items);
        let runs: LiquidRun[] = [];
        for (const l of lines) {
          runs = mergeRunsWithHyphenation(runs, l);
        }
        const fullText = runs.map((r) => r.text).join("").trim();
        if (fullText) {
          const yNorm = lines[0].top;
          if (/^H([1-6])$/.test(role)) {
            const level = Number(role.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6;
            blocks.push({ kind: "heading", level, runs, yNorm });
          } else if (role === "H") {
            blocks.push({ kind: "heading", level: 2, runs, yNorm });
          } else if (role === "LI" || role === "LBODY") {
            blocks.push({ kind: "list-item", runs, yNorm });
          } else if (role === "BLOCKQUOTE") {
            blocks.push({ kind: "blockquote", runs, yNorm });
          } else {
            blocks.push({ kind: "paragraph", runs, yNorm });
          }
        }
      }
      return;
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if ("role" in child || "children" in child) {
          walk(child as PdfStructNode);
        }
      }
    }
  };

  walk(structTree);
  return blocks.length > 0 ? blocks : null;
}

/**
 * Deterministic local reflow pipeline converting a PDF page's raw items,
 * optional structure tree, and raster image regions into clean semantic blocks.
 */
export function buildLiquidPageModel(input: PdfPageReflowInput): LiquidPageModel {
  const scannedThreshold = input.scannedThresholdChars ?? 25;
  const normItems = normalizeTextItems(
    input.items,
    input.pageWidth,
    input.pageHeight,
    input.fontStyles
  );

  const nonWsChars = normItems.reduce(
    (sum, it) => sum + it.str.replace(/\s+/g, "").length,
    0
  );

  // Image-only or sparse cover/illustration page
  if (nonWsChars < scannedThreshold) {
    const figureBlocks: LiquidBlock[] = [];
    const figures = (input.imageRegions ?? []).filter(
      (r) => (r[2] - r[0]) * (r[3] - r[1]) > 0.04
    );
    if (figures.length > 0) {
      for (const rect of figures) {
        figureBlocks.push({
          kind: "figure",
          rect,
          yNorm: rect[1],
          pageNumber: input.pageNumber,
        });
      }
    } else {
      figureBlocks.push({
        kind: "figure",
        rect: [0, 0, 1, 1],
        yNorm: 0,
        pageNumber: input.pageNumber,
      });
    }
    return {
      pageNumber: input.pageNumber,
      isImageOnly: true,
      charCount: nonWsChars,
      usedStructTree: false,
      detectedColumns: 1,
      bodyFontSize: 12,
      blocks: figureBlocks,
    };
  }

  // Tier 1: Tagged PDF structure tree when present & bound via MCID
  if (input.structTree) {
    const structBlocks = tryBuildBlocksFromStructTree(input.structTree, normItems);
    if (structBlocks && structBlocks.length > 0) {
      const merged = interleaveFigures(structBlocks, input.imageRegions, input.pageNumber);
      return {
        pageNumber: input.pageNumber,
        isImageOnly: false,
        charCount: nonWsChars,
        usedStructTree: true,
        detectedColumns: 1,
        bodyFontSize: 12,
        blocks: merged,
      };
    }
  }

  // Tier 2: Heuristic Reflow Engine for untagged PDFs
  let visualLines = groupIntoVisualLines(normItems);

  // Filter running headers, footers, page numbers, and recurring watermarks
  const repeatedSet = input.repeatingHeadersFooters ?? new Set<string>();
  const firstLineRef = visualLines[0];
  const lastLineRef = visualLines[visualLines.length - 1];
  visualLines = visualLines.filter((line) => {
    const sig = normalizeHeaderSignature(line.text);
    const isEdgeLine = line === firstLineRef || line === lastLineRef;
    if (isEdgeLine && repeatedSet.has(`EDGE:${sig}`)) return false;

    const inHeaderFooterBand = line.baselineY <= 0.1 || line.baselineY >= 0.9;
    if (!inHeaderFooterBand) return true;
    if (sig === "#" || repeatedSet.has(sig)) return false;
    return true;
  });

  const bodyFontSize = computeMedianBodyFontSize(visualLines);
  const columns = detectColumnIntervals(
    visualLines,
    input.columnOverride ?? "auto",
    bodyFontSize
  );

  // Assign each line to a column (lines spanning multiple columns go to column -1 full-width)
  const fullWidthLines: VisualLine[] = [];
  const columnBuckets: VisualLine[][] = columns.map(() => []);

  for (const line of visualLines) {
    const midX = (line.left + line.right) / 2;
    const spansMultipleCols =
      columns.length > 1 &&
      columns.filter(([cStart, cEnd]) => line.left < cEnd - 0.03 && line.right > cStart + 0.03)
        .length > 1 &&
      line.right - line.left > 0.5;

    if (spansMultipleCols) {
      line.columnIdx = -1;
      fullWidthLines.push(line);
    } else {
      let colIdx = columns.findIndex(([cStart, cEnd]) => midX >= cStart && midX <= cEnd);
      if (colIdx < 0) colIdx = 0;
      line.columnIdx = colIdx;
      columnBuckets[colIdx].push(line);
    }
  }

  // Order reading flow: top full-width lines -> columns left-to-right -> bottom full-width lines
  const orderedLines: VisualLine[] = [];
  const topFull = fullWidthLines.filter((l) => l.top < 0.35);
  const botFull = fullWidthLines.filter((l) => l.top >= 0.35);

  orderedLines.push(...topFull);
  for (let c = 0; c < columnBuckets.length; c++) {
    const bucket = columnBuckets[c].sort((a, b) => a.baselineY - b.baselineY);
    orderedLines.push(...mergeDropCapsIntoLines(bucket, bodyFontSize));
  }
  orderedLines.push(...botFull);

  const blocks: LiquidBlock[] = [];
  let activeRuns: LiquidRun[] = [];
  let activeKind: "paragraph" | "list-item" | "blockquote" | "footnote" = "paragraph";
  let activeYNorm = 0;
  let prevLine: VisualLine | null = null;

  const flushActive = () => {
    if (activeRuns.length === 0) return;
    const text = activeRuns.map((r) => r.text).join("").trim();
    if (text) {
      blocks.push({
        kind: activeKind,
        runs: activeRuns,
        yNorm: activeYNorm,
      });
    }
    activeRuns = [];
    prevLine = null;
  };

  // Estimate column left edge using 25th percentile so drop caps don't skew indentation
  const colLeftMargins = columns.map((_, cIdx) => {
    const colLefts = orderedLines
      .filter((l) => l.columnIdx === cIdx && l.text.length > 20)
      .map((l) => l.left)
      .sort((a, b) => a - b);
    if (colLefts.length === 0) return columns[cIdx][0] + 0.05;
    return colLefts[Math.floor(colLefts.length * 0.25)];
  });

  for (const line of orderedLines) {
    const text = line.text.trim();
    if (!text) continue;

    const isHeadingBySize =
      line.fontSize >= bodyFontSize * 1.18 &&
      text.length < 160 &&
      !hasDropCapLeadingItem(line, bodyFontSize);
    const isShortAllCapsHeading =
      text.length >= 2 &&
      text.length <= 60 &&
      text === text.toUpperCase() &&
      /[A-Z]/.test(text) &&
      line.fontSize >= bodyFontSize * 0.96 &&
      (!prevLine || line.top - prevLine.bottom > bodyFontSize / input.pageHeight);

    if (isHeadingBySize || isShortAllCapsHeading) {
      flushActive();
      const ratio = line.fontSize / bodyFontSize;
      const level: 1 | 2 | 3 | 4 =
        ratio >= 1.65 ? 1 : ratio >= 1.38 ? 2 : ratio >= 1.18 ? 3 : 4;
      blocks.push({
        kind: "heading",
        level,
        runs: lineToRuns(line),
        yNorm: line.top,
      });
      continue;
    }

    const isFootnote =
      line.fontSize <= bodyFontSize * 0.84 && line.baselineY > 0.72;
    const isListStart = /^([•●▪◦\-*]|\d{1,3}[.)]|\([a-z0-9]{1,3}\))\s+/.test(text);
    const colLeft = line.columnIdx >= 0 ? colLeftMargins[line.columnIdx] : line.left;
    const prevWasDropCap =
      prevLine !== null && hasDropCapLeadingItem(prevLine, bodyFontSize);
    const isIndented = !prevWasDropCap && line.left - colLeft > 0.015;

    const lineHeightNorm = Math.max(0.012, (bodyFontSize * 1.3) / input.pageHeight);
    const verticalGap = prevLine ? line.top - prevLine.bottom : 0;
    const colSwitched = prevLine ? prevLine.columnIdx !== line.columnIdx : false;

    const prevColRight =
      prevLine && prevLine.columnIdx >= 0
        ? Math.max(
            prevLine.right,
            ...orderedLines
              .filter((l) => l.columnIdx === prevLine!.columnIdx)
              .map((l) => l.right)
          )
        : 0.9;
    const prevLineWasShort =
      !prevWasDropCap &&
      prevLine !== null &&
      prevColRight - prevLine.right > 0.14;

    const shouldBreak =
      !prevLine ||
      colSwitched ||
      verticalGap > lineHeightNorm * 0.95 ||
      isListStart ||
      (isIndented && activeRuns.length > 0) ||
      (prevLineWasShort && /^[A-Z“"‘'—(\[]/.test(text)) ||
      (isFootnote && activeKind !== "footnote") ||
      (!isFootnote && activeKind === "footnote");

    if (shouldBreak) {
      flushActive();
      activeKind = isFootnote ? "footnote" : isListStart ? "list-item" : "paragraph";
      activeYNorm = line.top;
      activeRuns = lineToRuns(line);
    } else {
      activeRuns = mergeRunsWithHyphenation(activeRuns, line);
    }
    prevLine = line;
  }

  flushActive();
  const blocksWithFigures = interleaveFigures(blocks, input.imageRegions, input.pageNumber);

  return {
    pageNumber: input.pageNumber,
    isImageOnly: false,
    charCount: nonWsChars,
    usedStructTree: false,
    detectedColumns: columns.length,
    bodyFontSize,
    blocks: blocksWithFigures,
  };
}

function interleaveFigures(
  blocks: LiquidBlock[],
  imageRegions: NormalizedRect[] | undefined,
  pageNumber: number
): LiquidBlock[] {
  if (!imageRegions || imageRegions.length === 0) return blocks;
  const meaningfulFigures = imageRegions.filter((r) => {
    const area = (r[2] - r[0]) * (r[3] - r[1]);
    // Ignore tiny bullet/decoration icons (like 35x25px icons) and full-page white masks
    return area > 0.015 && area < 0.98;
  });
  if (meaningfulFigures.length === 0) return blocks;

  const combined: LiquidBlock[] = [
    ...blocks,
    ...meaningfulFigures.map(
      (rect): LiquidBlock => ({
        kind: "figure",
        rect,
        yNorm: rect[1],
        pageNumber,
      })
    ),
  ];

  // Keep relative vertical reading order between prose blocks and figures
  return combined.sort((a, b) => a.yNorm - b.yNorm);
}
