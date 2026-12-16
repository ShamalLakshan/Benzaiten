import {
  DEFAULT_HIGHLIGHT_CATEGORIES,
  SIDECAR_META_PREFIX,
  SIDECAR_META_SUFFIX,
  SIDECAR_SCHEMA_VERSION,
} from "../constants";
import {
  BookAnchor,
  BookBookmark,
  BookFormat,
  CropBoxPair,
  HighlightCategory,
  ReadingStatus,
  SidecarDocument,
  SidecarFrontmatter,
  SidecarMetaPayload,
  SidecarPageSection,
  ViewMode,
} from "../types";

export interface ParseSidecarResult {
  document: SidecarDocument;
  metaParseFailed: boolean;
  usedFallbackMeta: boolean;
}

export function createDefaultSidecarDocument(params: {
  sourceFileLink: string;
  format: BookFormat;
  title: string;
  author: string;
  contentHash8kb: string;
  pdfFingerprint?: string | null;
  epubIdentifier?: string | null;
  totalPages?: number | null;
  lastPage?: number | null;
  lastCfi?: string | null;
  lastScrollRatio?: number;
  progressPercent?: number;
  viewMode?: ViewMode;
  cropBox?: CropBoxPair | null;
  zoomLevel?: number;
  totalReadingMinutes?: number;
  readingStatus?: ReadingStatus;
  lastOpened?: string;
}): SidecarDocument {
  const now = params.lastOpened ?? new Date().toISOString();
  return {
    frontmatter: {
      book_reader_schema: SIDECAR_SCHEMA_VERSION,
      source_file: params.sourceFileLink,
      format: params.format,
      pdf_fingerprint: params.pdfFingerprint ?? null,
      epub_identifier: params.epubIdentifier ?? null,
      content_hash_8kb: params.contentHash8kb,
      title: params.title,
      author: params.author,
      reading_status: params.readingStatus ?? "reading",
      last_page: params.lastPage ?? (params.format === "pdf" ? 1 : null),
      total_pages: params.totalPages ?? null,
      last_cfi: params.lastCfi ?? null,
      last_scroll_ratio: Number((params.lastScrollRatio ?? 0).toFixed(4)),
      progress_percent: Number((params.progressPercent ?? 0).toFixed(1)),
      view_mode: params.viewMode ?? "fixed",
      crop_box: params.cropBox ?? null,
      zoom_level: Number((params.zoomLevel ?? 1.0).toFixed(2)),
      total_reading_minutes: Math.round(params.totalReadingMinutes ?? 0),
      last_opened: now,
      tags: ["book-notes"],
    },
    overview: "",
    sections: [],
    meta: {
      version: SIDECAR_SCHEMA_VERSION,
      anchors: {},
      bookmarks: [],
    },
  };
}

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "null" || trimmed === "~" || trimmed === "") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
      : inner.replace(/''/g, "'");
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(",").map((part) => parseYamlScalar(part));
    }
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed;
}

export function parseYamlFrontmatterBlock(yamlText: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = yamlText.split(/\r?\n/);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) {
      i++;
      continue;
    }
    const keyMatch = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
    if (!keyMatch) {
      i++;
      continue;
    }

    const key = keyMatch[1];
    const rest = keyMatch[2].trim();

    if (rest.length > 0) {
      result[key] = parseYamlScalar(rest);
      i++;
      continue;
    }

    // Nested list or nested object block
    const children: string[] = [];
    let j = i + 1;
    while (j < lines.length && (/^\s+/.test(lines[j]) || !lines[j].trim())) {
      if (lines[j].trim()) children.push(lines[j]);
      j++;
    }

    if (children.length === 0) {
      result[key] = null;
    } else if (children[0].trim().startsWith("- ")) {
      result[key] = children.map((c) => parseYamlScalar(c.trim().slice(2)));
    } else {
      const nested: Record<string, unknown> = {};
      for (const child of children) {
        const subMatch = /^\s+([A-Za-z0-9_.-]+):\s*(.*)$/.exec(child);
        if (subMatch) {
          nested[subMatch[1]] = parseYamlScalar(subMatch[2]);
        }
      }
      result[key] = nested;
    }
    i = j;
  }

  return result;
}

function formatYamlString(val: string): string {
  const escaped = val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function serializeFrontmatter(fm: SidecarFrontmatter): string {
  const lines: string[] = ["---"];
  const orderedKeys: string[] = [
    "book_reader_schema",
    "source_file",
    "format",
    "pdf_fingerprint",
    "epub_identifier",
    "content_hash_8kb",
    "title",
    "author",
    "reading_status",
    "last_page",
    "total_pages",
    "last_cfi",
    "last_scroll_ratio",
    "progress_percent",
    "view_mode",
    "crop_box",
    "zoom_level",
    "total_reading_minutes",
    "last_opened",
    "tags",
  ];

  const writeEntry = (key: string, value: unknown) => {
    if (value === undefined) return;
    if (value === null) {
      lines.push(`${key}: null`);
    } else if (typeof value === "boolean" || typeof value === "number") {
      lines.push(`${key}: ${value}`);
    } else if (typeof value === "string") {
      // Keep ISO timestamps and plain enums clean, quote strings with special YAML chars
      const needsQuotes =
        key === "source_file" ||
        key === "pdf_fingerprint" ||
        key === "epub_identifier" ||
        key === "content_hash_8kb" ||
        key === "title" ||
        key === "author" ||
        key === "last_cfi" ||
        /[:#\[\]{},&*!|>'"%@`]/.test(value) ||
        value === "" ||
        /^\s|\s$/.test(value);
      lines.push(`${key}: ${needsQuotes ? formatYamlString(value) : value}`);
    } else if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) {
          if (typeof item === "string") {
            lines.push(
              `  - ${/[:#\[\]{},]/.test(item) ? formatYamlString(item) : item}`
            );
          } else {
            lines.push(`  - ${JSON.stringify(item)}`);
          }
        }
      }
    } else if (typeof value === "object") {
      lines.push(`${key}:`);
      for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
        if (Array.isArray(subVal)) {
          lines.push(`  ${subKey}: [${subVal.map((n) => Number(n)).join(", ")}]`);
        } else if (subVal === null) {
          lines.push(`  ${subKey}: null`);
        } else if (typeof subVal === "string") {
          lines.push(`  ${subKey}: ${formatYamlString(subVal)}`);
        } else {
          lines.push(`  ${subKey}: ${String(subVal)}`);
        }
      }
    }
  };

  const written = new Set<string>();
  for (const key of orderedKeys) {
    if (key in fm) {
      writeEntry(key, fm[key]);
      written.add(key);
    }
  }
  for (const [key, val] of Object.entries(fm)) {
    if (!written.has(key)) {
      writeEntry(key, val);
    }
  }

  lines.push("---");
  return lines.join("\n");
}

function normalizeFrontmatter(raw: Record<string, unknown>): SidecarFrontmatter {
  const tagsRaw = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t))
    : ["book-notes"];
  const cropRaw = raw.crop_box as Record<string, unknown> | null | undefined;
  let cropBox: CropBoxPair | null = null;
  if (
    cropRaw &&
    typeof cropRaw === "object" &&
    Array.isArray(cropRaw.odd) &&
    cropRaw.odd.length === 4 &&
    Array.isArray(cropRaw.even) &&
    cropRaw.even.length === 4
  ) {
    cropBox = {
      odd: cropRaw.odd.map(Number) as [number, number, number, number],
      even: cropRaw.even.map(Number) as [number, number, number, number],
    };
  }

  return {
    ...raw,
    book_reader_schema: Number(raw.book_reader_schema ?? SIDECAR_SCHEMA_VERSION),
    source_file: String(raw.source_file ?? ""),
    format: raw.format === "epub" ? "epub" : "pdf",
    pdf_fingerprint:
      typeof raw.pdf_fingerprint === "string" ? raw.pdf_fingerprint : null,
    epub_identifier:
      typeof raw.epub_identifier === "string" ? raw.epub_identifier : null,
    content_hash_8kb: String(raw.content_hash_8kb ?? ""),
    title: String(raw.title ?? "Untitled Book"),
    author: String(raw.author ?? ""),
    reading_status: (raw.reading_status as ReadingStatus) ?? "reading",
    last_page:
      typeof raw.last_page === "number" ? raw.last_page : null,
    total_pages:
      typeof raw.total_pages === "number" ? raw.total_pages : null,
    last_cfi: typeof raw.last_cfi === "string" ? raw.last_cfi : null,
    last_scroll_ratio: Number(raw.last_scroll_ratio ?? 0),
    progress_percent: Number(raw.progress_percent ?? 0),
    view_mode: raw.view_mode === "liquid" ? "liquid" : "fixed",
    crop_box: cropBox,
    zoom_level: Number(raw.zoom_level ?? 1.0),
    total_reading_minutes: Number(raw.total_reading_minutes ?? 0),
    last_opened: String(raw.last_opened ?? new Date().toISOString()),
    tags: tagsRaw,
  };
}

function extractBodyBlocks(
  bodyWithoutMeta: string,
  meta: SidecarMetaPayload
): {
  preamble: string;
  overview: string;
  sections: SidecarPageSection[];
  unmanagedSections: Array<{ heading: string; body: string }>;
} {
  const lines = bodyWithoutMeta.split(/\r?\n/);
  const preambleLines: string[] = [];
  let overview = "";
  const sections: SidecarPageSection[] = [];
  const unmanagedSections: Array<{ heading: string; body: string }> = [];

  type BlockAccum = { heading: string; lines: string[] };
  const h2Blocks: BlockAccum[] = [];
  let current: BlockAccum | null = null;

  for (const line of lines) {
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      current = { heading: h2[1].trim(), lines: [] };
      h2Blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  for (const block of h2Blocks) {
    const rawContent = block.lines.join("\n").trim();
    if (block.heading.toLowerCase() === "book overview") {
      overview = rawContent;
      continue;
    }

    const pageMatch = /^Page\s+(\d+)$/i.exec(block.heading);
    const hasManagedMarkers =
      Boolean(pageMatch) ||
      /^###\s+(Page Notes|Chapter Notes)\s*$/m.test(rawContent) ||
      /\^(hl|snip)-[A-Za-z0-9_-]+/m.test(rawContent) ||
      Object.values(meta.anchors).some(
        (a) =>
          (a.page !== undefined && `Page ${a.page}` === block.heading) ||
          (a.cfi && block.heading.startsWith("Chapter"))
      );

    if (!hasManagedMarkers) {
      unmanagedSections.push({ heading: block.heading, body: rawContent });
      continue;
    }

    // Parse callout comments and ### Page Notes / Chapter Notes
    const sectionLines = block.lines;
    const notesHeadingIdx = sectionLines.findIndex((l) =>
      /^###\s+(Page Notes|Chapter Notes)\s*$/i.test(l.trim())
    );
    const aboveNotesLines =
      notesHeadingIdx >= 0 ? sectionLines.slice(0, notesHeadingIdx) : sectionLines;
    const notesLines =
      notesHeadingIdx >= 0 ? sectionLines.slice(notesHeadingIdx + 1) : [];

    // Extract highlight IDs and sync inline comments edited manually in markdown
    const foundIds: string[] = [];
    const nonHighlightAboveLines: string[] = [];

    let idx = 0;
    while (idx < aboveNotesLines.length) {
      const line = aboveNotesLines[idx];
      const anchorStart = /^>\s+\[![^\]]+\].*\^((?:hl|snip)-[A-Za-z0-9_-]+)\s*$/.exec(
        line.trim()
      );
      if (anchorStart) {
        const anchorId = anchorStart[1];
        foundIds.push(anchorId);
        const calloutLines: string[] = [line];
        idx++;
        while (idx < aboveNotesLines.length && aboveNotesLines[idx].trimStart().startsWith(">")) {
          calloutLines.push(aboveNotesLines[idx]);
          idx++;
        }
        // Sync edited **Comment:** back into anchor if present
        const commentIdx = calloutLines.findIndex((cl) =>
          /^>\s*\*\*Comment:\*\*/i.test(cl.trim())
        );
        if (commentIdx >= 0 && meta.anchors[anchorId]) {
          const firstComment = calloutLines[commentIdx]
            .replace(/^>\s*\*\*Comment:\*\*\s*/i, "")
            .trim();
          const extraCommentLines = calloutLines
            .slice(commentIdx + 1)
            .map((cl) => cl.replace(/^>\s?/, ""));
          const fullComment = [firstComment, ...extraCommentLines]
            .join("\n")
            .trim();
          meta.anchors[anchorId].comment = fullComment || undefined;
        }
      } else {
        // Check if line references an anchor image embed or standalone anchor id
        const refMatch = /\^((?:hl|snip)-[A-Za-z0-9_-]+)/.exec(line);
        if (refMatch) {
          foundIds.push(refMatch[1]);
        } else if (line.trim() !== "") {
          // Keep user prose/images written inside the section outside managed callouts
          if (!/^!\[\[.*\]\]$/.test(line.trim())) {
            nonHighlightAboveLines.push(line);
          }
        }
        idx++;
      }
    }

    sections.push({
      key: pageMatch ? `Page ${Number(pageMatch[1])}` : block.heading,
      heading: block.heading,
      page: pageMatch ? Number(pageMatch[1]) : undefined,
      highlightIds: foundIds,
      notes: notesLines.join("\n").trim(),
      rawExtraBeforeNotes: nonHighlightAboveLines.join("\n").trim() || undefined,
    });
  }

  return {
    preamble: preambleLines.join("\n").trim(),
    overview,
    sections,
    unmanagedSections,
  };
}

export function parseSidecarMarkdown(
  markdown: string,
  fallbackMeta?: SidecarMetaPayload
): ParseSidecarResult {
  let frontmatterRaw: Record<string, unknown> = {};
  let rest = markdown;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (fmMatch) {
    frontmatterRaw = parseYamlFrontmatterBlock(fmMatch[1]);
    rest = markdown.slice(fmMatch[0].length);
  }

  let meta: SidecarMetaPayload = {
    version: SIDECAR_SCHEMA_VERSION,
    anchors: {},
    bookmarks: [],
  };
  let metaParseFailed = false;
  let usedFallbackMeta = false;
  let bodyWithoutMeta = rest;

  const metaRegex = new RegExp(
    `${escapeRegex(SIDECAR_META_PREFIX)}\\s*([\\s\\S]*?)\\s*${escapeRegex(SIDECAR_META_SUFFIX)}\\s*$`,
    "m"
  );
  const metaMatch = metaRegex.exec(rest);
  if (metaMatch) {
    bodyWithoutMeta = rest.slice(0, metaMatch.index).trimEnd();
    try {
      const parsed = JSON.parse(metaMatch[1].trim()) as Partial<SidecarMetaPayload>;
      meta = {
        version: Number(parsed.version ?? SIDECAR_SCHEMA_VERSION),
        anchors:
          parsed.anchors && typeof parsed.anchors === "object"
            ? parsed.anchors
            : {},
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
      };
    } catch {
      metaParseFailed = true;
      if (fallbackMeta) {
        meta = JSON.parse(JSON.stringify(fallbackMeta)) as SidecarMetaPayload;
        usedFallbackMeta = true;
      }
    }
  } else if (fallbackMeta && Object.keys(fallbackMeta.anchors).length > 0) {
    meta = JSON.parse(JSON.stringify(fallbackMeta)) as SidecarMetaPayload;
    usedFallbackMeta = true;
  }

  const frontmatter = normalizeFrontmatter(frontmatterRaw);
  const bodyData = extractBodyBlocks(bodyWithoutMeta, meta);

  return {
    document: {
      frontmatter,
      overview: bodyData.overview,
      sections: bodyData.sections,
      meta,
      preamble: bodyData.preamble || undefined,
      unmanagedSections:
        bodyData.unmanagedSections.length > 0
          ? bodyData.unmanagedSections
          : undefined,
    },
    metaParseFailed,
    usedFallbackMeta,
  };
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getCategoryLookup(
  categories: readonly HighlightCategory[] = DEFAULT_HIGHLIGHT_CATEGORIES
): Map<string, HighlightCategory> {
  const map = new Map<string, HighlightCategory>();
  for (const c of categories) {
    map.set(c.id, c);
  }
  return map;
}

export function renderAnchorCallout(
  anchor: BookAnchor,
  categories: readonly HighlightCategory[] = DEFAULT_HIGHLIGHT_CATEGORIES
): string {
  const catMap = getCategoryLookup(categories);
  const category = catMap.get(anchor.category) ?? categories[0];
  const calloutType = category?.calloutType ?? "quote|concept";
  const label = category?.label ?? "Highlight";

  const lines: string[] = [];
  if (anchor.type === "snip") {
    lines.push(`> [!${calloutType}] Area Snip (${label}) ^${anchor.id}`);
    if (anchor.imagePath) {
      lines.push(`> ![[${anchor.imagePath}]]`);
    } else if (anchor.rects && anchor.rects[0]) {
      const [l, t, r, b] = anchor.rects[0].map((v) => v.toFixed(3));
      lines.push(`> Region: [${l}, ${t}, ${r}, ${b}]`);
    }
  } else {
    lines.push(`> [!${calloutType}] ${label} ^${anchor.id}`);
    const quoteText = (anchor.selector?.exact ?? "").trim();
    const quoteLines = quoteText.split(/\r?\n/);
    quoteLines.forEach((ql, idx) => {
      const prefix = idx === 0 ? '"' : "";
      const suffix = idx === quoteLines.length - 1 ? '"' : "";
      lines.push(`> ${prefix}${ql}${suffix}`);
    });
  }

  if (anchor.comment && anchor.comment.trim()) {
    lines.push(">");
    const commentLines = anchor.comment.trim().split(/\r?\n/);
    commentLines.forEach((cl, idx) => {
      if (idx === 0) {
        lines.push(`> **Comment:** ${cl}`);
      } else {
        lines.push(`> ${cl}`);
      }
    });
  }

  return lines.join("\n");
}

export function serializeSidecarMarkdown(
  doc: SidecarDocument,
  categories: readonly HighlightCategory[] = DEFAULT_HIGHLIGHT_CATEGORIES
): string {
  const parts: string[] = [serializeFrontmatter(doc.frontmatter)];

  if (doc.preamble && doc.preamble.trim()) {
    parts.push("", doc.preamble.trim());
  }

  parts.push("", "## Book Overview");
  if (doc.overview.trim()) {
    parts.push(doc.overview.trim());
  }

  // Group anchors by section key (`Page N` or `Chapter ...` or `Bookmarks / Unlocated`)
  const anchorsBySection = new Map<string, BookAnchor[]>();
  const existingSectionMap = new Map<string, SidecarPageSection>();
  for (const sec of doc.sections) {
    existingSectionMap.set(sec.key, { ...sec, highlightIds: [] });
  }

  for (const anchor of Object.values(doc.meta.anchors)) {
    let secKey: string;
    if (anchor.page !== undefined && anchor.page !== null) {
      secKey = `Page ${anchor.page}`;
    } else if (anchor.cfi) {
      // Find an existing section that already referenced this anchor ID, else fallback
      const owning = doc.sections.find((s) => s.highlightIds.includes(anchor.id));
      secKey = owning ? owning.key : "Highlights";
    } else {
      secKey = "Highlights";
    }

    if (!anchorsBySection.has(secKey)) {
      anchorsBySection.set(secKey, []);
    }
    anchorsBySection.get(secKey)!.push(anchor);

    if (!existingSectionMap.has(secKey)) {
      const pageNum = /^Page\s+(\d+)$/i.exec(secKey);
      existingSectionMap.set(secKey, {
        key: secKey,
        heading: secKey,
        page: pageNum ? Number(pageNum[1]) : undefined,
        highlightIds: [],
        notes: "",
      });
    }
  }

  // Sort sections cleanly: numeric pages ascending, then non-numeric sections
  const sortedSections = Array.from(existingSectionMap.values()).sort((a, b) => {
    if (a.page !== undefined && b.page !== undefined) return a.page - b.page;
    if (a.page !== undefined) return -1;
    if (b.page !== undefined) return 1;
    return a.heading.localeCompare(b.heading);
  });

  for (const sec of sortedSections) {
    const secAnchors = (anchorsBySection.get(sec.key) ?? []).sort((a, b) => {
      const ay = a.rects?.[0]?.[1] ?? 0;
      const by = b.rects?.[0]?.[1] ?? 0;
      if (ay !== by) return ay - by;
      return a.created.localeCompare(b.created);
    });

    // Skip completely empty auto-created sections
    if (
      secAnchors.length === 0 &&
      !sec.notes.trim() &&
      !(sec.rawExtraBeforeNotes && sec.rawExtraBeforeNotes.trim())
    ) {
      continue;
    }

    parts.push("", `## ${sec.heading}`);

    for (const anchor of secAnchors) {
      parts.push("", renderAnchorCallout(anchor, categories));
    }

    if (sec.rawExtraBeforeNotes && sec.rawExtraBeforeNotes.trim()) {
      parts.push("", sec.rawExtraBeforeNotes.trim());
    }

    if (sec.notes.trim()) {
      const notesHeading =
        doc.frontmatter.format === "epub" && sec.page === undefined
          ? "### Chapter Notes"
          : "### Page Notes";
      parts.push("", notesHeading, sec.notes.trim());
    }
  }

  if (doc.unmanagedSections) {
    for (const extra of doc.unmanagedSections) {
      parts.push("", `## ${extra.heading}`);
      if (extra.body.trim()) {
        parts.push(extra.body.trim());
      }
    }
  }

  const metaJson = JSON.stringify(doc.meta, null, 2);
  parts.push("", SIDECAR_META_PREFIX, metaJson, SIDECAR_META_SUFFIX, "");

  return parts.join("\n");
}

/**
 * Merges two SidecarDocuments (e.g. from multi-device sync) without dropping
 * anchors or overwriting newer reading positions.
 */
export function mergeSidecarDocuments(
  localDoc: SidecarDocument,
  remoteDoc: SidecarDocument
): SidecarDocument {
  const localTime = Date.parse(localDoc.frontmatter.last_opened) || 0;
  const remoteTime = Date.parse(remoteDoc.frontmatter.last_opened) || 0;
  const newerFm = remoteTime > localTime ? remoteDoc.frontmatter : localDoc.frontmatter;
  const olderFm = remoteTime > localTime ? localDoc.frontmatter : remoteDoc.frontmatter;

  const mergedAnchors: Record<string, BookAnchor> = {
    ...olderFm ? remoteDoc.meta.anchors : {},
    ...localDoc.meta.anchors,
  };
  for (const [id, remoteAnchor] of Object.entries(remoteDoc.meta.anchors)) {
    const localAnchor = mergedAnchors[id];
    if (!localAnchor) {
      mergedAnchors[id] = remoteAnchor;
    } else {
      const lMod = Date.parse(localAnchor.updated ?? localAnchor.created) || 0;
      const rMod = Date.parse(remoteAnchor.updated ?? remoteAnchor.created) || 0;
      if (rMod > lMod) {
        mergedAnchors[id] = remoteAnchor;
      }
    }
  }

  const bookmarkMap = new Map<string, BookBookmark>();
  for (const bm of [...localDoc.meta.bookmarks, ...remoteDoc.meta.bookmarks]) {
    const prev = bookmarkMap.get(bm.id);
    if (!prev || bm.created > prev.created) {
      bookmarkMap.set(bm.id, bm);
    }
  }

  const sectionMap = new Map<string, SidecarPageSection>();
  for (const sec of localDoc.sections) {
    sectionMap.set(sec.key, { ...sec });
  }
  for (const sec of remoteDoc.sections) {
    const existing = sectionMap.get(sec.key);
    if (!existing) {
      sectionMap.set(sec.key, { ...sec });
    } else if (!existing.notes.trim() && sec.notes.trim()) {
      existing.notes = sec.notes;
    } else if (
      existing.notes.trim() &&
      sec.notes.trim() &&
      existing.notes.trim() !== sec.notes.trim() &&
      remoteTime > localTime
    ) {
      existing.notes = sec.notes;
    }
  }

  return {
    frontmatter: {
      ...olderFm,
      ...newerFm,
      total_reading_minutes: Math.max(
        localDoc.frontmatter.total_reading_minutes,
        remoteDoc.frontmatter.total_reading_minutes
      ),
      tags: Array.from(
        new Set([...localDoc.frontmatter.tags, ...remoteDoc.frontmatter.tags])
      ),
    },
    overview:
      remoteTime > localTime && remoteDoc.overview.trim()
        ? remoteDoc.overview
        : localDoc.overview || remoteDoc.overview,
    sections: Array.from(sectionMap.values()),
    meta: {
      version: SIDECAR_SCHEMA_VERSION,
      anchors: mergedAnchors,
      bookmarks: Array.from(bookmarkMap.values()),
    },
    preamble: localDoc.preamble ?? remoteDoc.preamble,
    unmanagedSections:
      localDoc.unmanagedSections ?? remoteDoc.unmanagedSections,
  };
}
