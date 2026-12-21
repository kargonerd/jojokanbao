import { buildNormalizedRange, caretAtPoint } from "./caretHitTest";
import { BLOCK_BOUNDARY_SELECTOR, IGNORED_SELECTION_SELECTOR, isSelectableTextNode } from "./domFilter";
import type { CaretPoint, TextSlice, ZhWordCutter } from "./types";

let zhWordCutter: ZhWordCutter | null = null;
let zhDictionaryLoading: Promise<void> | null = null;

/** Testing hook: inject a deterministic cutter (or null to disable). */
export function configureZhWordCutting(cutter: ZhWordCutter | null): void {
  zhWordCutter = cutter;
}

/**
 * Prefetch the jieba segmenter (jieba-wasm — DAG + max-probability + HMM).
 * Called when a reader mounts; the wasm chunk is cached after first load.
 */
export function prefetchZhWordDictionary(): Promise<void> {
  zhDictionaryLoading ??= import("jieba-wasm")
    .then(async (module) => {
      await module.default();
      zhWordCutter = (text: string, offset: number) => {
        // Clamp offset inside the text when tapping the right edge of the last char.
        const probeOffset = text.length > 0 && offset >= text.length ? text.length - 1 : offset;
        const windowStart = expandToSentenceBoundary(text, probeOffset, -1);
        const windowEnd = expandToSentenceBoundary(text, probeOffset, 1);
        const slice = text.slice(windowStart, windowEnd);
        const localOffset = probeOffset - windowStart;
        let cursor = 0;
        for (const word of module.cut(slice, true)) {
          const start = cursor;
          const end = start + word.length;
          cursor = end;
          if (localOffset >= start && localOffset < end) {
            if (!/\S/.test(word)) return null;
            return { start: windowStart + start, end: windowStart + end };
          }
        }
        return null;
      };
    })
    .catch(() => {
      zhDictionaryLoading = null;
      zhWordCutter = null;
    });
  return zhDictionaryLoading;
}

function expandToSentenceBoundary(text: string, origin: number, direction: -1 | 1): number {
  const maxRadius = 128;
  const separator = /[，。！？；：、,.!?;:\n\r]/;
  if (direction === -1) {
    const limit = Math.max(0, origin - maxRadius);
    for (let i = origin - 1; i >= limit; i--) {
      if (separator.test(text[i]!)) return i + 1;
    }
    return limit;
  }
  const limit = Math.min(text.length, origin + maxRadius);
  for (let i = origin; i < limit; i++) {
    if (separator.test(text[i]!)) return i + 1;
  }
  return limit;
}

interface InlineTextRun {
  slices: TextSlice[];
  text: string;
  caretOffset: number;
}

/**
 * Collect contiguous inline Text nodes inside the enclosing block so words
 * split across `<mark>`, `<a>`, `<em>`, `<strong>` stay whole during segmentation.
 */
function collectInlineBlockRun(doc: Document, content: HTMLElement, caret: CaretPoint): InlineTextRun {
  const block = caret.node.parentElement?.closest<HTMLElement>(BLOCK_BOUNDARY_SELECTOR);
  const root = block && content.contains(block) ? block : content;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const slices: TextSlice[] = [];
  let text = "";
  let caretOffset = caret.offset;
  let seenCaret = false;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!isSelectableTextNode(content, node)) continue;
    // If caret sits in a different sub-block inside a generic container, reset unless seen.
    const nodeBlock = node.parentElement?.closest<HTMLElement>(BLOCK_BOUNDARY_SELECTOR);
    if (block && nodeBlock !== block) continue;
    const start = text.length;
    text += node.data;
    slices.push({ node, start, end: text.length });
    if (node === caret.node) {
      caretOffset = start + Math.max(0, Math.min(caret.offset, node.data.length));
      seenCaret = true;
    }
  }

  if (!seenCaret) {
    return {
      slices: [{ node: caret.node, start: 0, end: caret.node.data.length }],
      text: caret.node.data,
      caretOffset: Math.max(0, Math.min(caret.offset, caret.node.data.length)),
    };
  }
  return { slices, text, caretOffset };
}

function resolveRunOffset(slices: TextSlice[], flatOffset: number, bias: "start" | "end"): CaretPoint | null {
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i]!;
    if (bias === "start" ? flatOffset < slice.end : flatOffset <= slice.end) {
      return { node: slice.node, offset: Math.max(0, flatOffset - slice.start) };
    }
  }
  const last = slices[slices.length - 1];
  return last ? { node: last.node, offset: last.node.data.length } : null;
}

function segmentWithIntl(doc: Document, text: string, offset: number): { start: number; end: number } | null {
  const SegmenterCtor = (Intl as typeof Intl & {
    Segmenter?: new (
      locale: string,
      options: { granularity: "word" | "grapheme" },
    ) => { segment: (input: string) => Iterable<{ index: number; segment: string; isWordLike?: boolean }> };
  }).Segmenter;
  if (typeof SegmenterCtor !== "function") return null;

  const probe = text.length > 0 && offset >= text.length ? text.length - 1 : offset;
  const lang = doc.documentElement?.lang || "zh";
  try {
    const segmenter = new SegmenterCtor(lang, { granularity: "word" });
    for (const seg of segmenter.segment(text)) {
      const from = seg.index;
      const to = from + seg.segment.length;
      if (probe >= from && probe < to) {
        // Avoid expanding a single tap on whitespace into a run of spaces.
        if (!/\S/.test(seg.segment)) return null;
        return { start: from, end: to };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function segmentWithSelectionModify(
  doc: Document,
  content: HTMLElement,
  caret: CaretPoint,
): { start: CaretPoint; end: CaretPoint } | null {
  const selection = window.getSelection();
  if (!selection || typeof selection.modify !== "function") return null;

  const block = caret.node.parentElement?.closest<HTMLElement>(BLOCK_BOUNDARY_SELECTOR) ?? content;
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
    if (
      startNode instanceof Text &&
      endNode instanceof Text &&
      block.contains(startNode) &&
      block.contains(endNode) &&
      !startNode.parentElement?.closest(IGNORED_SELECTION_SELECTOR) &&
      !endNode.parentElement?.closest(IGNORED_SELECTION_SELECTOR)
    ) {
      const start: CaretPoint = { node: startNode, offset: startOffset };
      const end: CaretPoint = { node: endNode, offset: endOffset };
      if (startNode !== endNode || startOffset !== endOffset) {
        return { start, end };
      }
    }
  } catch {
    return null;
  } finally {
    content.style.userSelect = previous;
    content.style.webkitUserSelect = previousWebkit;
    selection.removeAllRanges();
  }
  return null;
}

/** Expand a collapsed caret to the word under it, without crossing block boundaries. */
export function expandToWord(
  doc: Document,
  content: HTMLElement,
  caret: CaretPoint,
): { start: CaretPoint; end: CaretPoint } {
  const run = collectInlineBlockRun(doc, content, caret);
  const { slices, text, caretOffset } = run;
  const probeOffset = text.length > 0 && caretOffset >= text.length ? text.length - 1 : caretOffset;
  const nearby = text.slice(Math.max(0, probeOffset - 16), Math.min(text.length, probeOffset + 16));
  const isCjk = /[\u3400-\u9fff\uf900-\ufaff]/.test(nearby);

  if (!zhWordCutter && isCjk) void prefetchZhWordDictionary();
  if (zhWordCutter && isCjk) {
    const cut = zhWordCutter(text, probeOffset);
    if (cut && cut.end > cut.start) {
      const start = resolveRunOffset(slices, cut.start, "start");
      const end = resolveRunOffset(slices, cut.end, "end");
      if (start && end) return { start, end };
    }
  }

  const intlCut = segmentWithIntl(doc, text, caretOffset);
  if (intlCut && intlCut.end > intlCut.start) {
    const start = resolveRunOffset(slices, intlCut.start, "start");
    const end = resolveRunOffset(slices, intlCut.end, "end");
    if (start && end) return { start, end };
  }

  const modified = segmentWithSelectionModify(doc, content, caret);
  if (modified) return modified;

  const nodeOffset = Math.max(0, Math.min(caret.offset, caret.node.data.length));
  const fallbackEnd = Math.min(nodeOffset + 1, caret.node.data.length);
  if (fallbackEnd > nodeOffset) {
    return {
      start: { node: caret.node, offset: nodeOffset },
      end: { node: caret.node, offset: fallbackEnd },
    };
  }
  const safeStart = Math.max(0, caret.node.data.length - 1);
  return {
    start: { node: caret.node, offset: safeStart },
    end: { node: caret.node, offset: caret.node.data.length },
  };
}

/** Word range at a viewport point — used for desktop double-click selection. */
export function wordRangeAtPoint(content: HTMLElement, x: number, y: number): Range | null {
  const doc = content.ownerDocument;
  const caret = caretAtPoint(doc, content, { x, y }, { strict: true });
  if (!caret) return null;
  const word = expandToWord(doc, content, caret);
  return buildNormalizedRange(doc, word.start, word.end)?.range ?? null;
}

/** Paragraph / block carets under a viewport point — used for triple-click selection. */
export function blockCaretsAtPoint(
  doc: Document,
  content: HTMLElement,
  x: number,
  y: number,
): { start: CaretPoint; end: CaretPoint } | null {
  const caret = caretAtPoint(doc, content, { x, y }, { strict: true });
  if (!caret) return null;
  if (caret.node.parentElement?.closest(".textLayer")) {
    return {
      start: { node: caret.node, offset: 0 },
      end: { node: caret.node, offset: caret.node.data.length },
    };
  }
  const run = collectInlineBlockRun(doc, content, caret);
  const first = run.slices[0];
  const last = run.slices[run.slices.length - 1];
  if (!first || !last) return null;
  return {
    start: { node: first.node, offset: 0 },
    end: { node: last.node, offset: last.node.data.length },
  };
}
