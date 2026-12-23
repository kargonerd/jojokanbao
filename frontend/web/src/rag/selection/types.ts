/** Point inside a Text node. */
export interface CaretPoint {
  node: Text;
  offset: number;
}

/** Viewport or content-relative 2D coordinate. */
export interface Point {
  x: number;
  y: number;
}

/** Axis-aligned rectangle in viewport or content space. */
export interface SelectionBand {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Edge-trimmed visual bands and anchor boxes for a selection Range. */
export interface SelectionGeometry {
  bands: SelectionBand[];
  startAnchor: SelectionBand | null;
  endAnchor: SelectionBand | null;
  boundingRect: SelectionBand | null;
}

export type HandleKind = "start" | "end";

export type ManipulatingKind = "gesture" | "handle-start" | "handle-end";

export interface SelfSelectionEvents {
  /** New gesture started or active selection dismissed. */
  onClear?: () => void;
  /** Range updated while the pointer or a handle is down (may be collapsed). */
  onDrag?: (range: Range | null, rect?: SelectionBand) => void;
  /** Gesture finished with a non-collapsed selection. */
  onFinish?: (range: Range, rect?: SelectionBand) => void;
}

export interface SelfSelectionOptions {
  /** Reading axis of the scroller: vertical (scroll mode) or horizontal (paged mode). */
  axis?: "vertical" | "horizontal";
  /** Auto-scroll near the edge while dragging (default true). */
  edgeScroll?: boolean;
  /** Optional outer surface for mouse drag initiation (e.g. paper padding around `content`). */
  mouseSurface?: HTMLElement | null;
  /** Optional z-index for the highlight layer (handle layer uses overlayZIndex + 1; default 1). */
  overlayZIndex?: number;
  /** Keep desktop mouse right-click contextmenu native (e.g. PDF canvas image actions). */
  allowDesktopContextMenu?: boolean;
}

export interface SelfSelectionController {
  hasSelection(): boolean;
  /** True while manipulating or displaying a selection. */
  isActive(): boolean;
  /** Current selection Range, or null when idle/collapsed. */
  getRange(): Range | null;
  /** Plain text of the current non-collapsed selection, or empty string. */
  getText(): string;
  /** Tight viewport-space bounding rect of the current visual bands, or null. */
  getBoundingRect(): SelectionBand | null;
  /** Programmatically restore or display a Range with highlights and handles. */
  setRange(range: Range): boolean;
  /** Re-measure and repaint highlights and handles after layout or theme changes. */
  redraw(): void;
  /** Cancel an unstarted long-press/tap gesture (e.g. when a page swipe starts). */
  cancelPending(): void;
  /** Dismiss the selection (layers, handles, state). */
  clear(): void;
  destroy(): void;
}

export type ZhWordCutter = (text: string, offset: number) => { start: number; end: number } | null;

export interface TextSlice {
  node: Text;
  start: number;
  end: number;
}
