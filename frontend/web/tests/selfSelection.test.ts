// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureZhWordCutting, createSelfSelection, type SelfSelectionController } from "../src/rag/selfSelection";
import { measureSelectionGeometry } from "../src/rag/selection/geometry";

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
    Reflect.deleteProperty(document, "caretPositionFromPoint");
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

  it("aligns SVG handle tips directly at the start/end band edges and compensates scrollLeft", () => {
    controller = createSelfSelection(content, scroller, { onFinish: vi.fn() });
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));
    Object.defineProperty(content, "getBoundingClientRect", {
      value: () => domRect(100, 40, 800, 300),
      configurable: true,
    });
    Object.defineProperty(content, "scrollLeft", { value: 880, configurable: true, writable: true });
    patchRangeRects([domRect(160, 80, 120, 20)]);

    content.dispatchEvent(makeMouse("mousedown", 8, 100, { detail: 2 }));
    content.dispatchEvent(makeMouse("mouseup", 8, 100, { detail: 2 }));

    const hlLayer = content.querySelector("[data-self-selection-v]") as HTMLElement;
    const band = hlLayer.firstElementChild as HTMLElement;
    expect(band.style.left).toBe("940px"); // 160 - 100 + 880
    expect(band.style.top).toBe("40px"); // 80 - 40

    const startHandle = content.querySelector("[data-self-selection-handle='start']") as HTMLElement;
    const endHandle = content.querySelector("[data-self-selection-handle='end']") as HTMLElement;
    expect(startHandle.style.left).toBe("940px");
    expect(startHandle.style.top).toBe("60px");
    expect((startHandle.firstElementChild as SVGElement).style.left).toBe("-18px");

    expect(endHandle.style.left).toBe("1060px"); // 940 + 120
    expect(endHandle.style.top).toBe("60px");
    expect((endHandle.firstElementChild as SVGElement).style.left).toBe("0px");

    // Grabbing the scrolled start handle near its droplet body (tipX=160, tipY=100, centerX=151, centerY=108) works.
    content.dispatchEvent(makeTouch("touchstart", 150, 108));
    content.dispatchEvent(makeTouch("touchmove", 2, 100));
    content.dispatchEvent(makeTouch("touchend", 2, 100));
    expect(controller.getRange()?.toString()).toBe("llo world");
  });

  it("measures only Text slices across paragraphs without painting container block boxes", () => {
    const p1 = content.querySelector("p")!;
    const p2 = document.createElement("p");
    const p2Text = document.createTextNode("middle paragraph line");
    p2.appendChild(p2Text);
    const p3 = document.createElement("p");
    const p3Text = document.createTextNode("final paragraph");
    p3.appendChild(p3Text);
    const spacer = document.createTextNode("\n   \n");
    content.append(spacer, p2, p3);

    // Simulate Chromium: a cross-element Range emits a tall <p> box rect, whereas
    // each Text-node slice emits only its line box rect.
    Object.defineProperty(Range.prototype, "getClientRects", {
      value(this: Range) {
        if (this.startContainer !== this.endContainer) {
          return [domRect(100, 50, 700, 180)];
        }
        if (this.startContainer === text) return [domRect(200, 20, 120, 20)];
        if (this.startContainer === p2Text) return [domRect(140, 60, 200, 20)];
        if (this.startContainer === p3Text) return [domRect(140, 100, 150, 20)];
        return [];
      },
      configurable: true,
      writable: true,
    });

    controller = createSelfSelection(content, scroller, {});
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(p3Text, 5);
    expect(controller.setRange(range)).toBe(true);

    const bands = Array.from((content.querySelector("[data-self-selection-v]") as HTMLElement).children) as HTMLElement[];
    expect(bands).toHaveLength(3);
    expect(bands.every((b) => Number.parseFloat(b.style.height) === 20)).toBe(true);
    expect(bands[1]!.style.left).toBe("140px"); // no block indent / container rect
  });

  it("merges superscript rects into their parent line and keeps 2-column bands separated", () => {
    const p = content.querySelector("p")!;
    p.innerHTML = "";
    const pre = document.createTextNode("prefix");
    const sup = document.createElement("sup");
    const supText = document.createTextNode("1");
    sup.appendChild(supText);
    const post = document.createTextNode("suffix in col2");
    p.append(pre, sup, post);

    Object.defineProperty(Range.prototype, "getClientRects", {
      value(this: Range) {
        if (this.startContainer === pre) return [domRect(100, 80, 60, 20)];
        if (this.startContainer === supText) return [domRect(160, 75, 8, 16)];
        if (this.startContainer === post) return [domRect(168, 80, 40, 20), domRect(520, 80, 120, 20)];
        return [];
      },
      configurable: true,
      writable: true,
    });

    controller = createSelfSelection(content, scroller, {});
    const range = document.createRange();
    range.setStart(pre, 0);
    range.setEnd(post, post.data.length);
    controller.setRange(range);

    const bands = Array.from((content.querySelector("[data-self-selection-v]") as HTMLElement).children) as HTMLElement[];
    // col1 (pre + sup + inline post) merges to 1 band; col2 across 80px+ gutter stays separate!
    expect(bands).toHaveLength(2);
    expect(bands[0]!.style.left).toBe("100px");
    expect(bands[0]!.style.width).toBe("108px"); // 60 + 8 + 40
    expect(bands[1]!.style.left).toBe("520px");
    expect(bands[1]!.style.width).toBe("120px");

    const startHandle = content.querySelector("[data-self-selection-handle='start']") as HTMLElement;
    expect(startHandle.style.left).toBe("100px"); // stays at prefix, does not jump onto sup
  });

  it("preserves reading order across 2 columns when col1 bottom wraps to col2 top", () => {
    Object.defineProperty(Range.prototype, "getClientRects", {
      value: () => [domRect(100, 400, 200, 20), domRect(520, 60, 180, 20)],
      configurable: true,
      writable: true,
    });
    controller = createSelfSelection(content, scroller, {});
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 20);
    controller.setRange(range);

    const startHandle = content.querySelector("[data-self-selection-handle='start']") as HTMLElement;
    const endHandle = content.querySelector("[data-self-selection-handle='end']") as HTMLElement;
    expect(startHandle.style.left).toBe("100px");
    expect(startHandle.style.top).toBe("420px");
    expect(endHandle.style.left).toBe("700px");
    expect(endHandle.style.top).toBe("80px");
  });

  it("normalizes inverted anchor/focus after cross-dragging handles", () => {
    const events = { onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: Math.min(Math.max(point.x, 0), text.length) }));
    patchRangeRects([domRect(10, 20, 50, 24)]);

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 8, 100));
    expect(controller.getRange()?.toString()).toBe("world"); // 6..11

    // Drag start handle (at x=10, y=44) past the end to offset 20.
    content.dispatchEvent(makeTouch("touchstart", 8, 50));
    content.dispatchEvent(makeTouch("touchmove", 20, 30));
    content.dispatchEvent(makeTouch("touchend", 20, 30));
    expect(controller.getRange()?.toString()).toBe(" from the"); // 11..20

    // Now drag the new visual start handle (at x=10, y=44) left to offset 6.
    // Without canonicalizing anchor/focus on release, this would drop 11..20!
    content.dispatchEvent(makeTouch("touchstart", 8, 50));
    content.dispatchEvent(makeTouch("touchmove", 6, 30));
    content.dispatchEvent(makeTouch("touchend", 6, 30));
    expect(controller.getRange()?.toString()).toBe("world from the"); // 6..20
  });

  it("resets trailing extent when reversing direction during a long-press drag", () => {
    const events = { onFinish: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: Math.min(Math.max(point.x, 0), text.length) }));

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    vi.advanceTimersByTime(400);
    // Drag right past "world" to 16, then reverse back left of "world" to 2.
    content.dispatchEvent(makeTouch("touchmove", 16, 100));
    content.dispatchEvent(makeTouch("touchmove", 2, 100));
    content.dispatchEvent(makeTouch("touchend", 2, 100));

    expect(controller.getRange()?.toString()).toBe("llo world");
  });

  it("supports Firefox caretPositionFromPoint, dismisses on blank mouse click, and ignores UI buttons", () => {
    Reflect.deleteProperty(document, "caretRangeFromPoint");
    const setCaretPositionMock = (fn: (x: number, y: number) => { offsetNode: Node; offset: number } | null) => {
      Object.defineProperty(document, "caretPositionFromPoint", {
        value: fn,
        configurable: true,
        writable: true,
      });
    };
    setCaretPositionMock((x) => ({ offsetNode: text, offset: x }));
    const btn = document.createElement("button");
    btn.textContent = "跳转到原注";
    content.appendChild(btn);

    controller = createSelfSelection(content, scroller, { onFinish: vi.fn() });

    // Double-click word via caretPositionFromPoint.
    content.dispatchEvent(makeMouse("mousedown", 8, 100, { detail: 2 }));
    content.dispatchEvent(makeMouse("mouseup", 8, 100, { detail: 2 }));
    expect(controller.getRange()?.toString()).toBe("world");

    // Click on blank area where caretPositionFromPoint returns null still clears selection.
    setCaretPositionMock(() => null);
    content.dispatchEvent(makeMouse("mousedown", 500, 500));
    document.dispatchEvent(makeMouse("mouseup", 500, 500));
    expect(controller.hasSelection()).toBe(false);

    // Double-click on a button inside content must not select the button label.
    setCaretPositionMock(() => ({ offsetNode: btn.firstChild!, offset: 1 }));
    btn.dispatchEvent(makeMouse("mousedown", 10, 10, { detail: 2 }));
    btn.dispatchEvent(makeMouse("mouseup", 10, 10, { detail: 2 }));
    expect(controller.hasSelection()).toBe(false);
  });

  it("segments Chinese words cleanly even when split across inline tags like <mark>", () => {
    const p = content.querySelector("p")!;
    p.innerHTML = "";
    const first = document.createTextNode("马");
    const mark = document.createElement("mark");
    const second = document.createTextNode("克思是思想家");
    mark.appendChild(second);
    p.append(first, mark);

    const words = ["马克思", "是", "思想家"];
    configureZhWordCutting((cutText, offset) => {
      let index = 0;
      for (const word of words) {
        if (offset >= index && offset < index + word.length) return { start: index, end: index + word.length };
        index += word.length;
      }
      return null;
    });
    caretAt.mockImplementation(() => ({ node: second, offset: 0 }));

    controller = createSelfSelection(content, scroller, {});
    content.dispatchEvent(makeTouch("touchstart", 10, 100));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 10, 100));

    expect(controller.getRange()?.toString()).toBe("马克思");
  });

  it("triple-click selects the enclosing paragraph", () => {
    controller = createSelfSelection(content, scroller, {});
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    content.dispatchEvent(makeMouse("mousedown", 8, 100, { detail: 3 }));
    content.dispatchEvent(makeMouse("mouseup", 8, 100, { detail: 3 }));

    expect(controller.getRange()?.toString()).toBe(TEXT);
  });

  it("does not let handle hit box steal taps on the selected text above it", () => {
    controller = createSelfSelection(content, scroller, {});
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));
    patchRangeRects([domRect(10, 20, 40, 24)]);

    content.dispatchEvent(makeTouch("touchstart", 8, 30));
    vi.advanceTimersByTime(400);
    content.dispatchEvent(makeTouch("touchend", 8, 30));
    expect(controller.hasSelection()).toBe(true);

    // Quick tap right on the selected text (12px above tipY=44) must dismiss, not grab handle.
    content.dispatchEvent(makeTouch("touchstart", 12, 32));
    content.dispatchEvent(makeTouch("touchend", 12, 32));
    expect(controller.hasSelection()).toBe(false);
  });

  it("cancels a pending long-press only when scroller actually scrolls (>= 2px) or cancelPending() is called", () => {
    const events = { onFinish: vi.fn(), onDrag: vi.fn() };
    controller = createSelfSelection(content, scroller, events);
    caretAt.mockImplementation((point: { x: number }) => ({ node: text, offset: point.x }));

    // Subpixel / 0px scroll event emitted while finger stays still must not cancel long-press.
    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    scroller.scrollLeft = 0.5;
    scroller.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(450);
    content.dispatchEvent(makeTouch("touchend", 8, 100));
    expect(controller.hasSelection()).toBe(true);
    controller.clear();

    // Real scroll (>= 2px) cancels pending long-press even within 12px touch move slop.
    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    content.dispatchEvent(makeTouch("touchmove", 16, 100)); // 8px < 12px slop
    scroller.scrollTop = 24;
    scroller.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(450);
    content.dispatchEvent(makeTouch("touchend", 16, 100));
    expect(controller.isActive()).toBe(false);
    expect(events.onFinish).toHaveBeenCalledTimes(1);

    content.dispatchEvent(makeTouch("touchstart", 8, 100));
    controller.cancelPending();
    vi.advanceTimersByTime(450);
    content.dispatchEvent(makeTouch("touchend", 8, 100));
    expect(controller.isActive()).toBe(false);
    expect(events.onFinish).toHaveBeenCalledTimes(1);
  });

  it("merges six inline fragments on one line without merging across a CSS column gap", () => {
    const p = content.querySelector("p")!;
    p.innerHTML = "<span>a</span><em>b</em><sup>1</sup><a>c</a><mark>d</mark><strong>e</strong><span>col2</span>";
    const spans = Array.from(p.querySelectorAll("*")).map((el) => el.firstChild as Text);
    const rectsByNode = new Map<Text, DOMRect[]>([
      [spans[0]!, [domRect(10, 20, 12, 22)]],
      [spans[1]!, [domRect(22, 20, 12, 22)]],
      [spans[2]!, [domRect(34, 18, 8, 14)]],
      [spans[3]!, [domRect(42, 20, 12, 22)]],
      [spans[4]!, [domRect(54, 20, 12, 22)]],
      [spans[5]!, [domRect(66, 20, 12, 22)]],
      [spans[6]!, [domRect(420, 20, 40, 22)]],
    ]);
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value(this: Range) {
        return rectsByNode.get(this.startContainer as Text) ?? [];
      },
    });
    const range = document.createRange();
    range.setStart(spans[0]!, 0);
    range.setEnd(spans[6]!, spans[6]!.data.length);

    const geometry = measureSelectionGeometry(document, content, range);
    expect(geometry.bands).toHaveLength(2);
    expect(geometry.bands[0]).toEqual({ left: 10, top: 18, width: 68, height: 24 });
    expect(geometry.bands[1]).toEqual({ left: 420, top: 20, width: 40, height: 22 });
  });

  it("allows mouse drag selection to start slightly outside glyph bounds and from outer mouseSurface padding", () => {
    const outerSurface = document.createElement("div");
    outerSurface.append(scroller);
    document.body.append(outerSurface);

    // Give character rects real geometry so strict isNearGlyph rejects points > 10px away.
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        if (this.startContainer === text && this.endOffset - this.startOffset === 1) {
          return domRect(100 + this.startOffset * 10, 100, 10, 20);
        }
        return domRect(0, 0, 0, 0);
      },
    });

    controller = createSelfSelection(content, scroller, {}, { mouseSurface: outerSurface });
    caretAt.mockImplementation((point: { x: number }) => {
      if (point.x < 40) return null; // Far margin before text: no caret until dragged into text.
      const offset = Math.max(0, Math.min(TEXT.length, Math.floor((point.x - 100) / 10)));
      return { node: text, offset };
    });

    // 1. Start 30px left of the first glyph (inside text-indent / paper padding): must still select!
    outerSurface.dispatchEvent(makeMouse("mousedown", 70, 110));
    document.dispatchEvent(makeMouse("mousemove", 150, 110));
    document.dispatchEvent(makeMouse("mouseup", 150, 110));
    expect(controller.getRange()?.toString()).toBe("hello");
    controller.clear();

    // 2. Double-clicking 30px away in blank margin must still stay idle.
    outerSurface.dispatchEvent(makeMouse("mousedown", 70, 110, { detail: 2 }));
    outerSurface.dispatchEvent(makeMouse("mouseup", 70, 110, { detail: 2 }));
    expect(controller.hasSelection()).toBe(false);

    // 3. Drag starting from outer margin where mousedown caret is null picks up once reaching text.
    outerSurface.dispatchEvent(makeMouse("mousedown", 10, 110));
    document.dispatchEvent(makeMouse("mousemove", 100, 110));
    document.dispatchEvent(makeMouse("mousemove", 160, 110));
    document.dispatchEvent(makeMouse("mouseup", 160, 110));
    expect(controller.getRange()?.toString()).toBe("hello ");
  });

  it("copies self-selected text on copy event and Ctrl+C without hijacking inputs or native selections", async () => {
    const p2 = document.createElement("p");
    const p2Text = document.createTextNode("second paragraph");
    p2.appendChild(p2Text);
    content.appendChild(p2);

    controller = createSelfSelection(content, scroller, {});
    const range = document.createRange();
    range.setStart(text, 28); // "test"
    range.setEnd(p2Text, 6); // "second"
    controller.setRange(range);
    expect(controller.getText()).toBe("test\nsecond");

    // 1. Native copy event populates clipboardData synchronously and keeps selection alive.
    const setData = vi.fn();
    const copyEvent = new Event("copy", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(copyEvent, "clipboardData", { value: { setData } });
    document.dispatchEvent(copyEvent);
    expect(setData).toHaveBeenCalledWith("text/plain", "test\nsecond");
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(controller.hasSelection()).toBe(true);

    // 2. Ctrl+C fallback writes to navigator.clipboard if browser did not emit a copy event.
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }));
      vi.runAllTimers();
      expect(writeText).toHaveBeenCalledWith("test\nsecond");

      // 3. When an <input> is focused, neither copy event nor Ctrl+C hijacks it.
      writeText.mockClear();
      setData.mockClear();
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();
      const inputCopy = new Event("copy", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
      Object.defineProperty(inputCopy, "clipboardData", { value: { setData } });
      input.dispatchEvent(inputCopy);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true, cancelable: true }));
      vi.runAllTimers();
      expect(setData).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();
      input.remove();

      // 4. When an external native selection exists, keep it untouched.
      const external = document.createElement("div");
      const extText = document.createTextNode("external native");
      external.appendChild(extText);
      document.body.appendChild(external);
      const nativeRange = document.createRange();
      nativeRange.selectNodeContents(extText);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(nativeRange);
      const extCopy = new Event("copy", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
      Object.defineProperty(extCopy, "clipboardData", { value: { setData } });
      document.dispatchEvent(extCopy);
      expect(setData).not.toHaveBeenCalled();
      window.getSelection()?.removeAllRanges();
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
    }
  });

  it("renders translucent alpha highlight bands without mix-blend-mode so WebKit never occludes glyphs", () => {
    patchRangeRects([domRect(10, 20, 50, 24)]);
    controller = createSelfSelection(content, scroller, {});
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 5);
    controller.setRange(range);

    const hlLayer = content.querySelector("[data-self-selection-v]") as HTMLElement;
    const lightBand = hlLayer.firstElementChild as HTMLElement;
    expect(hlLayer.style.mixBlendMode).toBe("");
    expect(lightBand.style.background).toBe("rgba(139, 26, 26, 0.2)");

    scroller.classList.add("book-reader-dark");
    controller.setRange(range);
    const darkBand = hlLayer.firstElementChild as HTMLElement;
    expect(hlLayer.style.mixBlendMode).toBe("");
    expect(darkBand.style.background).toBe("rgba(212, 102, 102, 0.3)");
  });

  it("keeps narrow newspaper PDF .textLayer columns separated and preserves desktop contextmenu when configured", () => {
    const pdfLayer = document.createElement("div");
    pdfLayer.className = "textLayer";
    const col1A = document.createElement("span");
    col1A.textContent = "第一栏前半";
    const col1B = document.createElement("span");
    col1B.textContent = "第一栏后半";
    const col2 = document.createElement("span");
    col2.textContent = "第二栏同高";
    pdfLayer.append(col1A, col1B, col2);
    content.innerHTML = "";
    content.append(pdfLayer);

    const rectsByNode = new Map<Text, DOMRect[]>([
      [col1A.firstChild as Text, [domRect(10, 40, 30, 6)]],
      [col1B.firstChild as Text, [domRect(42, 40, 30, 6)]], // 2px gap <= 0.85 * 6 => merges
      [col2.firstChild as Text, [domRect(82, 40, 30, 6)]],  // 10px narrow column gutter > 0.85 * 6 => stays separate!
    ]);
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value(this: Range) {
        return rectsByNode.get(this.startContainer as Text) ?? [];
      },
    });

    controller = createSelfSelection(content, scroller, {}, { overlayZIndex: 4, allowDesktopContextMenu: true });
    const range = document.createRange();
    range.setStart(col1A.firstChild!, 0);
    range.setEnd(col2.firstChild!, col2.textContent!.length);
    expect(controller.setRange(range)).toBe(true);
    expect(content.dataset.selfSelectionActive).toBe("true");

    const hlLayer = content.querySelector("[data-self-selection-v]") as HTMLElement;
    expect(hlLayer.style.zIndex).toBe("4");
    const bands = Array.from(hlLayer.children) as HTMLElement[];
    expect(bands).toHaveLength(2);
    expect(bands[0]!.style.width).toBe("62px");
    expect(bands[1]!.style.left).toBe("82px");

    // Desktop right-click contextmenu stays unprevented for canvas Save Image / Copy Image.
    vi.advanceTimersByTime(1_000);
    const desktopCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    col1A.dispatchEvent(desktopCtx);
    expect(desktopCtx.defaultPrevented).toBe(false);

    // Touch-emulated contextmenu right after touchstart IS prevented.
    content.dispatchEvent(makeTouch("touchstart", 12, 42));
    const touchCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    col1A.dispatchEvent(touchCtx);
    expect(touchCtx.defaultPrevented).toBe(true);
    content.dispatchEvent(makeTouch("touchend", 12, 42));
  });
});
