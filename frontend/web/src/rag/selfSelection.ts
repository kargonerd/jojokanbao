// Self-drawn text selection for mobile scroll-mode reading.
//
// Touch browsers draw their own copy/share menu over a native selection and
// cannot be suppressed reliably, so the selection layer is drawn by us:
// long-press starts a character-accurate selection via caretRangeFromPoint,
// dragging extends it, two handles adjust it, and line rects are painted as
// plain absolutely-positioned divs. No native selection is ever created, so
// the system menu has nothing to attach to. The caller renders its own
// toolbar (ReaderSelectionPopover) from the finished Range.
//
// Coordinates: highlight and handles are positioned relative to the content
// element (which must be position:relative). Range.getBoundingClientRect()
// and getClientRects() are viewport-relative; subtracting the live content
// rect converts them, and because the content element scrolls with the page
// the layers stay glued to the text without any scroll bookkeeping here.

export interface SelfSelectionEvents {
  /** New gesture started; any previous selection is gone. */
  onClear?: () => void;
  /** Range updated while the finger or a handle is down (may be collapsed). */
  onDrag?: (range: Range | null) => void;
  /** Gesture finished with a non-collapsed selection. */
  onFinish?: (range: Range) => void;
}

export interface SelfSelectionController {
  hasSelection(): boolean;
  /** True from long-press fire until the selection is dismissed. */
  isActive(): boolean;
  /** Range of the current selection, or null. */
  getRange(): Range | null;
  /** Dismiss the selection (layers, handles, state). */
  clear(): void;
  destroy(): void;
}

type ZhWordCutter = (text: string, offset: number) => { start: number; end: number } | null;

let zhWordCutter: ZhWordCutter | null = null;
let zhDictionaryLoading: Promise<void> | null = null;

/** Testing hook: inject a deterministic cutter (or null to disable). */
export function configureZhWordCutting(cutter: ZhWordCutter | null): void {
  zhWordCutter = cutter;
}

/**
 * Prefetch the jieba segmenter (jieba-wasm — the canonical jieba
 * implementation: DAG + max-probability path + HMM, unlike segmentit whose
 * sentence-level picks were unstable, e.g. 严肃认真 → 严肃|认|真).
 * Called when a reader mounts; the wasm chunk is cached after first load.
 */
export function prefetchZhWordDictionary(): Promise<void> {
  zhDictionaryLoading ??= import("jieba-wasm")
    .then(async (module) => {
      await module.default();
      // Accurate mode (max-probability path + HMM) is the canonical jieba
      // segmentation: 马克思 stays one word and 认真 is not cut into 真.
      // Search mode would additionally emit every sub-word (马克|思 for
      // 马克思) and picking the shortest one is what selected half a word.
      zhWordCutter = (text: string, offset: number) => {
        const windowStart = Math.max(0, offset - 64);
        const windowEnd = Math.min(text.length, offset + 64);
        const slice = text.slice(windowStart, windowEnd);
        const localOffset = offset - windowStart;
        let cursor = 0;
        for (const word of module.cut(slice, true)) {
          const start = cursor;
          const end = start + word.length;
          cursor = end;
          if (localOffset >= start && localOffset < end) {
            return { start: windowStart + start, end: windowStart + end };
          }
        }
        return null;
      };
    })
    .catch(() => {
      // Retry on the next call: a chunk that failed to load during a deploy
      // or a dev-server restart must not disable the segmenter for good.
      zhDictionaryLoading = null;
      zhWordCutter = null;
    });
  return zhDictionaryLoading;
}

const LONG_PRESS_MS = 400;
const MOVE_SLOP_PX = 12;
const HANDLE_GRAB_PX = 34;
const EDGE_SCROLL_ZONE = 72;
const EDGE_SCROLL_MAX_SPEED = 16;
const CARET_PROBE_OFFSETS = [0, -10, 10, -18, 18];

interface CaretPoint {
  node: Text;
  offset: number;
}

interface TouchPoint {
  x: number;
  y: number;
}

type ManipulatingKind = "gesture" | "handle-start" | "handle-end";

export interface SelfSelectionOptions {
  /** Reading axis of the scroller: vertical (scroll mode) or horizontal (paged mode). */
  axis?: "vertical" | "horizontal";
  /** Auto-scroll near the edge while dragging (default true). Paged mode turns
   * it off: a page turn mid-selection leaves the flow between columns. */
  edgeScroll?: boolean;
}

export function createSelfSelection(
  content: HTMLElement,
  scroller: HTMLElement,
  events: SelfSelectionEvents,
  options: SelfSelectionOptions = {},
): SelfSelectionController {
  const axis = options.axis ?? "vertical";
  const edgeScrollEnabled = options.edgeScroll !== false;
  const doc = content.ownerDocument;
  const layer = doc.createElement("div");
  layer.setAttribute("data-self-selection-layer", "");
  // Zero-sized boxes on purpose: children render via overflow:visible, and a
  // full-article-height overlay trips ArkWeb's compositor (grey tiles,
  // duplicated text). Two stacking layers, like native iOS selection:
  // highlight bands paint UNDER the glyphs (z0), handles paint ABOVE (z2),
  // with the content children lifted to z1.
  const highlightLayer = doc.createElement("div");
  highlightLayer.setAttribute("data-self-selection-layer", "");
  // Build marker: lets a page be checked for a stale engine instance.
  highlightLayer.setAttribute("data-self-selection-v", "6");
  Object.assign(highlightLayer.style, {
    position: "absolute", left: "0", top: "0", width: "0", height: "0",
    pointerEvents: "none", zIndex: "0", overflow: "visible",
  } as CSSStyleDeclaration);
  const uiLayer = doc.createElement("div");
  Object.assign(uiLayer.style, {
    position: "absolute", left: "0", top: "0", width: "0", height: "0",
    pointerEvents: "none", zIndex: "2", overflow: "visible",
  } as CSSStyleDeclaration);
  const highlight = doc.createElement("div");
  Object.assign(highlight.style, { position: "absolute", left: "0", top: "0", width: "0", height: "0" } as CSSStyleDeclaration);
  const handleStart = createHandle("start");
  const handleEnd = createHandle("end");
  uiLayer.append(handleStart, handleEnd);
  highlightLayer.append(highlight);

  const previousUserSelect = content.style.userSelect;
  content.style.userSelect = "none";
  content.style.webkitUserSelect = "none";
  const adjustedChildren = new Map<HTMLElement, { position: string; zIndex: string }>();
  // Lift every real box to z1 so the z0 highlight paints under the glyphs.
  // display:contents wrappers have no box to lift — descend into them
  // (paged mode wraps chapters in one for the speech pipeline). Runs before
  // every draw: paged chapters load after attach, and React re-renders can
  // overwrite the inline z-index we set.
  const liftChild = (child: Element, depth: number): void => {
    if (!(child instanceof HTMLElement) || depth > 6) return;
    if (getComputedStyle(child).display === "contents") {
      for (const grandChild of Array.from(child.children)) liftChild(grandChild, depth + 1);
      return;
    }
    if (child.style.zIndex !== "1" || child.style.position !== "relative") {
      if (!adjustedChildren.has(child)) {
        adjustedChildren.set(child, { position: child.style.position, zIndex: child.style.zIndex });
      }
      child.style.position = "relative";
      child.style.zIndex = "1";
    }
  };
  const ensureLifted = (): void => {
    for (const child of Array.from(content.children)) {
      // Never touch our own layers: lifting the band layer to z1 would paint
      // the highlight over the glyphs (same z, later in DOM order).
      if (child === highlightLayer || child === uiLayer) continue;
      liftChild(child, 0);
    }
  };
  ensureLifted();
  content.append(highlightLayer, uiLayer);
  // React re-renders (page loads, page turns, settings) rewrite the inline
  // style of chapter elements and drop the lift, which flips the highlight
  // back above the glyphs. Re-lift as soon as the DOM settles.
  let liftScheduled = false;
  const liftObserver = new MutationObserver(() => {
    if (liftScheduled) return;
    liftScheduled = true;
    window.requestAnimationFrame(() => {
      liftScheduled = false;
      ensureLifted();
    });
  });
  liftObserver.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });

  let state: "idle" | "manipulating" | "selected" = "idle";
  let anchor: CaretPoint | null = null;
  let focus: CaretPoint | null = null;
  let manipulating: ManipulatingKind | null = null;
  let longPressTimer: number | undefined;
  let touchStartPoint: TouchPoint | null = null;
  let lastTouchPoint: TouchPoint | null = null;
  let touchStartTime = 0;
  // Word boundaries of the long-press gesture: dragging extends from these
  // edges, matching the browser's long-press-selects-a-word behaviour.
  let wordStart: CaretPoint | null = null;
  let wordEnd: CaretPoint | null = null;
  let edgeScrollTimer: number | undefined;
  // Mouse gesture state (desktop): the same engine drives drag-to-select and
  // double-click word selection, so the trimmed bands and handles are shared.
  let mouseDownPoint: TouchPoint | null = null;
  let mouseDragging = false;
  // Touch-emulated mouse events arrive ~300ms after a tap; ignore them or a
  // tap would immediately reopen the selection it just dismissed.
  let lastTouchAt = 0;

  const moved = (point: TouchPoint): boolean => {
    if (!touchStartPoint) return false;
    return Math.abs(point.x - touchStartPoint.x) > MOVE_SLOP_PX || Math.abs(point.y - touchStartPoint.y) > MOVE_SLOP_PX;
  };

  function createHandle(kind: "start" | "end"): HTMLDivElement {
    // The native Android selection handle: a circle whose top corner toward
    // the selection is a square (two straight edges meeting at 90°) — the
    // start handle squares its top-right corner, the end handle its top-left.
    // Both hang below their line with the square corner touching the text.
    const handle = doc.createElement("div");
    handle.setAttribute("data-self-selection-handle", "");
    Object.assign(handle.style, {
      position: "absolute", width: "0", height: "0",
      pointerEvents: "none", display: "none",
    } as CSSStyleDeclaration);
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 17 17");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.style.position = "absolute";
    svg.style.left = "-9px";
    svg.style.top = "-1px";
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", kind === "start"
      ? "M8.5 0 H17 V8.5 A 8.5 8.5 0 1 1 8.5 0 Z"
      : "M8.5 0 H0 V8.5 A 8.5 8.5 0 1 0 8.5 0 Z");
    path.setAttribute("fill", "#8b1a1a");
    svg.append(path);
    handle.append(svg);
    return handle;
  }

  function caretAt(point: TouchPoint): CaretPoint | null {
    const finder = doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    for (const dy of CARET_PROBE_OFFSETS) {
      const range = finder.caretRangeFromPoint?.(point.x, point.y + dy);
      const node = range?.startContainer;
      if (range && node instanceof Text && content.contains(node)) {
        return { node, offset: range.startOffset };
      }
    }
    return null;
  }

  function compareCarets(left: CaretPoint, right: CaretPoint): number {
    const a = doc.createRange();
    a.setStart(left.node, left.offset);
    a.setEnd(left.node, left.offset);
    const b = doc.createRange();
    b.setStart(right.node, right.offset);
    b.setEnd(right.node, right.offset);
    return a.compareBoundaryPoints(Range.START_TO_START, b);
  }

  const wordAt = (caret: CaretPoint): { start: CaretPoint; end: CaretPoint } => expandToWord(doc, content, caret);

  function buildRange(): Range | null {
    if (!anchor || !focus) return null;
    const probe = doc.createRange();
    probe.setStart(anchor.node, anchor.offset);
    probe.setEnd(anchor.node, anchor.offset);
    const other = doc.createRange();
    other.setStart(focus.node, focus.offset);
    other.setEnd(focus.node, focus.offset);
    const forward = probe.compareBoundaryPoints(Range.START_TO_START, other) <= 0;
    const range = doc.createRange();
    if (forward) {
      range.setStart(anchor.node, anchor.offset);
      range.setEnd(focus.node, focus.offset);
    } else {
      range.setStart(focus.node, focus.offset);
      range.setEnd(anchor.node, anchor.offset);
    }
    return range.collapsed ? null : range;
  }

  // One layout snapshot per draw: calling getBoundingClientRect() per band and
  // per handle let a scroll that happens mid-draw shift only the later
  // placements, leaving handles a whole scroll distance away from their bands.
  let drawBase: { left: number; top: number } | null = null;
  function contentRelativeRect(rect: { left: number; top: number; width: number; height: number }): { left: number; top: number; width: number; height: number } {
    const base = drawBase ?? content.getBoundingClientRect();
    return { left: rect.left - base.left, top: rect.top - base.top, width: rect.width, height: rect.height };
  }

  let debugBox: HTMLDivElement | null = null;
  const updateDebugBox = (text: string): void => {
    if (typeof location === "undefined" || !location.search.includes("seldebug")) return;
    if (!debugBox) {
      debugBox = doc.createElement("div");
      Object.assign(debugBox.style, {
        position: "fixed", left: "4px", top: "4px", zIndex: "9999",
        background: "rgba(0,0,0,.8)", color: "#fff", font: "10px/1.4 monospace",
        padding: "4px 6px", maxWidth: "95vw", whiteSpace: "pre-wrap", pointerEvents: "none",
      } as CSSStyleDeclaration);
      doc.body.appendChild(debugBox);
    }
    debugBox.textContent = text;
  };

  function draw(): void {
    ensureLifted();
    drawBase = content.getBoundingClientRect();
    const range = buildRange();
    highlight.replaceChildren();
    handleStart.style.display = "none";
    handleEnd.style.display = "none";
    if (!range) {
      // Collapsed: still show the start handle so a long-press gives feedback.
      if (anchor && (state === "manipulating" || state === "selected")) {
        const caret = doc.createRange();
        caret.setStart(anchor.node, anchor.offset);
        caret.setEnd(anchor.node, anchor.offset);
        placeHandle(handleStart, caret.getBoundingClientRect(), "start");
      }
      return;
    }

    // Raw line rects (viewport space), merged per line and sorted visually.
    const raw = Array.from(range.getClientRects()).filter((rect) => rect.width > 1 && rect.height > 1);
    const bands: Array<{ left: number; top: number; width: number; height: number }> = [];
    for (const rect of raw) {
      const merged = bands.find((band) => Math.abs(band.top - rect.top) < 4 && Math.abs(band.height - rect.height) < 8);
      if (!merged) {
        bands.push({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
        continue;
      }
      const left = Math.min(merged.left, rect.left);
      const right = Math.max(merged.left + merged.width, rect.left + rect.width);
      const top = Math.min(merged.top, rect.top);
      const bottom = Math.max(merged.top + merged.height, rect.top + rect.height);
      merged.left = left;
      merged.top = top;
      merged.width = right - left;
      merged.height = bottom - top;
    }
    bands.sort((a, b) => a.top - b.top || a.left - b.left);

    // Text segments of the selection, in order, for per-character measurement.
    const segments: Array<{ node: Text; start: number; length: number }> = [];
    const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.data.length;
      if (to > from) segments.push({ node, start: from, length: to - from });
    }
    const totalChars = segments.reduce((sum, segment) => sum + segment.length, 0);
    const measure = doc.createRange();
    /** Index of the first selected character that sits below bandTop. */
    const firstCharBelow = (bandTop: number): number => {
      let low = 0;
      let high = totalChars - 1;
      let found = totalChars;
      while (low <= high) {
        const middle = (low + high) >> 1;
        let consumed = 0;
        let charRect: DOMRect | null = null;
        for (const segment of segments) {
          if (middle < consumed + segment.length) {
            const local = middle - consumed;
            measure.setStart(segment.node, segment.start + local);
            measure.setEnd(segment.node, Math.min(segment.start + local + 1, segment.node.data.length));
            charRect = measure.getBoundingClientRect();
            break;
          }
          consumed += segment.length;
        }
        if (!charRect) break;
        if (charRect.top > bandTop + 2) {
          found = middle;
          high = middle - 1;
        } else {
          low = middle + 1;
        }
      }
      return found;
    };
    /** Right edge of the last selected glyph on the band's line (viewport space). */
    const glyphRightFor = (bandTop: number): number | null => {
      let index = firstCharBelow(bandTop) - 1;
      if (index < 0) return null;
      let consumed = 0;
      for (const segment of segments) {
        if (index < consumed + segment.length) {
          const local = index - consumed;
          measure.setStart(segment.node, segment.start + local);
          measure.setEnd(segment.node, Math.min(segment.start + local + 1, segment.node.data.length));
          const rect = measure.getBoundingClientRect();
          if (rect.width <= 0) return null;
          // Justified CJK inflates each character's advance box by the
          // distributed spacing; the ink ends about one em after the glyph
          // start. Clamp so the band stops at the glyph, not the gap.
          const fontSize = Number.parseFloat(getComputedStyle(content).fontSize) || 0;
          return fontSize > 0 ? Math.min(rect.right, rect.left + fontSize) : rect.right;
        }
        consumed += segment.length;
      }
      return null;
    };

    const darkMode = Boolean(doc.querySelector(".book-reader-dark"));
    for (const band of bands) {
      const glyphRight = glyphRightFor(band.top);
      if (glyphRight !== null && glyphRight > band.left + 1) {
        band.width = glyphRight - band.left;
      }
      const el = doc.createElement("div");
      const { left, top, width, height } = contentRelativeRect(band);
      // Blend with what is beneath instead of relying on stacking order:
      // multiply keeps glyphs dark on light paper, screen keeps them readable
      // on dark paper — whatever the z-order or re-renders do.
      Object.assign(el.style, {
        position: "absolute", left: left + "px", top: top + "px",
        width: Math.max(2, width) + "px", height: height + "px",
        background: darkMode ? "#765252" : "#e6c5c5",
        mixBlendMode: darkMode ? "screen" : "multiply",
      } as CSSStyleDeclaration);
      highlight.appendChild(el);
    }
    const first = bands[0];
    const last = bands[bands.length - 1];
    if (first) placeHandle(handleStart, first, "start");
    if (last) placeHandle(handleEnd, last, "end");

    if (typeof location !== "undefined" && location.search.includes("seldebug")) {
      const rows = bands.map((band, index) => {
        const glyph = glyphRightFor(band.top);
        const domRight = Math.round(band.left + (glyph !== null ? Math.max(2, glyph - band.left) : band.width));
        return "b" + index + " dom=" + domRight + " glyph=" + (glyph === null ? "-" : Math.round(glyph)) +
          " over=" + (glyph === null ? "?" : Math.round(domRight - glyph));
      });
      updateDebugBox(
        "bands=" + bands.length + "\n" + rows.join("\n") +
        "\nstartX=" + (handleStart.style.left || "-") + " endX=" + (handleEnd.style.left || "-"),
      );
    }
  }

  function placeHandle(handle: HTMLDivElement, rect: { left: number; top: number; width: number; height: number }, kind: "start" | "end"): void {
    const { left, top, height } = contentRelativeRect(rect);
    handle.style.display = "block";
    // Both droplets hang below their line with the tip touching the bottom
    // edge — the start one under the first line's left edge, the end one
    // under the last line's right edge, exactly like native Android.
    if (kind === "start") {
      handle.style.left = `${left}px`;
      handle.style.top = `${top + height}px`;
    } else {
      handle.style.left = `${left + rect.width}px`;
      handle.style.top = `${top + height}px`;
    }
  }

  function stopEdgeScroll(): void {
    if (edgeScrollTimer !== undefined) {
      window.clearInterval(edgeScrollTimer);
      edgeScrollTimer = undefined;
    }
  }

  function startEdgeScroll(): void {
    if (!edgeScrollEnabled) return;
    if (edgeScrollTimer !== undefined || !lastTouchPoint) return;
    edgeScrollTimer = window.setInterval(() => {
      if (!lastTouchPoint) return;
      const bounds = scroller.getBoundingClientRect();
      let distance: number;
      let speed = 0;
      if (axis === "horizontal") {
        // Paged mode: the leading edge turns to the next/previous page.
        distance = bounds.right - EDGE_SCROLL_ZONE - lastTouchPoint.x;
        if (distance < 0) speed = Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil(-distance / 6) + 2);
        else if (lastTouchPoint.x - bounds.left < EDGE_SCROLL_ZONE) speed = -Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil((lastTouchPoint.x - bounds.left) / 6) + 2);
        if (speed === 0) { stopEdgeScroll(); return; }
        scroller.scrollLeft += speed;
      } else {
        distance = bounds.bottom - EDGE_SCROLL_ZONE - lastTouchPoint.y;
        if (distance < 0) speed = Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil(-distance / 6) + 2);
        else if (lastTouchPoint.y - bounds.top < EDGE_SCROLL_ZONE) speed = -Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil((lastTouchPoint.y - bounds.top) / 6) + 2);
        if (speed === 0) { stopEdgeScroll(); return; }
        scroller.scrollTop += speed;
      }
      const caret = caretAt(lastTouchPoint);
      if (caret) {
        if (manipulating === "handle-start") anchor = caret;
        else if (manipulating === "gesture") extendGesture(caret);
        else focus = caret;
      }
      draw();
      events.onDrag?.(buildRange());
    }, 16);
  }

  function trackEdgeScroll(point: TouchPoint): void {
    if (!edgeScrollEnabled) return;
    const bounds = scroller.getBoundingClientRect();
    const nearEdge = axis === "horizontal"
      ? point.x > bounds.right - EDGE_SCROLL_ZONE || point.x - bounds.left < EDGE_SCROLL_ZONE
      : point.y > bounds.bottom - EDGE_SCROLL_ZONE || point.y - bounds.top < EDGE_SCROLL_ZONE;
    if (nearEdge) startEdgeScroll();
    else stopEdgeScroll();
  }

  function beginManipulating(kind: ManipulatingKind, point: TouchPoint): void {
    manipulating = kind;
    lastTouchPoint = point;
    if (kind === "gesture") {
      const caret = caretAt(point);
      if (!caret) { manipulating = null; return; }
      const word = wordAt(caret);
      anchor = word.start;
      focus = word.end;
      wordStart = word.start;
      wordEnd = word.end;
      // A fresh gesture replaces whatever selection was up before.
      events.onClear?.();
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(10);
    }
    state = "manipulating";
    draw();
    events.onDrag?.(buildRange());
  }

  /** Dragging during a gesture extends the word selection outward. */
  function extendGesture(caret: CaretPoint): void {
    // A mouse drag starts from the exact character under the press, not a word.
    if (!wordStart || !wordEnd) { focus = caret; return; }
    if (compareCarets(caret, wordStart) <= 0) anchor = caret;
    else if (compareCarets(caret, wordEnd) >= 0) focus = caret;
    // Inside the original word: keep the word selection untouched.
  }

  function updateFocus(point: TouchPoint): void {
    const caret = caretAt(point);
    if (caret) {
      // Dragging the start handle moves the anchor; anything else moves the
      // end. Gestures extend from the word boundaries.
      if (manipulating === "handle-start") anchor = caret;
      else if (manipulating === "gesture") extendGesture(caret);
      else focus = caret;
    }
    lastTouchPoint = point;
    draw();
    events.onDrag?.(buildRange());
  }

  function finishManipulating(): void {
    stopEdgeScroll();
    const range = buildRange();
    manipulating = null;
    if (!range) {
      clear();
      return;
    }
    state = "selected";
    draw();
    events.onFinish?.(range);
  }

  function handleNear(point: TouchPoint): "start" | "end" | null {
    const bounds = content.getBoundingClientRect();
    // The grab box is the droplet itself (18px wide, hanging below the line).
    // A generous radius stole presses inside the selection — the selection then
    // never dismissed and the text looked stuck.
    const near = (handle: HTMLDivElement): boolean => {
      if (handle.style.display === "none") return false;
      const left = parseFloat(handle.style.left) + bounds.left;
      const top = parseFloat(handle.style.top) + bounds.top;
      return Math.abs(point.x - left) <= 11 && point.y >= top - 4 && point.y <= top + 20;
    };
    if (near(handleStart)) return "start";
    if (near(handleEnd)) return "end";
    return null;
  }

  function onTouchStart(event: TouchEvent): void {
    lastTouchAt = Date.now();
    if (event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const point = { x: touch.clientX, y: touch.clientY };
    touchStartPoint = point;
    lastTouchPoint = point;
    touchStartTime = Date.now();
    if (state === "selected") {
      const handle = handleNear(point);
      if (handle) {
        beginManipulating(handle === "start" ? "handle-start" : "handle-end", point);
        // A handle drag hides the toolbar until the gesture settles.
        events.onClear?.();
        return;
      }
      if (moved(point)) return;
    }
    window.clearTimeout(longPressTimer);
    longPressTimer = window.setTimeout(() => {
      if (state === "manipulating" || !touchStartPoint || moved({ x: lastTouchPoint?.x ?? point.x, y: lastTouchPoint?.y ?? point.y })) return;
      beginManipulating("gesture", lastTouchPoint ?? point);
    }, LONG_PRESS_MS);
  }

  function onTouchMove(event: TouchEvent): void {
    lastTouchAt = Date.now();
    if (event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    const point = { x: touch.clientX, y: touch.clientY };
    lastTouchPoint = point;
    if (manipulating) {
      // Scrolling must not run away from the selection gesture; every move
      // counts while a selection is being manipulated (no slop here).
      event.preventDefault();
      updateFocus(point);
      trackEdgeScroll(point);
      return;
    }
    // Finger moved before the long-press fired: this is a scroll, not a select.
    if (moved(point)) window.clearTimeout(longPressTimer);
  }

  function onTouchEnd(): void {
    lastTouchAt = Date.now();
    window.clearTimeout(longPressTimer);
    if (manipulating) {
      finishManipulating();
      return;
    }
    // A quick tap on an existing selection dismisses it.
    if (state === "selected" && Date.now() - touchStartTime < 350 && lastTouchPoint && !moved(lastTouchPoint)) clear();
  }

  function onTouchCancel(): void {
    window.clearTimeout(longPressTimer);
    if (manipulating) finishManipulating();
  }

  /** Select the word under a point and publish it (desktop double-click). */
  function selectWordAt(point: TouchPoint): void {
    const caret = caretAt(point);
    if (!caret) return;
    const word = wordAt(caret);
    anchor = word.start;
    focus = word.end;
    wordStart = word.start;
    wordEnd = word.end;
    manipulating = null;
    state = "selected";
    events.onClear?.();
    draw();
    const range = buildRange();
    if (range) events.onFinish?.(range);
  }

  function onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    if (Date.now() - lastTouchAt < 1_000) return;
    const point = { x: event.clientX, y: event.clientY };
    mouseDownPoint = point;
    mouseDragging = false;
    touchStartPoint = point;
    lastTouchPoint = point;
    if (state === "selected") {
      const handle = handleNear(point);
      if (handle) {
        event.preventDefault();
        beginManipulating(handle === "start" ? "handle-start" : "handle-end", point);
        events.onClear?.();
        return;
      }
    }
    if (event.detail >= 2) {
      event.preventDefault();
      selectWordAt(point);
      return;
    }
    const caret = caretAt(point);
    if (!caret) return;
    // Suppress the native selection: its justify handling paints the whole
    // line box out to the margin, which is the very artefact this engine
    // exists to avoid.
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    anchor = caret;
    focus = caret;
    wordStart = null;
    wordEnd = null;
    manipulating = "gesture";
    state = "manipulating";
    events.onClear?.();
  }

  function onMouseMove(event: MouseEvent): void {
    if (!mouseDownPoint || !manipulating) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!mouseDragging) {
      if (!moved(point)) return;
      mouseDragging = true;
    }
    event.preventDefault();
    updateFocus(point);
    trackEdgeScroll(point);
  }

  function onMouseUp(): void {
    if (!mouseDownPoint) return;
    mouseDownPoint = null;
    mouseDragging = false;
    stopEdgeScroll();
    if (manipulating) finishManipulating();
  }

  function clear(): void {
    window.clearTimeout(longPressTimer);
    stopEdgeScroll();
    state = "idle";
    anchor = null;
    focus = null;
    wordStart = null;
    wordEnd = null;
    manipulating = null;
    touchStartPoint = null;
    highlight.replaceChildren();
    handleStart.style.display = "none";
    handleEnd.style.display = "none";
    events.onClear?.();
  }

  const onContextMenu = (event: Event): void => {
    if (content.contains(event.target as Node)) event.preventDefault();
  };

  // A resize/rotation/DevTools device switch reflows the text; bands and
  // handles must follow, otherwise they sit at the old coordinates.
  const onWindowResize = (): void => {
    if (state === "idle") return;
    draw();
    events.onDrag?.(buildRange());
  };
  window.addEventListener("resize", onWindowResize);
  window.visualViewport?.addEventListener("resize", onWindowResize);
  content.addEventListener("mousedown", onMouseDown);
  doc.addEventListener("mousemove", onMouseMove, { passive: false });
  doc.addEventListener("mouseup", onMouseUp);
  content.addEventListener("touchstart", onTouchStart, { passive: true });
  content.addEventListener("touchmove", onTouchMove, { passive: false });
  content.addEventListener("touchend", onTouchEnd, { passive: true });
  content.addEventListener("touchcancel", onTouchCancel, { passive: true });
  content.addEventListener("contextmenu", onContextMenu);

  return {
    hasSelection: () => state === "selected",
    isActive: () => state !== "idle",
    getRange: () => (state === "selected" ? buildRange() : null),
    clear,
    destroy: () => {
      content.removeEventListener("mousedown", onMouseDown);
      doc.removeEventListener("mousemove", onMouseMove);
      doc.removeEventListener("mouseup", onMouseUp);
      content.removeEventListener("touchstart", onTouchStart);
      content.removeEventListener("touchmove", onTouchMove);
      content.removeEventListener("touchend", onTouchEnd);
      content.removeEventListener("touchcancel", onTouchCancel);
      content.removeEventListener("contextmenu", onContextMenu);
      window.clearTimeout(longPressTimer);
      stopEdgeScroll();
      liftObserver.disconnect();
      window.removeEventListener("resize", onWindowResize);
      window.visualViewport?.removeEventListener("resize", onWindowResize);
      highlightLayer.remove();
      uiLayer.remove();
      for (const [element, saved] of adjustedChildren) {
        element.style.position = saved.position;
        element.style.zIndex = saved.zIndex;
      }
      content.style.userSelect = previousUserSelect;
      content.style.webkitUserSelect = "";
    },
  };
}

/** Expand a collapsed caret to the word under it, like the browser does. */
function expandToWord(doc: Document, content: HTMLElement, caret: CaretPoint): { start: CaretPoint; end: CaretPoint } {
  // Chinese uses the bundled jieba dictionary: the engine's own word
  // boundaries for CJK are character-level and cut words like 革命家 short.
  const nearby = caret.node.data.slice(Math.max(0, caret.offset - 16), Math.min(caret.node.data.length, caret.offset + 16));
  const isCjk = /[\u3400-\u9fff\uf900-\ufaff]/.test(nearby);
  // Load the dictionary on first use when the warmup has not landed yet.
  if (!zhWordCutter && isCjk) void prefetchZhWordDictionary();
  if (zhWordCutter && isCjk) {
    const cut = zhWordCutter(caret.node.data, caret.offset);
    if (cut && cut.end > cut.start) {
      return { start: { node: caret.node, offset: cut.start }, end: { node: caret.node, offset: cut.end } };
    }
  }
  // Selection.modify() uses the engine's own word dictionary (Blink/WebKit
  // carry proper CJK segmentation, Intl.Segmenter on Chromium does not).
  // A transient collapsed selection is extended and read back within one
  // synchronous block, so no native UI ever gets a chance to appear.
  const selection = window.getSelection();
  if (selection && typeof selection.modify === "function") {
    // Chrome clamps Selection.modify on user-select:none content, so the
    // content is made selectable for this synchronous block only — no frame
    // can render while the temporary selection exists.
    const previous = content.style.userSelect;
    const previousWebkit = content.style.webkitUserSelect;
    content.style.userSelect = "";
    content.style.webkitUserSelect = "";
    try {
      const base = doc.createRange();
      base.setStart(caret.node, caret.offset);
      base.setEnd(caret.node, caret.offset);
      selection.removeAllRanges();
      selection.addRange(base);
      selection.modify("extend", "backward", "word");
      const startNode = selection.focusNode;
      const startOffset = selection.focusOffset;
      selection.removeAllRanges();
      selection.addRange(base);
      selection.modify("extend", "forward", "word");
      const endNode = selection.focusNode;
      const endOffset = selection.focusOffset;
      if (selection.isCollapsed) throw new Error("modify clamped by user-select");
      if (startNode instanceof Text && endNode instanceof Text && content.contains(startNode) && content.contains(endNode)) {
        return { start: { node: startNode, offset: startOffset }, end: { node: endNode, offset: endOffset } };
      }
    } catch {
      // fall through to Intl.Segmenter
    } finally {
      content.style.userSelect = previous;
      content.style.webkitUserSelect = previousWebkit;
      selection.removeAllRanges();
    }
  }
  const text = caret.node.data;
  let start = caret.offset;
  let end = Math.min(caret.offset + 1, text.length);
  try {
    const lang = doc.documentElement?.lang || "zh";
    const segmenter = new Intl.Segmenter(lang, { granularity: "word" });
    for (const segment of segmenter.segment(text)) {
      const from = segment.index;
      const to = from + segment.segment.length;
      if (caret.offset >= from && caret.offset < to) { start = from; end = to; break; }
    }
  } catch { /* Intl.Segmenter unavailable: single character */ }
  return { start: { node: caret.node, offset: start }, end: { node: caret.node, offset: end } };
}

/** Word range at a viewport point — used for desktop double-click selection. */
export function wordRangeAtPoint(content: HTMLElement, x: number, y: number): Range | null {
  const doc = content.ownerDocument;
  const finder = doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  let caret: CaretPoint | null = null;
  for (const dy of CARET_PROBE_OFFSETS) {
    const range = finder.caretRangeFromPoint?.(x, y + dy);
    const node = range?.startContainer;
    if (range && node instanceof Text && content.contains(node)) {
      caret = { node, offset: range.startOffset };
      break;
    }
  }
  if (!caret) return null;
  const word = expandToWord(doc, content, caret);
  const probe = doc.createRange();
  probe.setStart(word.start.node, word.start.offset);
  probe.setEnd(word.start.node, word.start.offset);
  const other = doc.createRange();
  other.setStart(word.end.node, word.end.offset);
  other.setEnd(word.end.node, word.end.offset);
  const forward = probe.compareBoundaryPoints(Range.START_TO_START, other) <= 0;
  const range = doc.createRange();
  if (forward) {
    range.setStart(word.start.node, word.start.offset);
    range.setEnd(word.end.node, word.end.offset);
  } else {
    range.setStart(word.end.node, word.end.offset);
    range.setEnd(word.start.node, word.start.offset);
  }
  return range.collapsed ? null : range;
}
