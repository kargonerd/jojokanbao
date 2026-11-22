// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSelfSelection, type SelfSelectionController } from "../src/rag/selfSelection";

function makeTouch(type: string, x: number, y: number): TouchEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
  const touch = { clientX: x, clientY: y, identifier: 1 } as Touch;
  Object.defineProperty(event, "touches", { value: [touch] });
  return event;
}

const domRect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top } as DOMRect);

// jsdom's Range has no getClientRects at all; the engine paints from it.
function patchRangeRects(rects: DOMRect[]): void {
  Object.defineProperty(Range.prototype, "getClientRects", {
    value: () => rects, configurable: true, writable: true,
  });
}
function unpatchRangeRects(): void {
  delete (Range.prototype as unknown as { getClientRects?: unknown }).getClientRects;
  delete (Range.prototype as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect;
}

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
    text = document.createTextNode("0123456789abcdefghijklmnopqrstuvwxyz");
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
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      value: () => domRect(0, 0, 0, 0), configurable: true, writable: true,
    });
  });

  afterEach(() => {
    controller?.destroy();
    controller = undefined;
    unpatchRangeRects();
    vi.useRealTimers();
  });

  it("long-press, drag and release select the span between the two carets", () => {
    const events = { onDrag: vi.fn(), onFinish: vi.fn(), onClear: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x < 10 ? 0 : point.x }));

    content.dispatchEvent(makeTouch("touchstart", 5, 100));
    vi.advanceTimersByTime(400);
    // A fresh gesture dismisses whatever selection was up before.
    expect(events.onClear).toHaveBeenCalledTimes(1);
    expect(events.onDrag).toHaveBeenLastCalledWith(null);

    content.dispatchEvent(makeTouch("touchmove", 15, 100));
    expect(events.onDrag).toHaveBeenLastCalledWith(expect.any(Range));

    content.dispatchEvent(makeTouch("touchend", 15, 100));
    expect(events.onFinish).toHaveBeenCalledTimes(1);
    const range = events.onFinish.mock.calls[0]![0] as Range;
    expect(range.toString()).toBe("0123456789abcde");
    expect(controller.hasSelection()).toBe(true);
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

  it("a selection that stays collapsed is dismissed on release", () => {
    const events = { onFinish: vi.fn(), onClear: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation(() => ({ node: text, offset: 5 }));

    content.dispatchEvent(makeTouch("touchstart", 5, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 5, 100));
    expect(events.onFinish).not.toHaveBeenCalled();
    expect(controller.hasSelection()).toBe(false);
  });

  it("dragging the start handle moves the selection start", () => {
    const events = { onDrag: vi.fn(), onFinish: vi.fn(), onClear: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: Math.min(Math.max(point.x, 0), text.length) }));
    patchRangeRects([domRect(10, 20, 50, 24), domRect(10, 44, 60, 24)]);

    content.dispatchEvent(makeTouch("touchstart", 5, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchmove", 15, 100));
    content.dispatchEvent(makeTouch("touchend", 15, 100));
    expect(controller.hasSelection()).toBe(true);

    // The start handle sits at (10, 20) content-relative; grab and drag left.
    content.dispatchEvent(makeTouch("touchstart", 12, 22));
    expect(events.onClear).toHaveBeenCalledTimes(2);
    content.dispatchEvent(makeTouch("touchmove", 2, 22));
    content.dispatchEvent(makeTouch("touchend", 2, 22));
    const range = events.onFinish.mock.calls.at(-1)![0] as Range;
    expect(range.toString()).toBe("23456789abcde");
  });

  it("clear() dismisses the selection and notify the host", () => {
    const events = { onClear: vi.fn(), onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeTouch("touchstart", 5, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchmove", 15, 100));
    content.dispatchEvent(makeTouch("touchend", 15, 100));
    expect(controller.hasSelection()).toBe(true);

    controller.clear();
    expect(events.onClear).toHaveBeenCalledTimes(2);
    expect(controller.hasSelection()).toBe(false);
    expect(controller.getRange()).toBeNull();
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
