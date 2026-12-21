import type { HandleKind, Point, SelectionBand } from "./types";

const HANDLE_SIZE = 18;
const HANDLE_OUTER_PAD = 10;
const HANDLE_INNER_PAD = 6;
const HANDLE_TOP_PAD = 3;
const HANDLE_BOTTOM_PAD = 16;

export interface SelectionOverlay {
  renderBands(bands: SelectionBand[]): void;
  placeHandle(kind: HandleKind, rect: SelectionBand): void;
  hideHandles(): void;
  clear(): void;
  handleNear(point: Point): HandleKind | null;
  updateDebug(info: string): void;
  destroy(): void;
}

function createHandleElement(doc: Document, kind: HandleKind): HTMLDivElement {
  // Android-style teardrop: square corner points directly at the selection edge,
  // hanging below the line. Start squares top-right (18, 0) -> offset left:-18px;
  // End squares top-left (0, 0) -> offset left:0px.
  const handle = doc.createElement("div");
  handle.setAttribute("data-self-selection-handle", kind);
  Object.assign(handle.style, {
    position: "absolute",
    width: "0",
    height: "0",
    pointerEvents: "none",
    display: "none",
  } as CSSStyleDeclaration);

  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("width", String(HANDLE_SIZE));
  svg.setAttribute("height", String(HANDLE_SIZE));
  svg.style.position = "absolute";
  svg.style.left = kind === "start" ? `${-HANDLE_SIZE}px` : "0px";
  svg.style.top = "-1px";

  const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    kind === "start"
      ? "M9 0 H18 V9 A 9 9 0 1 1 9 0 Z"
      : "M9 0 H0 V9 A 9 9 0 1 0 9 0 Z",
  );
  path.setAttribute("fill", "#8b1a1a");
  svg.append(path);
  handle.append(svg);
  return handle;
}

/**
 * Create the 0x0 overlay layers inside `content` for highlights and handles.
 * Zero-sized containers with `overflow: visible` avoid ArkWeb grey-tile bugs;
 * non-overlapping line bands use translucent alpha fills rather than
 * `mix-blend-mode` because WebKit skips backdrop blending on 0x0 containers
 * and would otherwise paint opaque blocks over selected glyphs.
 */
export function createSelectionOverlay(doc: Document, content: HTMLElement, baseZIndex = 1): SelectionOverlay {
  const highlightLayer = doc.createElement("div");
  highlightLayer.setAttribute("data-self-selection-layer", "");
  highlightLayer.setAttribute("data-self-selection-v", "7");
  Object.assign(highlightLayer.style, {
    position: "absolute",
    left: "0",
    top: "0",
    width: "0",
    height: "0",
    pointerEvents: "none",
    zIndex: String(baseZIndex),
    overflow: "visible",
  } as CSSStyleDeclaration);

  const uiLayer = doc.createElement("div");
  uiLayer.setAttribute("data-self-selection-layer", "");
  Object.assign(uiLayer.style, {
    position: "absolute",
    left: "0",
    top: "0",
    width: "0",
    height: "0",
    pointerEvents: "none",
    zIndex: String(baseZIndex + 1),
    overflow: "visible",
  } as CSSStyleDeclaration);

  const handleStart = createHandleElement(doc, "start");
  const handleEnd = createHandleElement(doc, "end");
  uiLayer.append(handleStart, handleEnd);
  content.append(highlightLayer, uiLayer);

  let drawBase: { left: number; top: number; scrollLeft: number; scrollTop: number } | null = null;
  let debugBox: HTMLDivElement | null = null;

  const snapshotBase = () => {
    const rect = content.getBoundingClientRect();
    drawBase = {
      left: rect.left,
      top: rect.top,
      scrollLeft: content.scrollLeft || 0,
      scrollTop: content.scrollTop || 0,
    };
    return drawBase;
  };

  const toContentCoords = (rect: SelectionBand): SelectionBand => {
    const base = drawBase ?? snapshotBase();
    return {
      left: rect.left - base.left + base.scrollLeft,
      top: rect.top - base.top + base.scrollTop,
      width: rect.width,
      height: rect.height,
    };
  };

  const isDarkMode = (): boolean =>
    Boolean(content.closest(".book-reader-dark") ?? doc.querySelector(".book-reader-dark"));

  return {
    renderBands(bands: SelectionBand[]): void {
      snapshotBase();
      const dark = isDarkMode();
      const bandColor = dark ? "rgba(212, 102, 102, 0.3)" : "rgba(139, 26, 26, 0.2)";
      const fragment = doc.createDocumentFragment();
      for (const band of bands) {
        const { left, top, width, height } = toContentCoords(band);
        const el = doc.createElement("div");
        Object.assign(el.style, {
          position: "absolute",
          left: `${left}px`,
          top: `${top}px`,
          width: `${Math.max(2, width)}px`,
          height: `${height}px`,
          background: bandColor,
        } as CSSStyleDeclaration);
        fragment.appendChild(el);
      }
      highlightLayer.replaceChildren(fragment);
    },

    placeHandle(kind: HandleKind, rect: SelectionBand): void {
      const base = drawBase ?? snapshotBase();
      const { left, top, width, height } = toContentCoords(rect);
      const handle = kind === "start" ? handleStart : handleEnd;
      const svg = handle.firstElementChild as SVGSVGElement | null;
      const tipX = kind === "start" ? left : left + width;
      const tipY = top + height;
      handle.style.display = "block";
      handle.style.left = `${tipX}px`;
      handle.style.top = `${tipY}px`;
      if (svg) {
        let svgLeft = kind === "start" ? -HANDLE_SIZE : 0;
        let svgTop = -1;
        const style = doc.defaultView?.getComputedStyle(content);
        if (style?.overflowX === "hidden" && content.clientWidth > 0) {
          const visibleX = tipX - base.scrollLeft;
          svgLeft = Math.max(-visibleX, Math.min(content.clientWidth - visibleX - HANDLE_SIZE, svgLeft));
        }
        if (style?.overflowY === "hidden" && content.clientHeight > 0) {
          const visibleY = tipY - base.scrollTop;
          if (visibleY + HANDLE_SIZE > content.clientHeight) {
            svgTop = Math.max(-visibleY, content.clientHeight - visibleY - HANDLE_SIZE);
          }
        }
        svg.style.left = `${svgLeft}px`;
        svg.style.top = `${svgTop}px`;
      }
    },

    hideHandles(): void {
      handleStart.style.display = "none";
      handleEnd.style.display = "none";
    },

    clear(): void {
      drawBase = null;
      highlightLayer.replaceChildren();
      handleStart.style.display = "none";
      handleEnd.style.display = "none";
    },

    handleNear(point: Point): HandleKind | null {
      const base = content.getBoundingClientRect();
      const scrollLeft = content.scrollLeft || 0;
      const scrollTop = content.scrollTop || 0;

      const distanceToHandle = (handle: HTMLDivElement, kind: HandleKind): number | null => {
        if (handle.style.display === "none") return null;
        const tipX = Number.parseFloat(handle.style.left) + base.left - scrollLeft;
        const tipY = Number.parseFloat(handle.style.top) + base.top - scrollTop;
        const svg = handle.firstElementChild as SVGSVGElement | null;
        const svgLeft = svg ? Number.parseFloat(svg.style.left || "0") : (kind === "start" ? -HANDLE_SIZE : 0);
        const svgTop = svg ? Number.parseFloat(svg.style.top || "-1") : -1;
        // Asymmetric hit box: expand outward and below the droplet, but stop
        // just under the baseline so taps on the selected text never grab a handle.
        const boxLeft = tipX + svgLeft - (kind === "start" ? HANDLE_OUTER_PAD : HANDLE_INNER_PAD);
        const boxRight = tipX + svgLeft + HANDLE_SIZE + (kind === "start" ? HANDLE_INNER_PAD : HANDLE_OUTER_PAD);
        const boxTop = tipY + svgTop - HANDLE_TOP_PAD;
        const boxBottom = tipY + svgTop + HANDLE_SIZE + HANDLE_BOTTOM_PAD;
        if (point.x < boxLeft || point.x > boxRight || point.y < boxTop || point.y > boxBottom) return null;
        const centerX = tipX + svgLeft + HANDLE_SIZE / 2;
        const centerY = tipY + svgTop + HANDLE_SIZE / 2;
        const dx = point.x - centerX;
        const dy = point.y - centerY;
        return dx * dx + dy * dy;
      };

      const startDist = distanceToHandle(handleStart, "start");
      const endDist = distanceToHandle(handleEnd, "end");
      if (startDist === null && endDist === null) return null;
      if (startDist !== null && endDist !== null) {
        return startDist <= endDist ? "start" : "end";
      }
      return startDist !== null ? "start" : "end";
    },

    updateDebug(info: string): void {
      if (typeof location === "undefined" || !location.search.includes("seldebug")) return;
      if (!debugBox) {
        debugBox = doc.createElement("div");
        Object.assign(debugBox.style, {
          position: "fixed",
          left: "4px",
          top: "4px",
          zIndex: "9999",
          background: "rgba(0,0,0,.8)",
          color: "#fff",
          font: "10px/1.4 monospace",
          padding: "4px 6px",
          maxWidth: "95vw",
          whiteSpace: "pre-wrap",
          pointerEvents: "none",
        } as CSSStyleDeclaration);
        doc.body.appendChild(debugBox);
      }
      debugBox.textContent = info;
    },

    destroy(): void {
      highlightLayer.remove();
      uiLayer.remove();
      debugBox?.remove();
    },
  };
}
