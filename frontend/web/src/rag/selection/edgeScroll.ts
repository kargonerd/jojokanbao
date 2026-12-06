import type { Point } from "./types";

const EDGE_SCROLL_ZONE = 72;
const EDGE_SCROLL_MAX_SPEED = 16;

export interface EdgeScroller {
  track(point: Point): void;
  stop(): void;
}

/** Auto-scroll `scroller` when dragging approaches either reading-axis edge. */
export function createEdgeScroller(
  scroller: HTMLElement,
  axis: "vertical" | "horizontal",
  enabled: boolean,
  onStep: (point: Point) => void,
): EdgeScroller {
  let timer: number | undefined;
  let activePoint: Point | null = null;

  const stop = (): void => {
    activePoint = null;
    if (timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };

  const computeSpeed = (point: Point): number => {
    const bounds = scroller.getBoundingClientRect();
    if (axis === "horizontal") {
      const rightGap = bounds.right - EDGE_SCROLL_ZONE - point.x;
      if (rightGap < 0) return Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil(-rightGap / 6) + 2);
      const leftGap = point.x - bounds.left;
      if (leftGap < EDGE_SCROLL_ZONE) return -Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil((EDGE_SCROLL_ZONE - leftGap) / 6) + 2);
      return 0;
    }
    const bottomGap = bounds.bottom - EDGE_SCROLL_ZONE - point.y;
    if (bottomGap < 0) return Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil(-bottomGap / 6) + 2);
    const topGap = point.y - bounds.top;
    if (topGap < EDGE_SCROLL_ZONE) return -Math.min(EDGE_SCROLL_MAX_SPEED, Math.ceil((EDGE_SCROLL_ZONE - topGap) / 6) + 2);
    return 0;
  };

  const start = (): void => {
    if (!enabled || timer !== undefined || !activePoint) return;
    timer = window.setInterval(() => {
      if (!activePoint) {
        stop();
        return;
      }
      const speed = computeSpeed(activePoint);
      if (speed === 0) {
        stop();
        return;
      }
      if (axis === "horizontal") scroller.scrollLeft += speed;
      else scroller.scrollTop += speed;
      onStep(activePoint);
    }, 16);
  };

  return {
    track(point: Point): void {
      if (!enabled) return;
      activePoint = point;
      if (computeSpeed(point) !== 0) start();
      else stop();
    },
    stop,
  };
}
