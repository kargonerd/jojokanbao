import type { TextSlice } from "./types";

/**
 * Elements inside the reader surface whose text must never be selected or
 * painted by the self-selection engine (overlays, UI controls, status banners).
 * Note: `<mark data-content-annotation role="button">` is prose text and stays selectable.
 */
export const IGNORED_SELECTION_SELECTOR = [
  "[data-self-selection-layer]",
  "[data-self-selection-handle]",
  "[data-self-selection-ignore]",
  "button",
  "input",
  "textarea",
  "select",
  "script",
  "style",
  "[aria-hidden='true']",
  ".book-selection-tools",
  ".book-continuous-status",
  ".book-continuous-error",
  ".endOfContent",
  "[role='img']",
  "[data-pdf-page-loading]",
].join(",");

/** Block-level boundary elements that terminate inline word segmentation runs. */
export const BLOCK_BOUNDARY_SELECTOR =
  "p,h1,h2,h3,h4,h5,h6,li,blockquote,dt,dd,td,th,figcaption,pre,article,section,div";

const PREFORMATTED_WHITE_SPACE = new Set(["pre", "pre-wrap", "break-spaces"]);

/** Whether a node is a non-empty Text node belonging to selectable reader prose. */
export function isSelectableTextNode(content: HTMLElement, node: Node | null | undefined): node is Text {
  if (!(node instanceof Text) || node.data.length === 0) return false;
  if (!content.contains(node)) return false;
  const parent = node.parentElement;
  if (!parent) return false;
  return !parent.closest(IGNORED_SELECTION_SELECTOR);
}

/** Whether a DOM element (or its ancestor inside `root`) is excluded from selection. */
export function isIgnoredTarget(root: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Node) || !root.contains(target)) return false;
  const element = target instanceof Element ? target : target.parentElement;
  return Boolean(element?.closest(IGNORED_SELECTION_SELECTOR));
}

/** Whether `target` is an editable control whose native copy/shortcuts must stay intact. */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(
    target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']"),
  );
}

/**
 * True when a Text slice contains only whitespace that the browser collapses
 * (i.e. indentation/newlines between HTML tags rather than preformatted prose).
 */
export function isCollapsedWhitespaceSlice(node: Text, start: number, end: number): boolean {
  const slice = node.data.slice(start, end);
  if (/\S/.test(slice)) return false;
  const parent = node.parentElement;
  if (!parent) return true;
  const whiteSpace = parent.ownerDocument.defaultView?.getComputedStyle(parent).whiteSpace ?? "";
  return !PREFORMATTED_WHITE_SPACE.has(whiteSpace);
}

/**
 * Collect ordered Text slices within `range` that belong to selectable content.
 * Handles single-Text-node ranges directly (TreeWalker(textNode) visits 0 nodes)
 * and strips inter-element collapsed whitespace so element block boxes and
 * source formatting never enter geometry calculations.
 */
export function collectTextSlices(doc: Document, content: HTMLElement, range: Range): TextSlice[] {
  if (range.collapsed) return [];

  if (range.startContainer === range.endContainer) {
    if (!isSelectableTextNode(content, range.startContainer)) return [];
    const start = Math.max(0, Math.min(range.startOffset, range.startContainer.data.length));
    const end = Math.max(start, Math.min(range.endOffset, range.startContainer.data.length));
    if (end <= start || isCollapsedWhitespaceSlice(range.startContainer, start, end)) return [];
    return [{ node: range.startContainer, start, end }];
  }

  const root = range.commonAncestorContainer;
  if (!content.contains(root) && root !== content) return [];

  const slices: TextSlice[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const startBoundary = doc.createRange();
  startBoundary.setStart(range.startContainer, range.startOffset);
  startBoundary.collapse(true);
  const endBoundary = doc.createRange();
  endBoundary.setStart(range.endContainer, range.endOffset);
  endBoundary.collapse(true);
  const nodePoint = doc.createRange();

  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (!isSelectableTextNode(content, current)) continue;
    nodePoint.setStart(current, current.data.length);
    nodePoint.collapse(true);
    if (nodePoint.compareBoundaryPoints(Range.START_TO_START, startBoundary) <= 0) continue;
    nodePoint.setStart(current, 0);
    nodePoint.collapse(true);
    if (nodePoint.compareBoundaryPoints(Range.START_TO_START, endBoundary) >= 0) continue;

    const start = current === range.startContainer
      ? Math.max(0, Math.min(range.startOffset, current.data.length))
      : 0;
    const end = current === range.endContainer
      ? Math.max(0, Math.min(range.endOffset, current.data.length))
      : current.data.length;

    if (end <= start || isCollapsedWhitespaceSlice(current, start, end)) continue;
    slices.push({ node: current, start, end });
  }

  return slices;
}

/** Extract clean plain text from a selection Range, joining distinct blocks with newlines. */
export function extractSelectionText(doc: Document, content: HTMLElement, range: Range): string {
  const slices = collectTextSlices(doc, content, range);
  if (slices.length === 0) return "";

  let output = "";
  let previousBlock: Element | null = null;
  for (const slice of slices) {
    const rawChunk = slice.node.data.slice(slice.start, slice.end);
    const chunk = slice.node.parentElement?.closest(".textLayer")
      ? rawChunk.replaceAll("\0", "").normalize("NFKC")
      : rawChunk;
    const block = slice.node.parentElement?.closest(BLOCK_BOUNDARY_SELECTOR) ?? null;
    if (output && block && previousBlock && block !== previousBlock) {
      output += "\n";
    }
    output += chunk;
    if (block) previousBlock = block;
  }
  return output;
}
