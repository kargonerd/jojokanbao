import { collectTextSlices } from "./domFilter";
import type { SelectionBand, SelectionGeometry, TextSlice } from "./types";

interface BandBuilder {
  left: number;
  top: number;
  right: number;
  bottom: number;
  dominantHeight: number;
}

interface FragmentBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  height: number;
}

function isCompatibleLineBand(band: BandBuilder, rect: FragmentBox, inPdfTextLayer = false): boolean {
  const overlapTop = Math.max(band.top, rect.top);
  const overlapBottom = Math.min(band.bottom, rect.bottom);
  const overlap = overlapBottom - overlapTop;
  const minHeight = Math.min(band.bottom - band.top, rect.height);
  if (minHeight <= 0 || overlap < minHeight * 0.45) return false;

  // Keep distinct CSS / newspaper PDF columns separated across column gutters.
  const horizontalGap = Math.max(0, rect.left - band.right, band.left - rect.right);
  const maxInlineGap = inPdfTextLayer
    ? Math.max(band.dominantHeight, rect.height) * 0.85
    : Math.max(24, Math.max(band.dominantHeight, rect.height) * 1.6);
  return horizontalGap <= maxInlineGap;
}

/**
 * If a non-preformatted Text slice ends with trailing whitespace (`"foo "`),
 * trim any trailing space extent from its last rect on the same line so
 * WebKit/ArkWeb never paints blank space after the last visible character.
 */
function trimTrailingSliceSpace(doc: Document, slice: TextSlice, rawRects: DOMRect[]): SelectionBand[] {
  const rects = rawRects.filter((rect) => rect.width > 0.5 && rect.height > 0.5);
  if (rects.length === 0) return [];

  const text = slice.node.data.slice(slice.start, slice.end);
  const trimmed = text.replace(/\s+$/u, "");
  const hasTrailingSpace = trimmed.length > 0 && trimmed.length < text.length;

  const bands: SelectionBand[] = rects.map((rect) => ({
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  }));

  if (hasTrailingSpace) {
    const lastNonWsOffset = slice.start + trimmed.length - 1;
    const measure = doc.createRange();
    measure.setStart(slice.node, lastNonWsOffset);
    measure.setEnd(slice.node, lastNonWsOffset + 1);
    const charRect = measure.getBoundingClientRect();
    const lastBand = bands[bands.length - 1]!;
    if (charRect.width > 0 && charRect.height > 0) {
      if (charRect.bottom <= lastBand.top + 1) {
        // Trailing space wrapped onto its own extra line: discard the blank band.
        bands.pop();
      } else if (
        Math.min(lastBand.top + lastBand.height, charRect.bottom) - Math.max(lastBand.top, charRect.top) > 0 &&
        charRect.right >= lastBand.left &&
        charRect.right < lastBand.left + lastBand.width
      ) {
        lastBand.width = charRect.right - lastBand.left;
      }
    }
  }

  return bands;
}

/**
 * Compute edge-accurate highlight bands and handle anchors from `range`.
 *
 * Only `Text` node slices are measured (never element containers like `<p>`),
 * preventing `text-indent: 2em`, inter-line gaps, trailing paragraph space,
 * images, and block margins from ever being painted. Reading order is preserved
 * across CSS multi-column pages, while `<sup>` / `<sub>` fragments merge into
 * their parent line via vertical overlap.
 */
export function measureSelectionGeometry(doc: Document, content: HTMLElement, range: Range): SelectionGeometry {
  const slices = collectTextSlices(doc, content, range);
  const rawBands: BandBuilder[] = [];
  const sliceRange = doc.createRange();

  for (const slice of slices) {
    sliceRange.setStart(slice.node, slice.start);
    sliceRange.setEnd(slice.node, slice.end);
    const inPdfTextLayer = Boolean(slice.node.parentElement?.closest(".textLayer"));
    const fragmentBands = trimTrailingSliceSpace(doc, slice, Array.from(sliceRange.getClientRects()));

    for (const rect of fragmentBands) {
      const right = rect.left + rect.width;
      const bottom = rect.top + rect.height;
      // Search backward across trailing bands in the same line/column
      // (a superscript, citation link, or short inline span may emit adjacent fragments).
      let target: BandBuilder | undefined;
      for (let i = rawBands.length - 1; i >= Math.max(0, rawBands.length - 12); i--) {
        const candidate = rawBands[i]!;
        if (isCompatibleLineBand(candidate, { left: rect.left, top: rect.top, right, bottom, height: rect.height }, inPdfTextLayer)) {
          target = candidate;
          break;
        }
      }
      if (!target) {
        rawBands.push({
          left: rect.left,
          top: rect.top,
          right,
          bottom,
          dominantHeight: rect.height,
        });
        continue;
      }
      target.left = Math.min(target.left, rect.left);
      target.right = Math.max(target.right, right);
      target.top = Math.min(target.top, rect.top);
      target.bottom = Math.max(target.bottom, bottom);
      if (rect.height > target.dominantHeight) target.dominantHeight = rect.height;
    }
  }

  const bands: SelectionBand[] = rawBands.map((band) => ({
    left: band.left,
    top: band.top,
    width: Math.max(2, band.right - band.left),
    height: band.bottom - band.top,
  }));

  if (bands.length === 0) {
    const fallback = range.getBoundingClientRect();
    const valid = fallback.width > 0 || fallback.height > 0;
    return {
      bands: [],
      startAnchor: null,
      endAnchor: null,
      boundingRect: valid
        ? { left: fallback.left, top: fallback.top, width: fallback.width, height: fallback.height }
        : null,
    };
  }

  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const band of bands) {
    minLeft = Math.min(minLeft, band.left);
    minTop = Math.min(minTop, band.top);
    maxRight = Math.max(maxRight, band.left + band.width);
    maxBottom = Math.max(maxBottom, band.top + band.height);
  }

  return {
    bands,
    startAnchor: bands[0]!,
    endAnchor: bands[bands.length - 1]!,
    boundingRect: {
      left: minLeft,
      top: minTop,
      width: Math.max(0, maxRight - minLeft),
      height: Math.max(0, maxBottom - minTop),
    },
  };
}
