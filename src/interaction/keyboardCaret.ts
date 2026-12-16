export interface CaretPoint {
  node: Text;
  offset: number;
}

export interface KeyboardCaretHost {
  getTextRoot(): HTMLElement | null;
  getDocument(): Document;
  getWindow(): Window;
  getViewportContainer(): HTMLElement;
}

function isVisibleTextNode(node: Node): node is Text {
  if (node.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent ?? "";
  if (text.length === 0) return false;
  const parent = node.parentElement;
  if (!parent) return false;
  const tag = parent.tagName.toLowerCase();
  if (tag === "script" || tag === "style" || tag === "noscript") return false;
  if (parent.closest(".br-annotation-layer, .br-caret-cursor, .br-margin-rail")) {
    return false;
  }
  return true;
}

function collectTextNodes(root: HTMLElement): Text[] {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return isVisibleTextNode(node)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: Text[] = [];
  let curr = walker.nextNode();
  while (curr) {
    nodes.push(curr as Text);
    curr = walker.nextNode();
  }
  return nodes;
}

function comparePoints(a: CaretPoint, b: CaretPoint, doc: Document): number {
  if (a.node === b.node) return a.offset - b.offset;
  const rA = doc.createRange();
  const rB = doc.createRange();
  rA.setStart(a.node, a.offset);
  rB.setStart(b.node, b.offset);
  return rA.compareBoundaryPoints(Range.START_TO_START, rB);
}

/**
 * Keyboard-driven Caret & Visual Selection Mode across both PDF text layers
 * and EPUB HTML DOMs.
 */
export class KeyboardCaretController {
  private host: KeyboardCaretHost;
  private caretMode = false;
  private visualAnchored = false;
  private focusPoint: CaretPoint | null = null;
  private anchorPoint: CaretPoint | null = null;
  private cursorEl: HTMLElement | null = null;

  constructor(host: KeyboardCaretHost) {
    this.host = host;
  }

  isActive(): boolean {
    return this.caretMode;
  }

  isVisualMode(): boolean {
    return this.caretMode && this.visualAnchored;
  }

  /**
   * Press `v` once to place caret; press `v` again to anchor Visual selection.
   */
  toggleOrAnchor(): { caretMode: boolean; visualAnchored: boolean } {
    if (!this.caretMode) {
      this.enterCaretMode();
      return { caretMode: true, visualAnchored: false };
    }
    if (!this.visualAnchored) {
      this.visualAnchored = true;
      this.anchorPoint = this.focusPoint ? { ...this.focusPoint } : null;
      this.syncDomSelection();
      return { caretMode: true, visualAnchored: true };
    }
    // Pressing v again clears visual selection while remaining in caret mode
    this.visualAnchored = false;
    this.anchorPoint = null;
    this.host.getWindow().getSelection()?.removeAllRanges();
    return { caretMode: true, visualAnchored: false };
  }

  exit(): void {
    this.caretMode = false;
    this.visualAnchored = false;
    this.focusPoint = null;
    this.anchorPoint = null;
    this.removeCursorEl();
    this.host.getWindow().getSelection()?.removeAllRanges();
  }

  enterCaretMode(): boolean {
    const root = this.host.getTextRoot();
    if (!root) return false;
    const nodes = collectTextNodes(root);
    if (nodes.length === 0) return false;

    const viewportRect = this.host.getViewportContainer().getBoundingClientRect();
    let bestNode = nodes[0];
    let bestOffset = 0;

    // Place caret at the first visible text node inside the current viewport
    const doc = this.host.getDocument();
    for (const node of nodes) {
      if (!(node.textContent ?? "").trim()) continue;
      const range = doc.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom >= viewportRect.top + 16) {
        bestNode = node;
        const firstNonSpace = (node.textContent ?? "").search(/\S/);
        bestOffset = firstNonSpace >= 0 ? firstNonSpace : 0;
        break;
      }
    }

    this.caretMode = true;
    this.visualAnchored = false;
    this.focusPoint = { node: bestNode, offset: bestOffset };
    this.anchorPoint = null;
    this.renderCursor();
    return true;
  }

  stepChar(delta: -1 | 1): void {
    if (!this.focusPoint) return;
    const root = this.host.getTextRoot();
    if (!root) return;
    const nodes = collectTextNodes(root);
    let idx = nodes.indexOf(this.focusPoint.node);
    if (idx === -1) return;

    let offset = this.focusPoint.offset + delta;
    while (offset < 0 && idx > 0) {
      idx--;
      offset = (nodes[idx].textContent?.length ?? 0) + offset;
    }
    while (
      offset > (nodes[idx].textContent?.length ?? 0) &&
      idx < nodes.length - 1
    ) {
      offset -= nodes[idx].textContent?.length ?? 0;
      idx++;
    }

    const len = nodes[idx].textContent?.length ?? 0;
    this.focusPoint = {
      node: nodes[idx],
      offset: Math.max(0, Math.min(len, offset)),
    };
    this.afterMove();
  }

  stepWord(delta: -1 | 1): void {
    if (!this.focusPoint) return;
    const root = this.host.getTextRoot();
    if (!root) return;
    const nodes = collectTextNodes(root);
    const { flatText, spans } = flattenNodes(nodes);
    const curPos = toFlatOffset(spans, this.focusPoint);
    if (curPos === -1) return;

    let pos = curPos;
    if (delta > 0) {
      while (pos < flatText.length && !/\s/.test(flatText[pos])) pos++;
      while (pos < flatText.length && /\s/.test(flatText[pos])) pos++;
    } else {
      if (pos > 0) pos--;
      while (pos > 0 && /\s/.test(flatText[pos])) pos--;
      while (pos > 0 && !/\s/.test(flatText[pos - 1])) pos--;
    }

    const next = fromFlatOffset(spans, pos);
    if (next) {
      this.focusPoint = next;
      this.afterMove();
    }
  }

  stepSentence(delta: -1 | 1): void {
    if (!this.focusPoint) return;
    const root = this.host.getTextRoot();
    if (!root) return;
    const nodes = collectTextNodes(root);
    const { flatText, spans } = flattenNodes(nodes);
    const curPos = toFlatOffset(spans, this.focusPoint);
    if (curPos === -1) return;

    let pos = curPos;
    if (delta > 0) {
      const rest = flatText.slice(curPos + 1);
      const m = /[.!?]["'”’\])]?\s+/.exec(rest);
      pos = m ? curPos + 1 + m.index + m[0].length : flatText.length;
    } else {
      const before = flatText.slice(0, Math.max(0, curPos - 1));
      const matches = Array.from(before.matchAll(/[.!?]["'”’\])]?\s+/g));
      if (matches.length > 0) {
        const last = matches[matches.length - 1];
        pos = (last.index ?? 0) + last[0].length;
      } else {
        pos = 0;
      }
    }

    const next = fromFlatOffset(spans, pos);
    if (next) {
      this.focusPoint = next;
      this.afterMove();
    }
  }

  stepLine(delta: -1 | 1): void {
    if (!this.focusPoint) return;
    const root = this.host.getTextRoot();
    if (!root) return;
    const doc = this.host.getDocument();
    const curRect = getCaretRect(doc, this.focusPoint);
    if (!curRect) {
      this.stepWord(delta);
      return;
    }

    const nodes = collectTextNodes(root);
    const curIdx = nodes.indexOf(this.focusPoint.node);
    if (curIdx === -1) return;

    const targetX = curRect.left;
    let bestPoint: CaretPoint | null = null;
    let bestLineY: number | null = null;
    let bestXDist = Infinity;

    const scanDirection = delta > 0 ? 1 : -1;
    for (
      let i = curIdx;
      i >= 0 && i < nodes.length && Math.abs(i - curIdx) < 120;
      i += scanDirection
    ) {
      const node = nodes[i];
      const len = node.textContent?.length ?? 0;
      const startOff = i === curIdx ? this.focusPoint.offset : delta > 0 ? 0 : len;
      const endOff = delta > 0 ? len : 0;

      for (
        let off = startOff;
        delta > 0 ? off <= endOff : off >= endOff;
        off += scanDirection * Math.max(1, Math.min(3, Math.ceil(len / 20)))
      ) {
        const rect = getCaretRect(doc, { node, offset: off });
        if (!rect || rect.height <= 0) continue;

        const isTargetDirection =
          delta > 0
            ? rect.top > curRect.top + Math.max(4, curRect.height * 0.45)
            : rect.bottom < curRect.bottom - Math.max(4, curRect.height * 0.45);
        if (!isTargetDirection) continue;

        if (bestLineY === null) {
          bestLineY = rect.top;
        } else if (
          delta > 0
            ? rect.top > bestLineY + Math.max(6, curRect.height * 0.6)
            : rect.top < bestLineY - Math.max(6, curRect.height * 0.6)
        ) {
          // Passed onto a second line away from current line
          if (bestPoint) {
            this.focusPoint = bestPoint;
            this.afterMove();
            return;
          }
        }

        const xDist = Math.abs(rect.left - targetX);
        if (xDist < bestXDist) {
          bestXDist = xDist;
          bestPoint = { node, offset: off };
        }
      }
    }

    if (bestPoint) {
      this.focusPoint = bestPoint;
      this.afterMove();
    }
  }

  /**
   * Smart pointer snap selection:
   * - Alt+Click: select full sentence
   * - Alt+Shift+Click: select full paragraph / block
   * - Shift+Click: extend existing selection cleanly to clicked word
   */
  handlePointerSnapClick(event: MouseEvent): boolean {
    if (!event.altKey && !event.shiftKey) return false;
    const root = this.host.getTextRoot();
    if (!root) return false;
    const doc = this.host.getDocument();
    const win = this.host.getWindow();
    const hitPoint = caretPointFromClientXY(doc, event.clientX, event.clientY);
    if (!hitPoint || !root.contains(hitPoint.node)) return false;

    const nodes = collectTextNodes(root);
    const { flatText, spans } = flattenNodes(nodes);
    const hitPos = toFlatOffset(spans, hitPoint);
    if (hitPos === -1) return false;

    if (event.altKey && event.shiftKey) {
      // Paragraph snap
      const blockEl = hitPoint.node.parentElement?.closest(
        "p, blockquote, li, h1, h2, h3, h4, h5, h6, .br-liquid-block"
      );
      const sel = win.getSelection();
      if (!sel) return false;
      const range = doc.createRange();
      if (blockEl && root.contains(blockEl)) {
        range.selectNodeContents(blockEl);
      } else {
        // PDF Fixed Text Layer: expand to contiguous vertical paragraph block
        const start = findParagraphBreak(flatText, hitPos, -1);
        const end = findParagraphBreak(flatText, hitPos, 1);
        const sPt = fromFlatOffset(spans, start);
        const ePt = fromFlatOffset(spans, end);
        if (!sPt || !ePt) return false;
        range.setStart(sPt.node, sPt.offset);
        range.setEnd(ePt.node, ePt.offset);
      }
      sel.removeAllRanges();
      sel.addRange(range);
      event.preventDefault();
      return true;
    }

    if (event.altKey) {
      // Sentence snap
      const start = findSentenceStart(flatText, hitPos);
      const end = findSentenceEnd(flatText, hitPos);
      const sPt = fromFlatOffset(spans, start);
      const ePt = fromFlatOffset(spans, end);
      const sel = win.getSelection();
      if (!sPt || !ePt || !sel) return false;
      const range = doc.createRange();
      range.setStart(sPt.node, sPt.offset);
      range.setEnd(ePt.node, ePt.offset);
      sel.removeAllRanges();
      sel.addRange(range);
      event.preventDefault();
      return true;
    }

    if (event.shiftKey) {
      const sel = win.getSelection();
      if (!sel || sel.rangeCount === 0) return false;
      const wordEnd = findWordEnd(flatText, hitPos);
      const wordStart = findWordStart(flatText, hitPos);
      const anchorNode = sel.anchorNode as Text | null;
      const anchorOffset = sel.anchorOffset;
      if (!anchorNode || anchorNode.nodeType !== Node.TEXT_NODE) return false;
      const anchorPos = toFlatOffset(spans, { node: anchorNode, offset: anchorOffset });
      if (anchorPos === -1) return false;

      const targetPos = hitPos >= anchorPos ? wordEnd : wordStart;
      const targetPt = fromFlatOffset(spans, targetPos);
      if (!targetPt) return false;
      sel.extend(targetPt.node, targetPt.offset);
      event.preventDefault();
      return true;
    }

    return false;
  }

  private afterMove(): void {
    this.renderCursor();
    if (this.visualAnchored) {
      this.syncDomSelection();
    }
  }

  private syncDomSelection(): void {
    if (!this.anchorPoint || !this.focusPoint) return;
    const doc = this.host.getDocument();
    const win = this.host.getWindow();
    const sel = win.getSelection();
    if (!sel) return;

    const cmp = comparePoints(this.anchorPoint, this.focusPoint, doc);
    const start = cmp <= 0 ? this.anchorPoint : this.focusPoint;
    const end = cmp <= 0 ? this.focusPoint : this.anchorPoint;

    const range = doc.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  renderCursor(): void {
    if (!this.caretMode || !this.focusPoint) {
      this.removeCursorEl();
      return;
    }
    const doc = this.host.getDocument();
    const rect = getCaretRect(doc, this.focusPoint);
    if (!rect) return;

    const container = this.host.getViewportContainer();
    const containerRect = container.getBoundingClientRect();

    if (!this.cursorEl || !this.cursorEl.isConnected) {
      this.cursorEl = container.ownerDocument.createElement("div");
      this.cursorEl.className = "br-caret-cursor";
      container.appendChild(this.cursorEl);
    }

    // Account for scroll offset if container scrolls
    const offsetLeft =
      rect.left - containerRect.left + container.scrollLeft;
    const offsetTop = rect.top - containerRect.top + container.scrollTop;

    this.cursorEl.style.left = `${Math.max(0, offsetLeft)}px`;
    this.cursorEl.style.top = `${Math.max(0, offsetTop)}px`;
    this.cursorEl.style.height = `${Math.max(14, rect.height)}px`;
    this.cursorEl.classList.toggle("br-caret-visual", this.visualAnchored);

    // Ensure caret stays visible
    if (rect.top < containerRect.top + 36 || rect.bottom > containerRect.bottom - 36) {
      this.cursorEl.scrollIntoView?.({ block: "nearest" });
    }
  }

  private removeCursorEl(): void {
    if (this.cursorEl) {
      this.cursorEl.remove();
      this.cursorEl = null;
    }
  }
}

interface NodeSpan {
  node: Text;
  start: number;
  end: number;
}

function flattenNodes(nodes: Text[]): { flatText: string; spans: NodeSpan[] } {
  let flatText = "";
  const spans: NodeSpan[] = [];
  for (const node of nodes) {
    const s = node.textContent ?? "";
    const start = flatText.length;
    flatText += s;
    spans.push({ node, start, end: flatText.length });
  }
  return { flatText, spans };
}

function toFlatOffset(spans: NodeSpan[], point: CaretPoint): number {
  for (const span of spans) {
    if (span.node === point.node) {
      return span.start + Math.min(point.offset, span.end - span.start);
    }
  }
  return -1;
}

function fromFlatOffset(spans: NodeSpan[], flatOffset: number): CaretPoint | null {
  if (spans.length === 0) return null;
  const clamped = Math.max(0, flatOffset);
  for (const span of spans) {
    if (clamped <= span.end) {
      return { node: span.node, offset: Math.max(0, clamped - span.start) };
    }
  }
  const last = spans[spans.length - 1];
  return { node: last.node, offset: last.end - last.start };
}

function getCaretRect(doc: Document, pt: CaretPoint): DOMRect | null {
  const len = pt.node.textContent?.length ?? 0;
  if (len === 0) return null;
  const range = doc.createRange();
  if (pt.offset < len) {
    range.setStart(pt.node, pt.offset);
    range.setEnd(pt.node, pt.offset + 1);
  } else {
    range.setStart(pt.node, len - 1);
    range.setEnd(pt.node, len);
  }
  const rects = range.getClientRects();
  if (rects.length > 0) {
    const r = rects[0];
    if (pt.offset >= len) {
      return new DOMRect(r.right, r.top, 2, r.height);
    }
    return r;
  }
  return null;
}

function caretPointFromClientXY(
  doc: Document,
  x: number,
  y: number
): CaretPoint | null {
  const anyDoc = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof anyDoc.caretPositionFromPoint === "function") {
    const pos = anyDoc.caretPositionFromPoint(x, y);
    if (pos && pos.offsetNode.nodeType === Node.TEXT_NODE) {
      return { node: pos.offsetNode as Text, offset: pos.offset };
    }
  }
  if (typeof anyDoc.caretRangeFromPoint === "function") {
    const range = anyDoc.caretRangeFromPoint(x, y);
    if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
      return { node: range.startContainer as Text, offset: range.startOffset };
    }
  }
  return null;
}

function findSentenceStart(text: string, pos: number): number {
  let i = Math.max(0, pos - 1);
  while (i > 0) {
    if (/[.!?]/.test(text[i]) && (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
      let start = i + 1;
      while (start < pos && /\s/.test(text[start])) start++;
      return start;
    }
    if (text[i] === "\n" && text[i - 1] === "\n") {
      return i + 1;
    }
    i--;
  }
  while (i < pos && /\s/.test(text[i])) i++;
  return i;
}

function findSentenceEnd(text: string, pos: number): number {
  let i = Math.max(0, pos);
  while (i < text.length) {
    if (/[.!?]/.test(text[i])) {
      let end = i + 1;
      if (end < text.length && /["'”’\])]/.test(text[end])) end++;
      return end;
    }
    if (text[i] === "\n" && text[i + 1] === "\n") {
      return i;
    }
    i++;
  }
  return text.length;
}

function findParagraphBreak(text: string, pos: number, dir: -1 | 1): number {
  if (dir < 0) {
    const idx = text.lastIndexOf("\n\n", pos);
    return idx >= 0 ? idx + 2 : 0;
  }
  const idx = text.indexOf("\n\n", pos);
  return idx >= 0 ? idx : text.length;
}

function findWordStart(text: string, pos: number): number {
  let i = pos;
  while (i > 0 && !/\s/.test(text[i - 1])) i--;
  return i;
}

function findWordEnd(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && !/\s/.test(text[i])) i++;
  return i;
}
