import { isCollapsedWhitespaceSlice, isSelectableTextNode } from "./domFilter";
import type { CaretPoint, Point, SelectionBand } from "./types";

const CARET_PROBE_OFFSETS = [0, -10, 10, -18, 18, -28, 28];

export interface CaretAtPointOptions {
  strict?: boolean;
  bounds?: DOMRect | null;
  clampToBounds?: boolean;
}

type CaretPositionResult = { offsetNode: Node; offset: number };
type DocumentWithCaretAPIs = Document & {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionResult | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/** Resolve a single viewport point to a raw (node, offset) via standard or legacy caret APIs. */
function rawCaretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const api = doc as DocumentWithCaretAPIs;
  if (typeof api.caretPositionFromPoint === "function") {
    const pos = api.caretPositionFromPoint(x, y);
    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  if (typeof api.caretRangeFromPoint === "function") {
    const range = api.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

/**
 * Verify that `point` actually lies near the character glyph rather than
 * across 200px of blank margin, text-indent, or inter-paragraph gap where
 * browsers snap caretRangeFromPoint to the nearest line edge.
 */
function isNearGlyph(doc: Document, caret: CaretPoint, point: Point): boolean {
  if (!/\S/.test(caret.node.data)) return false;
  const { node, offset } = caret;
  const measure = doc.createRange();
  const candidates: Array<[number, number]> = [];
  if (offset < node.data.length) candidates.push([offset, offset + 1]);
  if (offset > 0) candidates.push([offset - 1, offset]);

  let hasLayoutRect = false;
  for (const [start, end] of candidates) {
    measure.setStart(node, start);
    measure.setEnd(node, end);
    const rect = measure.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    hasLayoutRect = true;
    const padX = Math.max(8, rect.height * 0.42);
    const padY = Math.max(8, rect.height * 0.42);
    if (
      point.x >= rect.left - padX &&
      point.x <= rect.right + padX &&
      point.y >= rect.top - padY &&
      point.y <= rect.bottom + padY
    ) {
      return true;
    }
  }
  // Unlaid-out synthetic DOMs (e.g. jsdom unit tests) return 0x0 rects: skip geometry guard.
  return !hasLayoutRect;
}

function clampPointToBounds(point: Point, bounds: DOMRect): Point {
  const padX = Math.min(2, bounds.width / 4);
  const padY = Math.min(2, bounds.height / 4);
  return {
    x: Math.max(bounds.left + padX, Math.min(bounds.right - padX, point.x)),
    y: Math.max(bounds.top + padY, Math.min(bounds.bottom - padY, point.y)),
  };
}

function isPointInBounds(point: Point, bounds: DOMRect): boolean {
  return point.x >= bounds.left && point.x <= bounds.right && point.y >= bounds.top && point.y <= bounds.bottom;
}

/**
 * Resolve a viewport point to a selectable Text CaretPoint.
 * - `strict: true` (initial long-press / click / double-click): only probes exact
 *   point and rejects snaps from blank margins, indents, or paragraph gaps.
 * - `strict: false` (mouse drag start / active drag / handle drag): uses vertical
 *   probe offsets and optional visible viewport clamping so selections work cleanly
 *   when dragging from indents, gaps, or margins.
 */
export function caretAtPoint(
  doc: Document,
  content: HTMLElement,
  point: Point,
  options: CaretAtPointOptions = {},
): CaretPoint | null {
  const strict = options.strict ?? false;
  const offsets = strict ? [0] : CARET_PROBE_OFFSETS;
  const bounds = options.bounds;
  const hasBounds = Boolean(bounds && bounds.width > 4 && bounds.height > 4);
  const probePoints: Point[] = !strict && hasBounds
    ? options.clampToBounds
      ? [clampPointToBounds(point, bounds!)]
      : isPointInBounds(point, bounds!)
        ? [point]
        : [point, clampPointToBounds(point, bounds!)]
    : [point];

  for (const probePoint of probePoints) {
    for (const dy of offsets) {
      const hit = rawCaretAt(doc, probePoint.x, probePoint.y + dy);
      if (!hit || !isSelectableTextNode(content, hit.node)) continue;
      if (isCollapsedWhitespaceSlice(hit.node, 0, hit.node.data.length)) continue;
      const caret: CaretPoint = {
        node: hit.node,
        offset: Math.max(0, Math.min(hit.offset, hit.node.data.length)),
      };
      if (strict && !isNearGlyph(doc, caret, point)) continue;
      return caret;
    }
  }

  return null;
}

/** Compare two CaretPoints in document order (<0, 0, >0). */
export function compareCarets(doc: Document, left: CaretPoint, right: CaretPoint): number {
  const a = doc.createRange();
  a.setStart(left.node, left.offset);
  a.setEnd(left.node, left.offset);
  const b = doc.createRange();
  b.setStart(right.node, right.offset);
  b.setEnd(right.node, right.offset);
  return a.compareBoundaryPoints(Range.START_TO_START, b);
}

/** Build an ordered, non-collapsed Range from anchor and focus carets. */
export function buildNormalizedRange(
  doc: Document,
  anchor: CaretPoint | null,
  focus: CaretPoint | null,
): { range: Range; start: CaretPoint; end: CaretPoint } | null {
  if (!anchor || !focus) return null;
  if (!anchor.node.isConnected || !focus.node.isConnected) return null;

  const clampedAnchor: CaretPoint = {
    node: anchor.node,
    offset: Math.max(0, Math.min(anchor.offset, anchor.node.data.length)),
  };
  const clampedFocus: CaretPoint = {
    node: focus.node,
    offset: Math.max(0, Math.min(focus.offset, focus.node.data.length)),
  };

  const forward = compareCarets(doc, clampedAnchor, clampedFocus) <= 0;
  const start = forward ? clampedAnchor : clampedFocus;
  const end = forward ? clampedFocus : clampedAnchor;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range.collapsed ? null : { range, start, end };
}

/**
 * Measure a collapsed caret band without calling `getBoundingClientRect()` on
 * a collapsed Range (which returns 0x0 on ArkWeb and some line wraps).
 */
export function measureCollapsedCaretBand(doc: Document, caret: CaretPoint): SelectionBand | null {
  if (!caret.node.isConnected || caret.node.data.length === 0) return null;
  const measure = doc.createRange();
  if (caret.offset < caret.node.data.length) {
    measure.setStart(caret.node, caret.offset);
    measure.setEnd(caret.node, caret.offset + 1);
    const rect = measure.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return { left: rect.left, top: rect.top, width: 0, height: rect.height };
    }
  }
  if (caret.offset > 0) {
    measure.setStart(caret.node, caret.offset - 1);
    measure.setEnd(caret.node, caret.offset);
    const rect = measure.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return { left: rect.right, top: rect.top, width: 0, height: rect.height };
    }
  }
  const collapsed = doc.createRange();
  collapsed.setStart(caret.node, caret.offset);
  collapsed.setEnd(caret.node, caret.offset);
  const rect = collapsed.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}
