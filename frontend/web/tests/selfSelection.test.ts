// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureZhWordCutting, createSelfSelection, type SelfSelectionController } from "../src/rag/selfSelection";

function makeMouse(type: string, x: number, y: number, extra: { detail?: number; button?: number } = {}): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y,
    button: extra.button ?? 0, detail: extra.detail ?? 1,
  });
}

function makeTouch(type: string, x: number, y: number): TouchEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
  const touch = { clientX: x, clientY: y, identifier: 1 } as Touch;
  Object.defineProperty(event, "touches", { value: [touch] });
  return event;
}

const domRect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top } as DOMRect);

// jsdom's Range has no getClientRects/getBoundingClientRect; the engine paints from them.
function patchRangeRects(rects: DOMRect[]): void {
  Object.defineProperty(Range.prototype, "getClientRects", {
    value: () => rects, configurable: true, writable: true,
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    value: () => domRect(0, 0, 0, 0), configurable: true, writable: true,
  });
}
function unpatchRangeRects(): void {
  delete (Range.prototype as unknown as { getClientRects?: unknown }).getClientRects;
  delete (Range.prototype as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect;
}

// "hello world from the reader test" — word boundaries: hello 0-5, world 6-11,
// from 12-16, the 17-20, reader 21-27, test 28-32.
const TEXT = "hello world from the reader test";

describe("selfSelection", () => {
  let content: HTMLElement;
  let scroller: HTMLElement;
  let text: Text;
  let caretAt: ReturnType<typeof vi.fn>;
  let controller: SelfSelectionController | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    scroller = document.createElement("div");
    content = document.createElement("article");
    const paragraph = document.createElement("p");
    text = document.createTextNode(TEXT);
    paragraph.appendChild(text);
    content.appendChild(paragraph);
    scroller.appendChild(content);
    document.body.append(scroller);
    caretAt = vi.fn();
    (document as Document & { caretRangeFromPoint?: unknown }).caretRangeFromPoint = (x: number, y: number) => {
      const point = caretAt({ x, y }) as { node: Text; offset: number } | null;
      if (!point) return null;
      const range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      return range;
    };
    patchRangeRects([]);
    // jsdom Selection lacks modify(); emulate the engine's word movement
    // (Blink moves focus to the previous/next word boundary, keeping anchor).
    const selection = window.getSelection()!;
    (selection as Selection & { modify?: unknown }).modify = (
      _axis: string, direction: string, granularity: string,
    ) => {
      if (granularity !== "word" || !selection.anchorNode) return;
      const data = (selection.anchorNode as Text).data;
      const base = selection.anchorOffset;
      const isWordChar = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9]/.test(ch);
      let target = base;
      if (direction === "backward") {
        if (base > 0 && isWordChar(data[base - 1])) { let i = base; while (i > 0 && isWordChar(data[i - 1])) i--; target = i; }
        else { let i = base; while (i > 0 && !isWordChar(data[i - 1])) i--; while (i > 0 && isWordChar(data[i - 1])) i--; target = i; }
      } else {
        if (isWordChar(data[base])) { let i = base; while (i < data.length && isWordChar(data[i])) i++; target = i; }
        else { let i = base; while (i < data.length && !isWordChar(data[i])) i++; while (i < data.length && isWordChar(data[i])) i++; target = i; }
      }
      const range = document.createRange();
      if (direction === "backward") { range.setStart(selection.anchorNode, base); range.setEnd(selection.anchorNode, target); }
      else { range.setStart(selection.anchorNode, base); range.setEnd(selection.anchorNode, target); }
      selection.removeAllRanges();
      selection.addRange(range);
    };
  });

  afterEach(() => {
    controller?.destroy();
    controller = undefined;
    configureZhWordCutting(null);
    unpatchRangeRects();
    vi.useRealTimers();
  });

  it("long-press selects the word under the finger", () => {
    const events = { onDrag: vi.fn(), onFinish: vi.fn(), onClear: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    expect(events.onClear).toHaveBeenCalledTimes(1);
    content.dispatchEvent(makeTouch("touchend", 8, 100));

    expect(events.onFinish).toHaveBeenCalledTimes(1);
    const range = events.onFinish.mock.calls[0]![0] as Range;
    expect(range.toString()).toBe("world");
    expect(controller.hasSelection()).toBe(true);
  });

  it("dragging after a long-press extends the selection from the word edges", () => {
    const events = { onDrag: vi.fn(), onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchmove", 14, 100));
    content.dispatchEvent(makeTouch("touchend", 14, 100));
    const range = events.onFinish.mock.calls[0]![0] as Range;
    expect(range.toString()).toBe("world fr");
  });

  it("dragging left of the word moves the start edge instead", () => {
    const events = { onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: Math.max(point.x, 0) }));

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchmove", 2, 100));
    content.dispatchEvent(makeTouch("touchend", 2, 100));
    const range = events.onFinish.mock.calls[0]![0] as Range;
    expect(range.toString()).toBe("llo world");
  });

  it("a quick tap does not select", () => {
    const events = { onFinish: vi.fn(), onDrag: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeTouch("touchstart", 5, 100));
    content.dispatchEvent(makeTouch("touchend", 5, 100));
    vi.advanceTimersByTime(400);
    expect(events.onFinish).not.toHaveBeenCalled();
    expect(events.onDrag).not.toHaveBeenCalled();
    expect(controller.hasSelection()).toBe(false);
  });

  it("scrolling before the long-press fires cancels the gesture", () => {
    const events = { onFinish: vi.fn(), onDrag: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeTouch("touchstart", 5, 100));
    content.dispatchEvent(makeTouch("touchmove", 40, 180));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 40, 180));
    expect(events.onFinish).not.toHaveBeenCalled();
    expect(events.onDrag).not.toHaveBeenCalled();
  });

  it("dragging the start handle moves the selection start", () => {
    const events = { onDrag: vi.fn(), onFinish: vi.fn(), onClear: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: Math.min(Math.max(point.x, 0), text.length) }));
    patchRangeRects([domRect(10, 20, 50, 24), domRect(10, 44, 60, 24)]);

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchmove", 15, 100));
    content.dispatchEvent(makeTouch("touchend", 15, 100));
    expect(controller.hasSelection()).toBe(true);

    // The start handle hangs under the first band's bottom edge (10, 44).
    content.dispatchEvent(makeTouch("touchstart", 12, 46));
    expect(events.onClear).toHaveBeenCalledTimes(2);
    content.dispatchEvent(makeTouch("touchmove", 2, 22));
    content.dispatchEvent(makeTouch("touchend", 2, 22));
    const range = events.onFinish.mock.calls.at(-1)![0] as Range;
    expect(range.toString()).toBe("llo world fro");
  });

  it("double-click selects the word under the pointer", () => {
    const events = { onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeMouse("mousedown", 8, 100, { detail: 2 }));
    content.dispatchEvent(makeMouse("mouseup", 8, 100, { detail: 2 }));

    expect(events.onFinish).toHaveBeenCalledTimes(1);
    expect((events.onFinish.mock.calls[0]![0] as Range).toString()).toBe("world");
    expect(controller.hasSelection()).toBe(true);
  });

  it("mouse drag selects from the press point, not the whole word", () => {
    const events = { onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeMouse("mousedown", 0, 100));
    document.dispatchEvent(makeMouse("mousemove", 15, 100));
    document.dispatchEvent(makeMouse("mouseup", 15, 100));

    expect((events.onFinish.mock.calls.at(-1)![0] as Range).toString()).toBe("hello world fro");
  });

  it("a mouse click inside the selection dismisses it", () => {
    const events = { onFinish: vi.fn(), onClear: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeMouse("mousedown", 6, 100, { detail: 2 }));
    content.dispatchEvent(makeMouse("mouseup", 6, 100, { detail: 2 }));
    expect(controller.hasSelection()).toBe(true);

    content.dispatchEvent(makeMouse("mousedown", 6, 100));
    document.dispatchEvent(makeMouse("mouseup", 6, 100));

    expect(controller.hasSelection()).toBe(false);
  });

  it("clear() dismisses the selection and notify the host", () => {
    const events = { onClear: vi.fn(), onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 8, 100));
    expect(controller.hasSelection()).toBe(true);

    controller.clear();
    expect(events.onClear).toHaveBeenCalledTimes(2);
    expect(controller.hasSelection()).toBe(false);
    expect(controller.getRange()).toBeNull();
  });

  it("CJK long-press uses the injected dictionary cutter", () => {
    const events = { onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));
    // Swap the text for Chinese and inject a jieba-style cutter.
    text.data = "马克思是思想家，他和恩格斯";
    const words = ["马克思", "是", "思想家", "，", "他", "和", "恩格斯"];
    configureZhWordCutting((cutText, offset) => {
      let index = 0;
      for (const word of words) {
        if (offset >= index && offset < index + word.length) return { start: index, end: index + word.length };
        index += word.length;
      }
      return null;
    });

    content.dispatchEvent(makeTouch("touchstart", 1, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 1, 100));
    const range = events.onFinish.mock.calls[0]![0] as Range;
    expect(range.toString()).toBe("马克思");
  });

  it("destroy() removes the layer and restores user-select", () => {
    controller = createSelfSelection(content, scroller, {});
    expect(content.querySelector("[data-self-selection-layer]")).toBeTruthy();
    expect(content.style.userSelect).toBe("none");
    controller.destroy();
    controller = undefined;
    expect(content.querySelector("[data-self-selection-layer]")).toBeNull();
    expect(content.style.userSelect).toBe("");
  });
});
