// Self-drawn text selection engine for Web, Android, iOS, and HarmonyOS.
//
// Touch browsers draw their own copy/share menu over native selections and
// cannot be suppressed reliably, while Chromium paints ::selection across
// trailing justified line boxes and block indents. Keeping native selection
// disabled via user-select:none and drawing text-slice bands + SVG teardrop
// handles gives consistent behaviour across platforms while feeding standard
// DOM Ranges to ReaderSelectionPopover and textAnchorFromRange.

import {
  buildNormalizedRange,
  caretAtPoint,
  compareCarets,
  measureCollapsedCaretBand,
} from "./selection/caretHitTest";
import {
  extractSelectionText,
  isEditableElement,
  isIgnoredTarget,
  isSelectableTextNode,
} from "./selection/domFilter";
import { createEdgeScroller } from "./selection/edgeScroll";
import { measureSelectionGeometry } from "./selection/geometry";
import { createSelectionOverlay } from "./selection/overlay";
import type {
  CaretPoint,
  ManipulatingKind,
  Point,
  SelectionBand,
  SelfSelectionController,
  SelfSelectionEvents,
  SelfSelectionOptions,
} from "./selection/types";
import {
  blockCaretsAtPoint,
  configureZhWordCutting,
  expandToWord,
  prefetchZhWordDictionary,
  wordRangeAtPoint,
} from "./selection/wordSegmentation";

export {
  configureZhWordCutting,
  prefetchZhWordDictionary,
  wordRangeAtPoint,
};
export type {
  SelfSelectionController,
  SelfSelectionEvents,
  SelfSelectionOptions,
  SelectionBand,
};

/** Copy plain text via Clipboard API, optional desktop host bridge, or execCommand fallback. */
export async function copyPlainText(
  doc: Document,
  text: string,
  desktopWrite?: (value: string) => Promise<boolean>,
): Promise<void> {
  const clipboard = doc.defaultView?.navigator?.clipboard;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text);
      return;
    } catch {
      // Fall through to host bridge / execCommand fallback.
    }
  }
  if (desktopWrite && (await desktopWrite(text))) return;

  const active = doc.activeElement;
  const input = doc.createElement("textarea");
  input.value = text;
  input.setAttribute("readonly", "");
  Object.assign(input.style, {
    position: "fixed",
    left: "-9999px",
    top: "0",
    opacity: "0",
  } as CSSStyleDeclaration);
  doc.body?.append(input);
  input.select();
  try {
    doc.execCommand?.("copy");
  } finally {
    doc.defaultView?.getSelection()?.removeAllRanges();
    input.remove();
    if (active instanceof HTMLElement && active.isConnected) {
      active.focus({ preventScroll: true });
    }
  }
}

const LONG_PRESS_MS = 400;
const TOUCH_MOVE_SLOP_PX = 12;
const MOUSE_MOVE_SLOP_PX = 4;
const EMULATED_MOUSE_COOLDOWN_MS = 800;

export function createSelfSelection(
  content: HTMLElement,
  scroller: HTMLElement,
  events: SelfSelectionEvents,
  options: SelfSelectionOptions = {},
): SelfSelectionController {
  const axis = options.axis ?? "vertical";
  const edgeScrollEnabled = options.edgeScroll !== false;
  const mouseTarget = options.mouseSurface ?? content;
  const doc = content.ownerDocument;
  const overlay = createSelectionOverlay(doc, content, options.overlayZIndex ?? 1);

  const previousUserSelect = content.style.userSelect;
  const previousWebkitUserSelect = content.style.webkitUserSelect;
  const previousTouchAction = content.style.touchAction;
  content.style.userSelect = "none";
  content.style.webkitUserSelect = "none";

  let state: "idle" | "manipulating" | "selected" = "idle";
  let anchor: CaretPoint | null = null;
  let focus: CaretPoint | null = null;
  let wordStart: CaretPoint | null = null;
  let wordEnd: CaretPoint | null = null;
  let manipulating: ManipulatingKind | null = null;

  let longPressTimer: number | undefined;
  let touchStartPoint: Point | null = null;
  let touchStartScrollLeft = 0;
  let touchStartScrollTop = 0;
  let lastTouchPoint: Point | null = null;
  let lastTouchAt = 0;

  let mouseDownPoint: Point | null = null;
  let pendingMouseCaret: CaretPoint | null = null;
  let mouseDragging = false;
  let lastBoundingRect: SelectionBand | null = null;
  let handledCopyEvent = false;
  let copyFallbackTimer: number | undefined;

  const resolveCaret = (point: Point, strict: boolean): CaretPoint | null => {
    const bounds = typeof scroller.getBoundingClientRect === "function" ? scroller.getBoundingClientRect() : null;
    return caretAtPoint(doc, content, point, {
      strict,
      bounds,
      clampToBounds: !strict && axis === "horizontal",
    });
  };

  const setTouchActionLock = (locked: boolean): void => {
    content.style.touchAction = locked ? "none" : previousTouchAction;
  };

  const syncStateAttributes = (): void => {
    if (state === "idle") {
      delete content.dataset.selfSelectionActive;
      delete content.dataset.selfSelectionManipulating;
      return;
    }
    content.dataset.selfSelectionActive = "true";
    if (state === "manipulating") {
      content.dataset.selfSelectionManipulating = "true";
    } else {
      delete content.dataset.selfSelectionManipulating;
    }
  };

  const exceededSlop = (origin: Point | null, current: Point, slop: number): boolean => {
    if (!origin) return false;
    return Math.abs(current.x - origin.x) > slop || Math.abs(current.y - origin.y) > slop;
  };

  const currentNormalized = () => buildNormalizedRange(doc, anchor, focus);

  function draw(): { range: Range | null; rect: SelectionBand | null } {
    const normalized = currentNormalized();
    overlay.hideHandles();
    if (!normalized) {
      overlay.renderBands([]);
      lastBoundingRect = null;
      if (anchor && (manipulating === "handle-start" || manipulating === "handle-end")) {
        const collapsed = measureCollapsedCaretBand(doc, anchor);
        if (collapsed) overlay.placeHandle("start", collapsed);
      }
      return { range: null, rect: null };
    }

    const geometry = measureSelectionGeometry(doc, content, normalized.range);
    overlay.renderBands(geometry.bands);
    if (geometry.startAnchor) overlay.placeHandle("start", geometry.startAnchor);
    if (geometry.endAnchor) overlay.placeHandle("end", geometry.endAnchor);
    lastBoundingRect = geometry.boundingRect;

    overlay.updateDebug(
      `bands=${geometry.bands.length}\n` +
        `start=${geometry.startAnchor ? `${Math.round(geometry.startAnchor.left)},${Math.round(geometry.startAnchor.top + geometry.startAnchor.height)}` : "-"}\n` +
        `end=${geometry.endAnchor ? `${Math.round(geometry.endAnchor.left + geometry.endAnchor.width)},${Math.round(geometry.endAnchor.top + geometry.endAnchor.height)}` : "-"}`,
    );

    return { range: normalized.range, rect: geometry.boundingRect };
  }

  function extendGesture(caret: CaretPoint): void {
    if (!wordStart || !wordEnd) {
      focus = caret;
      return;
    }
    if (compareCarets(doc, caret, wordStart) <= 0) {
      anchor = caret;
      focus = wordEnd;
    } else if (compareCarets(doc, caret, wordEnd) >= 0) {
      anchor = wordStart;
      focus = caret;
    } else {
      anchor = wordStart;
      focus = wordEnd;
    }
  }

  function applyCaretMove(caret: CaretPoint): void {
    if (manipulating === "handle-start") anchor = caret;
    else if (manipulating === "gesture") extendGesture(caret);
    else focus = caret;
  }

  const edgeScroller = createEdgeScroller(scroller, axis, edgeScrollEnabled, (point) => {
    const caret = resolveCaret(point, false);
    if (caret) applyCaretMove(caret);
    const { range, rect } = draw();
    events.onDrag?.(range, rect ?? undefined);
  });

  function beginManipulating(kind: ManipulatingKind, point: Point): void {
    window.clearTimeout(longPressTimer);
    manipulating = kind;
    lastTouchPoint = point;
    if (kind === "gesture") {
      const caret = resolveCaret(point, true);
      if (!caret) {
        manipulating = null;
        return;
      }
      const word = expandToWord(doc, content, caret);
      anchor = word.start;
      focus = word.end;
      wordStart = word.start;
      wordEnd = word.end;
      try {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(10);
      } catch { /* ignore strict WebView vibrate rejections */ }
    }
    state = "manipulating";
    syncStateAttributes();
    setTouchActionLock(true);
    events.onClear?.();
    const { range, rect } = draw();
    events.onDrag?.(range, rect ?? undefined);
  }

  function updateFocus(point: Point): void {
    const caret = resolveCaret(point, false);
    if (caret) applyCaretMove(caret);
    lastTouchPoint = point;
    const { range, rect } = draw();
    events.onDrag?.(range, rect ?? undefined);
  }

  function finalizeSelection(): boolean {
    const normalized = currentNormalized();
    if (!normalized) {
      clear();
      return false;
    }
    // Lock anchor <= focus to match the visual start/end handles after any cross-drag.
    anchor = normalized.start;
    focus = normalized.end;
    state = "selected";
    syncStateAttributes();
    setTouchActionLock(false);
    const { range, rect } = draw();
    if (range) events.onFinish?.(range, rect ?? undefined);
    return Boolean(range);
  }

  function finishManipulating(): void {
    edgeScroller.stop();
    manipulating = null;
    finalizeSelection();
  }

  function commitRangeCarets(start: CaretPoint, end: CaretPoint): boolean {
    if (state !== "idle") events.onClear?.();
    anchor = start;
    focus = end;
    wordStart = start;
    wordEnd = end;
    manipulating = null;
    return finalizeSelection();
  }

  function cancelPending(): void {
    window.clearTimeout(longPressTimer);
    if (!manipulating) {
      touchStartPoint = null;
      lastTouchPoint = null;
    }
  }

  function clear(): void {
    const wasActive = state !== "idle";
    window.clearTimeout(longPressTimer);
    edgeScroller.stop();
    setTouchActionLock(false);
    state = "idle";
    syncStateAttributes();
    anchor = null;
    focus = null;
    wordStart = null;
    wordEnd = null;
    manipulating = null;
    touchStartPoint = null;
    lastTouchPoint = null;
    mouseDownPoint = null;
    pendingMouseCaret = null;
    mouseDragging = false;
    lastBoundingRect = null;
    overlay.clear();
    if (wasActive) events.onClear?.();
  }

  function onTouchStart(event: TouchEvent): void {
    lastTouchAt = Date.now();
    if (event.touches.length !== 1) {
      window.clearTimeout(longPressTimer);
      if (manipulating) finishManipulating();
      return;
    }
    const touch = event.touches[0]!;
    const point: Point = { x: touch.clientX, y: touch.clientY };
    touchStartPoint = point;
    touchStartScrollLeft = scroller.scrollLeft || 0;
    touchStartScrollTop = scroller.scrollTop || 0;
    lastTouchPoint = point;

    if (state === "selected") {
      const handle = overlay.handleNear(point);
      if (handle) {
        if (event.cancelable) event.preventDefault();
        beginManipulating(handle === "start" ? "handle-start" : "handle-end", point);
        return;
      }
    }

    if (isIgnoredTarget(content, event.target)) return;

    window.clearTimeout(longPressTimer);
    longPressTimer = window.setTimeout(() => {
      const current = lastTouchPoint ?? point;
      if (state === "manipulating" || !touchStartPoint) return;
      if (exceededSlop(touchStartPoint, current, TOUCH_MOVE_SLOP_PX)) return;
      beginManipulating("gesture", current);
    }, LONG_PRESS_MS);
  }

  function onTouchMove(event: TouchEvent): void {
    lastTouchAt = Date.now();
    if (event.touches.length !== 1) {
      window.clearTimeout(longPressTimer);
      return;
    }
    const touch = event.touches[0]!;
    const point: Point = { x: touch.clientX, y: touch.clientY };
    lastTouchPoint = point;

    if (manipulating) {
      if (event.cancelable) event.preventDefault();
      updateFocus(point);
      edgeScroller.track(point);
      return;
    }

    if (exceededSlop(touchStartPoint, point, TOUCH_MOVE_SLOP_PX)) {
      window.clearTimeout(longPressTimer);
    }
  }

  function onTouchEnd(): void {
    lastTouchAt = Date.now();
    window.clearTimeout(longPressTimer);
    if (manipulating) {
      finishManipulating();
      return;
    }
    if (
      state === "selected" &&
      touchStartPoint &&
      lastTouchPoint &&
      !exceededSlop(touchStartPoint, lastTouchPoint, TOUCH_MOVE_SLOP_PX)
    ) {
      clear();
    }
  }

  function onTouchCancel(): void {
    window.clearTimeout(longPressTimer);
    touchStartPoint = null;
    lastTouchPoint = null;
    if (manipulating) finishManipulating();
  }

  function onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    if (Date.now() - lastTouchAt < EMULATED_MOUSE_COOLDOWN_MS) return;

    if (mouseTarget === scroller) {
      const rect = scroller.getBoundingClientRect();
      if (
        rect.width > 0
        && rect.height > 0
        && (
          event.clientX >= rect.left + scroller.clientLeft + scroller.clientWidth
          || event.clientY >= rect.top + scroller.clientTop + scroller.clientHeight
        )
      ) {
        return;
      }
    }

    const point: Point = { x: event.clientX, y: event.clientY };

    if (state === "selected") {
      const handle = overlay.handleNear(point);
      if (handle) {
        event.preventDefault();
        mouseDownPoint = point;
        mouseDragging = true;
        touchStartPoint = point;
        lastTouchPoint = point;
        beginManipulating(handle === "start" ? "handle-start" : "handle-end", point);
        return;
      }
    }

    if (isIgnoredTarget(mouseTarget, event.target)) {
      if (state === "selected") clear();
      return;
    }

    if (event.detail >= 2) {
      const caret = resolveCaret(point, true);
      if (!caret) {
        if (state === "selected") clear();
        return;
      }
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      if (event.detail >= 3) {
        const block = blockCaretsAtPoint(doc, content, point.x, point.y);
        if (block) commitRangeCarets(block.start, block.end);
      } else {
        const word = expandToWord(doc, content, caret);
        commitRangeCarets(word.start, word.end);
      }
      return;
    }

    mouseDownPoint = point;
    mouseDragging = false;
    touchStartPoint = point;
    lastTouchPoint = point;
    // Allow mouse drags to begin cleanly from indents, line gaps, or paper margins.
    pendingMouseCaret = resolveCaret(point, false);
  }

  function onMouseMove(event: MouseEvent): void {
    if (!mouseDownPoint) return;
    const point: Point = { x: event.clientX, y: event.clientY };

    if (!mouseDragging) {
      if (!exceededSlop(mouseDownPoint, point, MOUSE_MOVE_SLOP_PX)) return;
      const startCaret = pendingMouseCaret ?? resolveCaret(point, false);
      if (!startCaret) return;
      mouseDragging = true;
      window.getSelection()?.removeAllRanges();
      anchor = startCaret;
      focus = startCaret;
      wordStart = null;
      wordEnd = null;
      manipulating = "gesture";
      state = "manipulating";
      syncStateAttributes();
      setTouchActionLock(true);
      events.onClear?.();
    }

    if (!manipulating) return;
    if (event.cancelable) event.preventDefault();
    updateFocus(point);
    edgeScroller.track(point);
  }

  function onMouseUp(): void {
    if (!mouseDownPoint) return;
    const wasDragging = mouseDragging;
    mouseDownPoint = null;
    pendingMouseCaret = null;
    mouseDragging = false;
    edgeScroller.stop();
    if (manipulating) {
      finishManipulating();
      return;
    }
    if (!wasDragging && state === "selected") {
      clear();
    }
  }

  const onContextMenu = (event: Event): void => {
    if (options.allowDesktopContextMenu && Date.now() - lastTouchAt >= EMULATED_MOUSE_COOLDOWN_MS) {
      return;
    }
    if (event.target instanceof Node && mouseTarget.contains(event.target)) {
      event.preventDefault();
    }
  };

  function getSelectedText(): string {
    if (state !== "selected") return "";
    const normalized = currentNormalized();
    if (!normalized) return "";
    return extractSelectionText(doc, content, normalized.range);
  }

  function hasNativeSelection(): boolean {
    const native = doc.defaultView?.getSelection() ?? window.getSelection();
    return Boolean(native && !native.isCollapsed && native.toString().length > 0);
  }

  function canInterceptCopy(target: EventTarget | null): boolean {
    if (state !== "selected") return false;
    if (isEditableElement(target) || isEditableElement(doc.activeElement)) return false;
    if (hasNativeSelection()) return false;
    return getSelectedText().length > 0;
  }

  const onCopy = (event: ClipboardEvent): void => {
    if (!canInterceptCopy(event.target)) return;
    const text = getSelectedText();
    if (!text) return;
    if (event.clipboardData) {
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      handledCopyEvent = true;
      return;
    }
    handledCopyEvent = true;
    void copyPlainText(doc, text);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.repeat) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    const isCopyKey = event.key.toLowerCase() === "c" || (event.key === "Process" && event.code === "KeyC");
    if (!isCopyKey || !canInterceptCopy(event.target)) return;
    const text = getSelectedText();
    if (!text) return;

    handledCopyEvent = false;
    window.clearTimeout(copyFallbackTimer);
    copyFallbackTimer = window.setTimeout(() => {
      copyFallbackTimer = undefined;
      if (handledCopyEvent) return;
      void copyPlainText(doc, text);
    }, 0);
  };

  const onViewportResize = (): void => {
    if (state === "idle") return;
    const { range, rect } = draw();
    events.onDrag?.(range, rect ?? undefined);
  };

  let resizeFrame: number | undefined;
  const contentObserver = typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(() => {
      if (state === "idle" || resizeFrame !== undefined) return;
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = undefined;
        onViewportResize();
      });
    })
    : undefined;
  contentObserver?.observe(content);

  const onScrollerScroll = (): void => {
    if (manipulating || !touchStartPoint) return;
    // Ignore subpixel/DPR-quantized 0-1px scroll re-sync events (e.g. Android fractional DPR).
    if (
      Math.abs((scroller.scrollLeft || 0) - touchStartScrollLeft) >= 2
      || Math.abs((scroller.scrollTop || 0) - touchStartScrollTop) >= 2
    ) {
      cancelPending();
    }
  };

  const onWindowBlur = (): void => {
    window.clearTimeout(longPressTimer);
    touchStartPoint = null;
    lastTouchPoint = null;
    if (manipulating) finishManipulating();
    mouseDownPoint = null;
    pendingMouseCaret = null;
    mouseDragging = false;
  };

  window.addEventListener("resize", onViewportResize);
  window.addEventListener("blur", onWindowBlur);
  window.visualViewport?.addEventListener("resize", onViewportResize);
  scroller.addEventListener("scroll", onScrollerScroll, { passive: true });
  mouseTarget.addEventListener("mousedown", onMouseDown);
  doc.addEventListener("mousemove", onMouseMove, { passive: false });
  doc.addEventListener("mouseup", onMouseUp);
  doc.addEventListener("copy", onCopy as EventListener);
  doc.addEventListener("keydown", onKeyDown);
  content.addEventListener("touchstart", onTouchStart, { passive: false });
  content.addEventListener("touchmove", onTouchMove, { passive: false });
  content.addEventListener("touchend", onTouchEnd, { passive: true });
  content.addEventListener("touchcancel", onTouchCancel, { passive: true });
  mouseTarget.addEventListener("contextmenu", onContextMenu);

  return {
    hasSelection: () => state === "selected",
    isActive: () => state !== "idle",
    getRange: () => (state === "selected" ? currentNormalized()?.range ?? null : null),
    getText: getSelectedText,
    getBoundingRect: () => {
      if (state === "idle") return null;
      const normalized = currentNormalized();
      if (!normalized) return lastBoundingRect;
      const geometry = measureSelectionGeometry(doc, content, normalized.range);
      lastBoundingRect = geometry.boundingRect;
      return geometry.boundingRect;
    },
    setRange(range: Range): boolean {
      const start = range.startContainer;
      const end = range.endContainer;
      if (!isSelectableTextNode(content, start) || !isSelectableTextNode(content, end)) return false;
      return commitRangeCarets(
        { node: start, offset: Math.max(0, Math.min(range.startOffset, start.data.length)) },
        { node: end, offset: Math.max(0, Math.min(range.endOffset, end.data.length)) },
      );
    },
    redraw(): void {
      if (state === "idle") return;
      if (!currentNormalized()) {
        clear();
        return;
      }
      draw();
    },
    cancelPending,
    clear,
    destroy(): void {
      mouseTarget.removeEventListener("mousedown", onMouseDown);
      doc.removeEventListener("mousemove", onMouseMove);
      doc.removeEventListener("mouseup", onMouseUp);
      doc.removeEventListener("copy", onCopy as EventListener);
      doc.removeEventListener("keydown", onKeyDown);
      content.removeEventListener("touchstart", onTouchStart);
      content.removeEventListener("touchmove", onTouchMove);
      content.removeEventListener("touchend", onTouchEnd);
      content.removeEventListener("touchcancel", onTouchCancel);
      mouseTarget.removeEventListener("contextmenu", onContextMenu);
      scroller.removeEventListener("scroll", onScrollerScroll);
      contentObserver?.disconnect();
      if (resizeFrame !== undefined) window.cancelAnimationFrame(resizeFrame);
      window.clearTimeout(longPressTimer);
      window.clearTimeout(copyFallbackTimer);
      edgeScroller.stop();
      window.removeEventListener("resize", onViewportResize);
      window.removeEventListener("blur", onWindowBlur);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      overlay.destroy();
      delete content.dataset.selfSelectionActive;
      delete content.dataset.selfSelectionManipulating;
      content.style.userSelect = previousUserSelect;
      content.style.webkitUserSelect = previousWebkitUserSelect;
      content.style.touchAction = previousTouchAction;
    },
  };
}
