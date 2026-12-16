import { BookAnchor, BookReaderSettings, HighlightCategory } from "../types";

export interface CitationContext {
  quote: string;
  title: string;
  author: string;
  location: string;
  page?: number;
  cfi?: string;
  sidecarFile: string;
  anchorId: string;
  sourceFile: string;
  categoryLabel?: string;
  comment?: string;
}

export function formatCitation(
  template: string,
  ctx: CitationContext
): string {
  const vars: Record<string, string> = {
    quote: ctx.quote.trim(),
    title: ctx.title || "Untitled",
    author: ctx.author || "Unknown Author",
    location: ctx.location,
    page: ctx.page !== undefined ? String(ctx.page) : "",
    cfi: ctx.cfi ?? "",
    sidecarFile: ctx.sidecarFile,
    anchorId: ctx.anchorId,
    sourceFile: ctx.sourceFile,
    category: ctx.categoryLabel ?? "",
    comment: ctx.comment ?? "",
    date: new Date().toISOString().slice(0, 10),
  };

  let output = template;
  for (const [k, v] of Object.entries(vars)) {
    output = output.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), v);
  }
  return output;
}

export function exportFilteredHighlightsMarkdown(params: {
  title: string;
  author: string;
  sourceFilePath: string;
  sidecarFileName: string;
  anchors: BookAnchor[];
  categories: HighlightCategory[];
  template: string;
  selectedCategoryIds?: Set<string>;
  pageStart?: number;
  pageEnd?: number;
  onlyWithComments?: boolean;
}): string {
  const catMap = new Map(params.categories.map((c) => [c.id, c]));

  const filtered = params.anchors
    .filter((a) => {
      if (
        params.selectedCategoryIds &&
        params.selectedCategoryIds.size > 0 &&
        !params.selectedCategoryIds.has(a.category)
      ) {
        return false;
      }
      if (
        params.pageStart !== undefined &&
        a.page !== undefined &&
        a.page < params.pageStart
      ) {
        return false;
      }
      if (
        params.pageEnd !== undefined &&
        a.page !== undefined &&
        a.page > params.pageEnd
      ) {
        return false;
      }
      if (params.onlyWithComments && !(a.comment && a.comment.trim())) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.page !== undefined && b.page !== undefined && a.page !== b.page) {
        return a.page - b.page;
      }
      return a.created.localeCompare(b.created);
    });

  const itemBlocks = filtered.map((anchor) => {
    const cat = catMap.get(anchor.category);
    const label = cat?.label ?? anchor.category;
    const loc =
      anchor.page !== undefined
        ? `Page ${anchor.page}`
        : anchor.cfi
        ? `EPUB`
        : "Location";
    const deepLink = `[[${params.sidecarFileName}#^${anchor.id}|${loc}]]`;
    const body =
      anchor.type === "snip" && anchor.imagePath
        ? `![[${anchor.imagePath}]]`
        : `> "${(anchor.selector?.exact ?? "").trim()}"`;
    const commentLine = anchor.comment?.trim()
      ? `\n>\n> **Comment:** ${anchor.comment.trim()}`
      : "";
    return `### ${label} — ${deepLink}\n\n${body}${commentLine}`;
  });

  const itemsText =
    itemBlocks.length > 0
      ? itemBlocks.join("\n\n")
      : "_No matching annotations found._";

  return params.template
    .replace(/\{\{title\}\}/g, params.title || "Untitled Book")
    .replace(/\{\{author\}\}/g, params.author || "Unknown Author")
    .replace(/\{\{sourceFile\}\}/g, `[[${params.sourceFilePath}]]`)
    .replace(/\{\{date\}\}/g, new Date().toISOString().slice(0, 10))
    .replace(/\{\{items\}\}/g, itemsText);
}

export function buildDeepLinkUri(
  pluginId: string,
  filePath: string,
  anchor: { page?: number; cfi?: string; anchorId?: string }
): string {
  const qs = new URLSearchParams();
  qs.set("file", filePath);
  if (anchor.page !== undefined) qs.set("page", String(anchor.page));
  if (anchor.cfi) qs.set("cfi", anchor.cfi);
  if (anchor.anchorId) qs.set("anchor", anchor.anchorId);
  return `obsidian://${pluginId}?${qs.toString()}`;
}

export function resolveCategoryBySlotOrId(
  settings: BookReaderSettings,
  slotOrId: number | string
): HighlightCategory {
  if (typeof slotOrId === "number") {
    return (
      settings.highlightCategories.find((c) => c.slot === slotOrId) ??
      settings.highlightCategories[0]
    );
  }
  return (
    settings.highlightCategories.find((c) => c.id === slotOrId) ??
    settings.highlightCategories[0]
  );
}
