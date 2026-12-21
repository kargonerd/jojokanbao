import { StrictMode, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookReader } from "../src/rag/components/BookReader";
import { SpeechPlayer } from "../src/reading/SpeechPlayer";
import { useAccountSessionStore } from "../src/account/session";
import { useRecentReadingStore } from "../src/library/recentReadingStore";
import type { AnnotationThread } from "../src/annotations/types";

const annotationApi = vi.hoisted(() => ({
  loadAnnotationThreads: vi.fn(async (): Promise<AnnotationThread[]> => []),
  loadMyBookAnnotations: vi.fn(async (): Promise<AnnotationThread[]> => []),
  loadPublicBookAnnotations: vi.fn(async (_contentId: string, _userId: string | null, _options?: {afterId?: string | null; signal?: AbortSignal}): Promise<{ notes: AnnotationThread[]; nextCursor: string | null }> => ({ notes: [], nextCursor: null })),
  createAnnotation: vi.fn(),
  addAnnotationComment: vi.fn(),
  reportAnnotationComment: vi.fn(),
  deleteMyAnnotationMark: vi.fn(),
}));
const readerDataApi = vi.hoisted(() => ({
  bookshelfContains: vi.fn(async () => false),
  popularExplanations: vi.fn(async () => []),
  reusableExplanation: vi.fn(async () => undefined),
  saveExplanation: vi.fn(async () => undefined),
  setBookshelf: vi.fn(async () => undefined),
}));
const ragApi = vi.hoisted(() => ({
  askStream: vi.fn((
    _params: unknown,
    _onChunk: (text: string) => void,
    _onDone: (references?: unknown[], conversationId?: string, metadata?: unknown) => void,
    _onError: (message: string) => void,
    _onActivity?: (activity: unknown) => void,
  ) => vi.fn()),
}));

vi.mock("../src/annotations/api", () => annotationApi);
vi.mock("../src/rag/readerData", () => readerDataApi);
vi.mock("../src/rag/api", () => ragApi);
const feedbackApi = vi.hoisted(() => ({ submitFeedback: vi.fn(() => "sent" as const) }));
vi.mock("@jojo/analytics/feedback", () => feedbackApi);

class ResizeObserverMock {
  observe(): void {}
  disconnect(): void {}
  unobserve(): void {}
}

function LocationProbe() {
  const location = useLocation();
  return <span hidden data-testid="reader-location">{`${location.pathname}${location.search}${location.hash}`}</span>;
}

describe("BookReader", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useRecentReadingStore.setState({ items: [] });

    useAccountSessionStore.setState({ initialized: true, userId: "11111111-1111-4111-8111-111111111111", displayName: "测试读者-ABC" });
    annotationApi.loadAnnotationThreads.mockResolvedValue([]);
    annotationApi.loadMyBookAnnotations.mockResolvedValue([]);
    annotationApi.loadPublicBookAnnotations.mockReset().mockResolvedValue({ notes: [], nextCursor: null });
    annotationApi.createAnnotation.mockReset();
    annotationApi.addAnnotationComment.mockReset();
    annotationApi.reportAnnotationComment.mockReset();
    readerDataApi.reusableExplanation.mockResolvedValue(undefined);
    readerDataApi.saveExplanation.mockResolvedValue(undefined);
    readerDataApi.popularExplanations.mockResolvedValue([]);
    ragApi.askStream.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200, writable: true });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 768, writable: true });
    Object.defineProperty(window.navigator, "maxTouchPoints", { configurable: true, value: 0 });
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    vi.stubGlobal("PointerEvent", MouseEvent);
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 240, right: 420, top: 220, bottom: 250, width: 180, height: 30, x: 240, y: 220, toJSON: () => ({}) }),
    });
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderReader(
    onChapterChange = vi.fn(),
    onInternalLink = vi.fn(),
    focus?: { anchorId?: string; text?: string; token?: number },
    strict = false,
    activeChapterId = "chapter-1",
    position?: number,
  ) {
    const reader = (currentFocus = focus) => (
      <MemoryRouter initialEntries={[`/book/test-books/test-books:full-book${position === undefined ? "" : `?chapter=${activeChapterId}&position=${position}`}`]}>
        <BookReader
          bookTitle="测试书"
          datasetId="test-books"
          itemId="test-books:full-book"
          itemKey="full-book"
          manifestObject="content/books/test-books/items/full-book/manifest.jox"
          characterCount={12000}
          logicalChapterCount={40}
          chapters={[{ id: "chapter-1", title: "第一章" }, { id: "chapter-2", title: "第二章" }]}
          toc={[
            { id: "toc-1", targetId: "chapter-1", title: "第一章", depth: 0 },
            { id: "toc-1-section", targetId: "chapter-1", anchorId: "citation-target", title: "小节 · 正文", depth: 1 },
            { id: "toc-2", targetId: "chapter-2", title: "第二章", depth: 0 },
          ]}
          activeChapterId={activeChapterId}
          chapterKey={activeChapterId}
          focusAnchorId={currentFocus?.anchorId}
          focusText={currentFocus?.text ? { text: currentFocus.text, token: currentFocus.token ?? 1 } : undefined}
          backHref="/rag/chat"
          onChapterChange={onChapterChange}
          onLocate={vi.fn()}
          onInternalLink={onInternalLink}
          onSearch={vi.fn(async () => [])}
          onDownload={vi.fn()}
          speechControl={<SpeechPlayer label="听本章" segments={["这是正文。"]} />}
        >
          <h1>第一章</h1>
          <p id="citation-target">这是正文。</p>
          <p><a href="#annotation-test">[1]</a></p>
          <p id="annotation-test">这是注释。</p>
          <img src="blob:test-image" alt="测试插图" />
        </BookReader>
        <LocationProbe />
      </MemoryRouter>
    );
    const view = render(strict ? <StrictMode>{reader()}</StrictMode> : reader());
    return { ...view, onChapterChange, onInternalLink, rerenderFocus: (next: typeof focus) => view.rerender(strict ? <StrictMode>{reader(next)}</StrictMode> : reader(next)) };
  }

  async function renderContinuousReader(position?: number) {
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const scroll = document.querySelector<HTMLElement>("[data-book-reading-surface]");
      const section = this.matches("[data-book-chapter-id]") ? this : this.closest("[data-book-chapter-id]");
      const sections = Array.from(document.querySelectorAll("[data-book-chapter-id]"));
      const index = section ? sections.indexOf(section) : -1;
      const top = index < 0 ? 0 : index * 1000 - (scroll?.scrollTop ?? 0);
      const height = this === scroll ? 200 : index < 0 ? sections.length * 1000 : 1000;
      return { x: 0, y: top, top, bottom: top + height, left: 0, right: 600, width: 600, height, toJSON() {} };
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.hasAttribute("data-book-chapter-id") ? 1000 : 200; });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => document.querySelectorAll("[data-book-chapter-id]").length * 1000);
    const chapters = [{ id: "chapter-1", title: "第一章" }, { id: "chapter-2", title: "第二章" }];
    const loadChapter = vi.fn(async (id: string) => <>
      <h1>{id === "chapter-1" ? "第一章" : "第二章"}</h1>
      <p>{id} 连续正文。</p>
      <a href="#repeated-note">[1]</a>
      <p id="repeated-note">{id} 的脚注</p>
    </>);
    const onChapterChange = vi.fn();
    const onVisibleChapterChange = vi.fn();
    function Harness() {
      const [activeChapterId, setActiveChapterId] = useState("chapter-1");
      return <MemoryRouter initialEntries={[`/book/test-books/full-book${position === undefined ? "" : `?chapter=chapter-1&position=${position}`}`]}><BookReader bookTitle="测试书" datasetId="test-books" itemId="test-books:full-book"
        itemKey="full-book" manifestObject="test-books/manifest.jox" characterCount={2000}
        chapters={chapters} toc={[]} activeChapterId={activeChapterId} chapterKey={activeChapterId}
        backHref="/library" onChapterChange={onChapterChange} onLocate={vi.fn()} onSearch={async () => []}
        loadChapter={loadChapter} onVisibleChapterChange={(id) => { onVisibleChapterChange(id); setActiveChapterId(id); }}
      ><p>初始占位</p></BookReader></MemoryRouter>;
    }
    const view = render(<Harness />);
    await screen.findByText("chapter-1 连续正文。");
    const scroll = view.container.querySelector<HTMLElement>("[data-book-reading-surface]")!;
    if (position === undefined) act(() => { scroll.scrollTop = 650; fireEvent.scroll(scroll); });
    await screen.findByText("chapter-2 连续正文。");
    return { ...view, scroll, loadChapter, onChapterChange, onVisibleChapterChange };
  }

  it("keeps desktop listening open until explicitly collapsed and retains the mini player", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ defaultProvider: "auto", providers: [
      { id: "auto", label: "朗读", available: true, voices: [{ id: "male", label: "男声" }] },
    ] })));
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.getByRole("dialog", { name: "听本章播放器" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.getByRole("region", { name: "迷你听读播放器" })).toBeTruthy();
    fireEvent.click(screen.getByText("这是正文。", { selector: "p" }), { clientX: 600, detail: 1 });
    expect(screen.getByRole("region", { name: "迷你听读播放器" })).toBeTruthy();
  });

  it("uses a real two-column paged layout on desktop by default", () => {
    const { container } = renderReader();
    const flow = container.querySelector<HTMLElement>("[data-book-page-flow]");
    const toolbar = container.querySelector<HTMLElement>("[data-book-toolbar]");
    const bookshelfButton = screen.getByRole("button", { name: "加入书架" });
    expect(flow).not.toBeNull();
    expect(flow?.style.columnCount).toBe("2");
    expect(toolbar?.className).toContain("right-5");
    expect(toolbar?.className).not.toContain("left-5");
    expect(toolbar?.contains(bookshelfButton)).toBe(false);
    expect(bookshelfButton.closest("header")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /账号菜单/ })).toBeNull();
    expect(screen.queryByText("测试读者-ABC")).toBeNull();
    expect(screen.queryByRole("button", { name: "阅读设置" })).toBeNull();
    expect(screen.getByRole("button", { name: "文字设置" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "调整字号" })).toBeNull();
    expect(screen.queryByRole("button", { name: "选择纸张颜色" })).toBeNull();
    expect(screen.queryByRole("button", { name: "切换纸张纹理" })).toBeNull();
    expect(screen.queryByText("上一节")).toBeNull();
    expect(screen.queryByText(/按 ← →/)).toBeNull();
  });

  it("records the current chapter and actual book progress for continuing later", async () => {
    renderReader(vi.fn(), vi.fn(), undefined, false, "chapter-2");

    await waitFor(() => expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      id: "book:test-books:full-book",
      datasetId: "test-books",
      itemKey: "full-book",
      title: "测试书",
      subtitle: "第二章",
      href: expect.stringContaining("/book/test-books/full-book?chapter=chapter-2&position="),
    }));
    expect(useRecentReadingStore.getState().items[0]?.progress).toBeGreaterThanOrEqual(50);
  });

  it("restores a synced chapter position before saving the new reading session", async () => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    const view = renderReader(vi.fn(), vi.fn(), undefined, false, "chapter-2", 0.75);
    const surface = view.container.querySelector("[data-book-reading-surface]")!;
    Object.defineProperty(surface, "scrollHeight", { configurable: true, value: 1400 });
    Object.defineProperty(surface, "clientHeight", { configurable: true, value: 400 });
    await waitFor(() => expect(useRecentReadingStore.getState().items[0]?.chapterProgress).toBe(0.75));
    expect(surface.scrollTo).toHaveBeenCalledWith({ top: 750 });
    fireEvent.scroll(surface);
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回上一页" })).toBeTruthy();
  });

  it("keeps the chapter name on the paper once the chrome is dismissed", () => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    renderReader();
    const surface = document.querySelector("[data-book-reading-surface]") as HTMLElement;

    // The toolbar strip names the book while it is showing.
    expect(screen.getByRole("link", { name: "返回上一页" })).toBeTruthy();
    expect(document.querySelector("[data-reader-quiet-title]")).toBeNull();

    fireEvent.click(surface, { clientX: 200, clientY: 200, detail: 1 });

    // Dismissed chrome must not leave an empty band: the same slot keeps its
    // height but shows the chapter on the page instead.
    expect(screen.queryByRole("link", { name: "返回上一页" })).toBeNull();
    const quiet = document.querySelector("[data-reader-quiet-title]") as HTMLElement;
    expect(quiet).not.toBeNull();
    expect(quiet.textContent).toBe("第一章");
    expect(quiet.className).toContain("h-12");
    // It must be the same paper: texture included, no chrome background left.
    expect(quiet.className).toContain("book-page-texture");
    // The calligraphic face, not a second colour band, marks it as a label.
    expect(quiet.className).toContain("book-quiet-title");
  });

  it("offers only the actions a signed-out reader can finish", async () => {
    useAccountSessionStore.setState({ initialized: true, userId: null, displayName: null });
    const { container } = renderReader();
    const paragraph = container.querySelector("#citation-target")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    expect(await screen.findByRole("button", { name: "复制" })).toBeTruthy();
    // Everything below needs an account: AI explains and saving both do.
    expect(screen.queryByRole("button", { name: "划线" })).toBeNull();
    expect(screen.queryByRole("button", { name: "写想法" })).toBeNull();
    expect(screen.queryByRole("button", { name: "AI 解释" })).toBeNull();
  });

  it("acts on a touch press even when the browser withholds the click", async () => {
    annotationApi.createAnnotation.mockResolvedValue(ownUnderline);
    const { container } = renderReader();
    const paragraph = container.querySelector("#citation-target")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    const button = await screen.findByRole("button", { name: "划线" });
    // The popover cancels pointerdown to keep the selection; on touch that also
    // suppresses the synthesised click, so the press itself must act.
    fireEvent.pointerDown(button, { pointerType: "touch" });
    // The press alone must be enough: no click is synthesised on this path.
    await waitFor(() => expect(annotationApi.createAnnotation).toHaveBeenCalledTimes(1));

    // If a click still arrives, it must not run the write twice.
    fireEvent.click(button);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(annotationApi.createAnnotation).toHaveBeenCalledTimes(1);
  });

  it("switches to scrolling mode and remembers the choice", async () => {
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "滚动" }));
    expect(screen.queryByText(/\/ 1 页/)).toBeNull();
    await waitFor(() => expect(window.localStorage.getItem("jojo-reader-mode")).toBe("scroll"));
  });

  it("groups mode choices and the font-size slider in the desktop text panel", () => {
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    expect(screen.getByRole("button", { name: "翻页" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "滚动" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "字号" }).className).toContain("book-reader-range");
  });

  it("groups the mobile reader into five primary tools with search inside the directory", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390, writable: true });
    const { container } = renderReader();
    const toolbar = container.querySelector<HTMLElement>("[data-reader-mobile-toolbar]");

    expect(toolbar).not.toBeNull();
    expect(within(toolbar!).getAllByRole("button")).toHaveLength(5);
    expect(within(toolbar!).getByRole("button", { name: "打开目录" })).toBeTruthy();
    expect(within(toolbar!).queryByRole("button", { name: "搜索全书" })).toBeNull();
    fireEvent.click(within(toolbar!).getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("tab", { name: "⌕ 搜本书" }));
    expect(screen.getByRole("textbox", { name: "搜索全书正文" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "目录" }));
    expect(screen.getByRole("complementary", { name: "目录面板" })).toBeTruthy();
    expect(within(toolbar!).getByRole("button", { name: "打开书内 AI" })).toBeTruthy();
    expect(within(toolbar!).getByRole("button", { name: "阅读进度" })).toBeTruthy();
    expect(within(toolbar!).getByRole("button", { name: "阅读笔记" })).toBeTruthy();
    expect(within(toolbar!).getByRole("button", { name: "文字设置" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "切换纸张纹理" })).toBeNull();
  });

  it.each([390, 767, 768, 1200])("shares five tools and keeps listening floating on mobile and in the desktop toolbar at %spx", (width) => {
    window.innerWidth = width;
    renderReader();
    const toolbar = screen.getByRole("navigation", { name: "阅读工具" });
    expect(within(toolbar).getAllByRole("button").slice(0, 5).map((button) => button.getAttribute("aria-label"))).toEqual([
      "打开目录", "打开书内 AI", "阅读进度", "阅读笔记", "文字设置",
    ]);
    expect(within(toolbar).getAllByRole("button")).toHaveLength(width < 768 ? 5 : 7);
    const listeningButton = screen.getByRole("button", { name: "打开听本章播放器" });
    expect(toolbar.contains(listeningButton)).toBe(width >= 768);
    expect(Boolean(screen.queryByRole("button", { name: "下载整本 EPUB" }))).toBe(width >= 768);
    expect(within(document.querySelector("header")!).queryByText(/全书|%/)).toBeNull();
    fireEvent.click(within(toolbar).getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("tab", { name: "⌕ 搜本书" }));
    expect(screen.getByRole("textbox", { name: "搜索全书正文" })).toBeTruthy();
  });

  it("keeps the listening player mounted when moving between mobile and desktop widths", () => {
    window.innerWidth = 390;
    useAccountSessionStore.setState({ userId: null });
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    const dialog = screen.getByRole("dialog", { name: "登录后听读" });

    for (const width of [1200, 390]) {
      window.innerWidth = width;
      fireEvent.resize(window);
      expect(screen.getByRole("dialog", { name: "登录后听读" })).toBe(dialog);
      const launcher = screen.getByRole("button", { name: "打开听本章播放器" });
      expect(screen.getByRole("navigation", { name: "阅读工具" }).contains(launcher)).toBe(width >= 768);
    }
    fireEvent.click(screen.getByRole("button", { name: "暂不登录" }));
    expect(screen.queryByRole("dialog", { name: "登录后听读" })).toBeNull();
    expect(screen.getByRole("button", { name: "打开听本章播放器" })).toBeTruthy();
  });

  it.each([390, 1200])("keeps tool panels draggable only on mobile at %spx", (width) => {
    window.innerWidth = width;
    renderReader();
    for (const [tool, label] of [
      ["打开目录", "目录面板"], ["打开书内 AI", "AI面板"], ["阅读进度", "阅读进度面板"],
      ["阅读笔记", "阅读笔记面板"], ["文字设置", "文字设置面板"],
    ]) {
      fireEvent.click(screen.getByRole("button", { name: tool }));
      const sheet = screen.getByRole("complementary", { name: label });
      const handle = within(sheet).queryByRole("button", { name: "调整书内导航高度" });
      if (width < 768) {
        expect(handle).not.toBeNull();
        fireEvent.pointerDown(handle!, { clientY: 200 });
        fireEvent.pointerMove(handle!, { clientY: 300 });
        fireEvent.pointerUp(handle!, { clientY: 300 });
      } else {
        expect(handle).toBeNull();
        fireEvent.click(within(sheet).getByRole("button", { name: /^关闭/ }));
      }
      expect(screen.queryByRole("complementary", { name: label })).toBeNull();
    }
  });

  it("keeps book search usable as the keyboard opens, pans, and closes", async () => {
    window.innerWidth = 390;
    vi.stubGlobal("innerHeight", 844);
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    vi.stubGlobal("visualViewport", viewport);
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("tab", { name: "⌕ 搜本书" }));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "搜索全书正文" });
    expect(document.activeElement).not.toBe(input);
    input.focus();
    fireEvent.change(input, { target: { value: "正文" } });
    expect(document.activeElement).toBe(input);

    const sheet = screen.getByRole("complementary", { name: "全书搜索" });
    const frame = sheet.closest<HTMLElement>(".book-navigation-viewport")!;
    act(() => { viewport.height = 380; viewport.offsetTop = 48; viewport.dispatchEvent(new Event("resize")); });
    expect(frame.style.height).toBe("380px");
    expect(frame.style.top).toBe("48px");
    act(() => { viewport.offsetTop = 80; viewport.dispatchEvent(new Event("scroll")); });
    expect(frame.style.top).toBe("80px");
    expect(input.value).toBe("正文");

    fireEvent.submit(input.closest("form")!);
    expect(document.activeElement).not.toBe(input);
    expect(await screen.findByText("本书没有找到“正文”。")).toBeTruthy();
    act(() => { viewport.height = 844; viewport.offsetTop = 0; viewport.dispatchEvent(new Event("resize")); });
    expect(frame.style.height).toBe("844px");
    expect(frame.style.top).toBe("0px");
    expect(screen.getByRole("textbox", { name: "搜索全书正文" })).toBe(input);
    expect(input.value).toBe("正文");
    fireEvent.click(screen.getByRole("button", { name: "关闭书内导航" }));
    expect(screen.queryByRole("complementary", { name: "全书搜索" })).toBeNull();
  });

  it("resizes book navigation without VisualViewport and removes its listeners on close", () => {
    window.innerWidth = 390;
    vi.stubGlobal("innerHeight", 844);
    vi.stubGlobal("visualViewport", undefined);
    const removeEventListener = vi.spyOn(window, "removeEventListener");
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    const frame = screen.getByRole("complementary", { name: "目录面板" }).closest<HTMLElement>(".book-navigation-viewport")!;
    expect(frame.style.height).toBe("844px");
    vi.stubGlobal("innerHeight", 380);
    fireEvent(window, new Event("resize"));
    expect(frame.style.height).toBe("380px");
    expect(frame.style.top).toBe("0px");
    fireEvent.click(screen.getByRole("button", { name: "关闭书内导航" }));
    expect(removeEventListener).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it.each(["scroll", "paged"])("toggles both mobile toolbars in %s mode without remounting the text", (mode) => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", mode);
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const surface = container.querySelector("[data-book-reading-surface]");
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();

    fireEvent.click(paragraph, { clientX: 195, detail: 1 });
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
    expect(screen.queryByRole("link", { name: "返回上一页" })).toBeNull();
    // Dismissed chrome leaves the chapter name on the paper, not an empty strip.
    expect(container.querySelector("header")?.getAttribute("data-reader-quiet-title")).toBe("true");
    expect(within(container.querySelector("header")!).getByText("第一章")).toBeTruthy();
    expect(container.querySelector("[data-reader-mobile-toolbar]")?.hasAttribute("inert")).toBe(true);
    expect(container.querySelector("[data-book-reading-surface]")).toBe(surface);
    expect(screen.getByText("这是正文。")).toBe(paragraph);
    if (mode === "paged") expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();

    fireEvent.click(paragraph, { clientX: 195, detail: 1 });
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回上一页" })).toBeTruthy();
    expect(container.querySelector("header")?.hasAttribute("data-reader-quiet-title")).toBe(false);
    expect(container.querySelector("header")?.hasAttribute("inert")).toBe(false);
    expect(container.querySelector("[data-reader-mobile-toolbar]")?.hasAttribute("inert")).toBe(false);
  });

  it.each(["text", "margin"])("turns mobile pages by tapping the %s edges without page buttons", (target) => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "paged");
    const onChapterChange = vi.fn();
    const { container } = renderReader(onChapterChange);
    const surface = target === "text" ? screen.getByText("这是正文。") : container.querySelector("article")!;
    expect(screen.queryByRole("button", { name: "上一页", hidden: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "下一页", hidden: true })).toBeNull();
    fireEvent.click(surface, { clientX: 20, detail: 1 });
    expect(onChapterChange).not.toHaveBeenCalled();
    fireEvent.click(surface, { clientX: 370, detail: 1 });
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
  });

  it("hides mobile tools while a page follows a sideways drag", () => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "paged");
    renderReader();
    const paragraph = screen.getByText("这是正文。");
    fireEvent.pointerDown(paragraph, { clientX: 300, clientY: 200 });
    fireEvent.pointerMove(paragraph, { clientX: 180, clientY: 202 });
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
    expect(screen.queryByRole("link", { name: "返回上一页" })).toBeNull();
    expect(fireEvent.touchEnd(paragraph, { touches: [], changedTouches: [{ clientX: 180, clientY: 202 }] })).toBe(false);
    fireEvent.pointerUp(paragraph);

    // The first tap on the new page must toggle the tools back on; the old
    // implementation swallowed it as the swipe's synthetic click.
    fireEvent.pointerDown(paragraph, { clientX: 195, clientY: 200 });
    fireEvent.pointerUp(paragraph, { clientX: 195, clientY: 200 });
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    fireEvent.click(paragraph, { clientX: 195, clientY: 200, detail: 1 });
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
  });

  it("turns to the previous chapter with a left-edge tap", () => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "paged");
    const onChapterChange = vi.fn();
    renderReader(onChapterChange, vi.fn(), undefined, false, "chapter-2");
    fireEvent.click(screen.getByText("这是正文。"), { clientX: 20, detail: 1 });
    expect(onChapterChange).toHaveBeenCalledWith("chapter-1");
  });

  it("toggles tools instead of turning chapters on a scroll-mode edge tap", () => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    const onChapterChange = vi.fn();
    renderReader(onChapterChange);
    fireEvent.click(screen.getByText("这是正文。"), { clientX: 370, detail: 1 });
    expect(onChapterChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
  });

  it.each(["cancel", "scroll", "longpress"])("does not confuse a mobile %s gesture with a reader tap", (gesture) => {
    window.innerWidth = 390;
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    fireEvent.pointerDown(paragraph, { clientX: 120, clientY: 160 });
    if (gesture === "cancel") fireEvent.pointerCancel(paragraph);
    if (gesture === "scroll") fireEvent.scroll(container.querySelector("[data-book-reading-surface]")!);
    if (gesture === "longpress") clock.mockReturnValue(1700);
    fireEvent.pointerUp(paragraph);
    fireEvent.click(paragraph);
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();

    fireEvent.pointerDown(paragraph, { clientX: 195, clientY: 160 });
    fireEvent.pointerUp(paragraph);
    fireEvent.click(paragraph);
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
  });

  it.each([-60, 60])("hides mobile toolbars during a vertical scroll of %spx and ignores its synthetic click", (distance) => {
    window.innerWidth = 390;
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const surface = container.querySelector("[data-book-reading-surface]")!;
    fireEvent.pointerDown(paragraph, { clientX: 195, clientY: 200 });
    fireEvent.pointerMove(paragraph, { clientX: 197, clientY: 200 + distance });
    fireEvent.scroll(surface);
    fireEvent.pointerUp(paragraph);
    fireEvent.click(paragraph, { clientX: 197, detail: 1 });
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
    expect(screen.queryByRole("link", { name: "返回上一页" })).toBeNull();
    expect(container.querySelector("[data-book-reading-surface]")).toBe(surface);
    expect(screen.getByText("这是正文。")).toBe(paragraph);

    fireEvent.pointerDown(paragraph, { clientX: 195, clientY: 200 });
    fireEvent.pointerUp(paragraph);
    fireEvent.click(paragraph, { clientX: 195, detail: 1 });
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回上一页" })).toBeTruthy();
  });

  it("continues tracking a native touch scroll after the browser cancels pointer events", () => {
    window.innerWidth = 390;
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    fireEvent.pointerDown(paragraph, { clientX: 195, clientY: 200 });
    fireEvent.pointerCancel(paragraph);
    fireEvent.touchMove(paragraph, { touches: [{ clientX: 195, clientY: 140 }] });
    fireEvent.scroll(container.querySelector("[data-book-reading-surface]")!);
    fireEvent.click(paragraph, { detail: 1 });
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
    expect(screen.queryByRole("link", { name: "返回上一页" })).toBeNull();
  });

  it("does not hide mobile chrome when selecting text or dismissing a selection", () => {
    window.innerWidth = 390;
    renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(paragraph);
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    fireEvent.pointerDown(paragraph);
    window.getSelection()?.removeAllRanges();
    fireEvent(document, new Event("selectionchange"));
    fireEvent.pointerMove(paragraph, { clientX: 195, clientY: 220 });
    fireEvent.pointerUp(paragraph);
    fireEvent.click(paragraph);
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
  });

  it("preserves mobile links and image actions and restores chrome on desktop resize", () => {
    window.innerWidth = 390;
    renderReader();
    fireEvent.click(screen.getByRole("link", { name: "[1]" }));
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    fireEvent.click(screen.getByRole("img", { name: "测试插图" }));
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    fireEvent.click(screen.getByText("这是正文。"));
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
    window.innerWidth = 1200;
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    fireEvent.click(screen.getByText("这是正文。"));
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
  });

  it.each([390, 1200])("applies paper, texture, and mode and dismisses settings after each choice at %spx", async (width) => {
    window.innerWidth = width;
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    renderReader();

    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    expect(screen.getByRole("complementary", { name: "文字设置面板" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "字号" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "夜间" }));
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "纸张纹理" }));
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "翻页" }));
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();

    await waitFor(() => {
      expect(window.localStorage.getItem("jojo-reader-paper-color")).toBe("dark");
      expect(window.localStorage.getItem("jojo-reader-paper-texture")).toBe("false");
      expect(window.localStorage.getItem("jojo-reader-mode")).toBe("paged");
    });
  });

  it("restores the saved reading mode on the next visit", () => {
    window.innerWidth = 390;
    const first = renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "翻页" }));
    expect(window.localStorage.getItem("jojo-reader-mode")).toBe("paged");
    first.unmount();

    const { container } = renderReader();
    expect(container.querySelector("[data-book-page-flow]")).toBeTruthy();
    expect(container.querySelector(".book-scroll-surface")).toBeNull();
  });

  it.each([390, 1200])("previews font changes throughout a drag and dismisses settings only on release at %spx", (width) => {
    window.innerWidth = width;
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    const slider = screen.getByRole<HTMLInputElement>("slider", { name: "字号" });
    fireEvent.pointerDown(slider, { clientX: 100 });
    fireEvent.change(slider, { target: { value: "20" } });
    expect(screen.getByRole("complementary", { name: "文字设置面板" })).toBeTruthy();
    expect(slider.value).toBe("20");
    fireEvent.pointerMove(slider, { clientX: 140 });
    fireEvent.change(slider, { target: { value: "22" } });
    expect(screen.getByRole("slider", { name: "字号" })).toBe(slider);
    fireEvent.pointerUp(slider, { clientX: 140 });
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();
    expect(window.localStorage.getItem("jojo-reader-font-size")).toBe("22");
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    expect(screen.getByRole<HTMLInputElement>("slider", { name: "字号" }).value).toBe("22");
  });

  it.each([390, 1200])("keeps font settings open until a keyboard adjustment completes at %spx", (width) => {
    window.innerWidth = width;
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    const slider = screen.getByRole<HTMLInputElement>("slider", { name: "字号" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.change(slider, { target: { value: "21" } });
    expect(screen.getByRole("complementary", { name: "文字设置面板" })).toBeTruthy();
    fireEvent.keyUp(slider, { key: "Shift" });
    expect(screen.getByRole("slider", { name: "字号" })).toBe(slider);
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();
    expect(window.localStorage.getItem("jojo-reader-font-size")).toBe("21");
  });

  it.each([390, 1200])("shows book-wide progress stats without a seek slider at %spx", async (width) => {
    window.innerWidth = width;
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "阅读进度" }));
    const sheet = screen.getByRole("complementary", { name: "阅读进度面板" });
    expect(within(sheet).getByText("阅读时长")).toBeTruthy();
    expect(within(sheet).getByText(/后读完|已读完/)).toBeTruthy();
    await waitFor(() => expect(within(sheet).getByRole("button", { name: /0\s*条\s*笔记/ })).toBeTruthy());
    expect(within(sheet).queryByText("—", { exact: true })).toBeNull();
    expect(sheet.textContent).not.toMatch(/本设备|每分钟\s*500|500\s*字/);
    expect(within(sheet).queryByRole("slider", { name: "全书进度" })).toBeNull();
    expect(within(sheet).queryByText("全书开头")).toBeNull();
  });

  it("leaves scroll-mode edge gestures to the continuous document without changing chapters", () => {
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    const { container, onChapterChange } = renderReader();
    const scroll = container.querySelector<HTMLElement>("[data-book-reading-surface]")!;
    Object.defineProperties(scroll, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
    scroll.scrollTop = 600;
    fireEvent.scroll(scroll);
    fireEvent.wheel(scroll, { deltaY: 120 });
    fireEvent.touchStart(scroll, { touches: [{ clientX: 200, clientY: 500 }] });
    fireEvent.touchEnd(scroll, { changedTouches: [{ clientX: 200, clientY: 200 }] });
    expect(onChapterChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /下一章|上一章/ })).toBeNull();
  });

  it("keeps continuous chapter DOM and scroll position through visible chapter updates", async () => {
    const { scroll, onChapterChange, onVisibleChapterChange, loadChapter } = await renderContinuousReader();
    const first = screen.getByText("chapter-1 连续正文。");
    const second = screen.getByText("chapter-2 连续正文。");
    act(() => { scroll.scrollTop = 1125; fireEvent.scroll(scroll); });
    await waitFor(() => expect(onVisibleChapterChange).toHaveBeenLastCalledWith("chapter-2"));
    expect(scroll.scrollTop).toBe(1125);
    expect(screen.getByText("chapter-1 连续正文。")).toBe(first);
    expect(screen.getByText("chapter-2 连续正文。")).toBe(second);
    act(() => { scroll.scrollTop = 125; fireEvent.scroll(scroll); });
    await waitFor(() => expect(onVisibleChapterChange).toHaveBeenLastCalledWith("chapter-1"));
    expect(scroll.scrollTop).toBe(125);
    expect(loadChapter).toHaveBeenCalledTimes(2);
    expect(onChapterChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /下一章|上一章/ })).toBeNull();
  });

  it("restores synced progress within its chapter when adjacent chapters are loaded", async () => {
    const { scroll } = await renderContinuousReader(0.75);
    await waitFor(() => expect(useRecentReadingStore.getState().items[0]?.chapterProgress).toBe(0.75));
    // The reading line is 60px below the viewport top, within the 1000px chapter.
    expect(scroll.scrollTop).toBe(690);
    expect(screen.getByText("chapter-1 连续正文。")).toBeTruthy();
    expect(screen.getByText("chapter-2 连续正文。")).toBeTruthy();
    expect(useRecentReadingStore.getState().items[0]?.href).toContain("chapter=chapter-1&position=0.75");
  });

  it("resolves repeated footnote ids within the chapter containing the clicked link", async () => {
    const { container } = await renderContinuousReader();
    const first = container.querySelector<HTMLElement>('[data-book-chapter-id="chapter-1"]')!;
    const second = container.querySelector<HTMLElement>('[data-book-chapter-id="chapter-2"]')!;
    fireEvent.click(within(second).getByRole("link", { name: "[1]" }));
    const target = within(second).getByText("chapter-2 的脚注");
    expect(target.getAttribute("data-book-jump-target")).toBe("true");
    expect(within(first).getByText("chapter-1 的脚注").hasAttribute("data-book-jump-target")).toBe(false);
    expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(target);
  });

  it("saves a selection from a loaded neighboring chapter under that chapter", async () => {
    annotationApi.createAnnotation.mockImplementation(async (subject, anchor) => ({
      ...subject, ...anchor, id: "neighbor-note", authorId: "11111111-1111-4111-8111-111111111111",
      authorName: "测试读者", createdAt: "2026-09-12T00:00:00Z", comments: [],
    }));
    const { onVisibleChapterChange } = await renderContinuousReader();
    expect(onVisibleChapterChange).not.toHaveBeenCalledWith("chapter-2");
    const paragraph = screen.getByText("chapter-2 连续正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(await screen.findByRole("button", { name: "写想法" }));
    fireEvent.change(screen.getByPlaceholderText("写下此刻的想法……"), { target: { value: "第二章想法" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(annotationApi.createAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ sectionId: "chapter-2", contentTitle: "测试书 · 第二章" }),
      expect.objectContaining({ quote: "chapter-2 连续正文。", startOffset: 3 }), "第二章想法", "public", "11111111-1111-4111-8111-111111111111",
    ));
    expect((await screen.findByRole("complementary", { name: "划线详情" })).textContent).toContain("chapter-2 连续正文。");
  });

  it("shows a friendly notes failure and retries without exposing the backend SQL error", async () => {
    await act(async () => { renderReader(); });
    const rawError = 'SQLSTATE 42702: column reference "id" is ambiguous in SELECT private.annotation_threads.id';
    annotationApi.loadMyBookAnnotations.mockReset().mockRejectedValueOnce(new Error(rawError)).mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "阅读笔记" }));
    const panel = screen.getByRole("complementary", { name: "阅读笔记面板" });
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toContain("笔记暂时无法读取，请重试。");
    expect(panel.textContent).not.toMatch(/SQLSTATE|42702|SELECT|private\.annotation_threads|ambiguous/);
    expect(within(panel).queryByText("还没有笔记。选中正文，可以划线或写下想法。")).toBeNull();
    expect(annotationApi.loadMyBookAnnotations).toHaveBeenCalledExactlyOnceWith(
      "test-books:test-books:full-book",
      "11111111-1111-4111-8111-111111111111",
      { signal: expect.any(AbortSignal), onProgress: expect.any(Function) },
    );
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await within(panel).findByText("还没有笔记。选中正文，可以划线或写下想法。")).toBeTruthy();
    expect(within(panel).queryByRole("alert")).toBeNull();
    expect(annotationApi.loadMyBookAnnotations).toHaveBeenCalledTimes(2);
  });

  it("does not turn the background book with arrow keys while a tool sheet is open", () => {
    const { onChapterChange } = renderReader();
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onChapterChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭书内导航" }));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
  });

  it("stores paper color and texture independently", async () => {
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "夜间" }));
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "纸张纹理" }));
    await waitFor(() => {
      expect(window.localStorage.getItem("jojo-reader-paper-color")).toBe("dark");
      expect(window.localStorage.getItem("jojo-reader-paper-texture")).toBe("false");
    });
  });

  it("jumps to footnotes instantly and marks the destination", () => {
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "滚动" }));
    expect(screen.queryByRole("complementary", { name: "文字设置面板" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "[1]" }));
    const target = screen.getByText("这是注释。");
    expect(target.getAttribute("data-book-jump-target")).toBe("true");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "center" });
  });

  it("keeps a stable citation anchor focused when its quote cannot be matched", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    renderReader(vi.fn(), vi.fn(), {
      anchorId: "citation-target",
      text: "这段摘录已被截断，无法逐字匹配",
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(200); });

    const target = document.getElementById("citation-target");
    expect(target?.getAttribute("data-book-jump-target")).toBe("true");
    expect(document.activeElement).toBe(target);
  });

  it("routes imported cross-chapter links through stable chapter and anchor ids", () => {
    const onInternalLink = vi.fn();
    const { container } = renderReader(vi.fn(), onInternalLink);
    const link = document.createElement("a");
    link.href = "#section-2";
    link.dataset.targetId = "chapter-2";
    link.dataset.anchorId = "section-2";
    link.textContent = "第二章";
    container.querySelector("[data-book-page-flow]")?.append(link);
    fireEvent.click(link);
    expect(onInternalLink).toHaveBeenCalledWith("chapter-2", "section-2");
  });

  it("turns into the next chapter with the right arrow at the final spread", () => {
    const onChapterChange = vi.fn();
    renderReader(onChapterChange);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
  });

  it("keeps a visible next-page button instead of hiding it at the page edge", () => {
    const onChapterChange = vi.fn();
    renderReader(onChapterChange);
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "下一页" });
    expect(next.className).not.toContain("opacity-0");
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
  });

  it("turns immediately on a page-button click without animating the content", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    const onChapterChange = vi.fn();
    const { container } = renderReader(onChapterChange);
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
    expect(container.querySelector(".book-page-content-arrive")).toBeNull();
    expect(container.querySelector(".book-page-turn-stage")).toBeNull();
    act(() => vi.advanceTimersByTime(160));
    expect(container.querySelector(".book-page-content-arrive")).toBeNull();
    vi.useRealTimers();
  });

  it("selects chapters from the reusable table of contents drawer", () => {
    const onChapterChange = vi.fn();
    renderReader(onChapterChange);
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    expect(screen.getByText(/40 章/)).toBeTruthy();
    const drawer = document.querySelector("aside");
    expect(drawer?.className).toContain("book-navigation-sheet");
    const search = screen.getByRole("textbox", { name: "搜索目录" });
    expect(search.className).toContain("book-toc-search");
    expect(search.closest("label")?.className).toContain("book-toc-filter");
    expect(screen.getByRole("button", { name: "小节 · 正文" }).closest("li")?.style.paddingLeft).toBe("20px");
    expect(within(drawer!).queryByText(/^(01|02)$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "第二章" }));
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
  });

  it("retries a focus anchor that mounts after the chapter renders", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    renderReader(vi.fn(), vi.fn(), { anchorId: "citation-target" });
    const late = document.getElementById("citation-target")!;
    vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
    late.id = "citation-target-pending";

    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(vi.mocked(HTMLElement.prototype.scrollIntoView)).not.toHaveBeenCalled();

    late.id = "citation-target";
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });

    expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(late);
    expect(late.getAttribute("data-book-jump-target")).toBe("true");
  });

  it("centers the current chapter when reopening the directory instead of starting at its first entry", async () => {
    renderReader(vi.fn(), vi.fn(), undefined, false, "chapter-2");
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    const current = screen.getByRole("button", { name: /第二章.*当前读到/ });
    expect(current.getAttribute("aria-current")).toBe("location");
    await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "center" }));
    expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(current);
    fireEvent.click(screen.getByRole("button", { name: "关闭书内导航" }));
    vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "center" }));
    expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(screen.getByRole("button", { name: /第二章.*当前读到/ }));
  });

  it.each([390, 1200])("keeps the current chapter when it is selected again at %ipx", (width) => {
    window.innerWidth = width;
    const { onChapterChange } = renderReader();

    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("button", { name: /第一章/ }));

    expect(screen.queryByRole("complementary", { name: "目录面板" })).toBeNull();
    expect(onChapterChange).not.toHaveBeenCalled();
    expect(screen.getByText("这是正文。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("button", { name: "第二章" }));
    expect(onChapterChange).toHaveBeenCalledExactlyOnceWith("chapter-2");
  });

  it("pads an odd number of physical pages so the final spread does not repeat a column", async () => {
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const scrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() { return this.hasAttribute("data-book-page-flow") ? 1000 : 0; },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get() {
        if (!this.hasAttribute("data-book-page-flow")) return 0;
        return this.querySelector("[data-book-trailing-page]") ? 2080 : 1540;
      },
    });

    try {
      const { container } = renderReader();
      await waitFor(() => expect(container.querySelector("[data-book-trailing-page]")).not.toBeNull());
    } finally {
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      if (scrollWidth) Object.defineProperty(HTMLElement.prototype, "scrollWidth", scrollWidth);
      else delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
    }
  });

  it.each([390, 1200])("dismisses image previews by tapping the image, backdrop or Escape at width %s", (width) => {
    window.innerWidth = width;
    // Both mobile web and the shared desktop reader use this preview.
    renderReader();
    fireEvent.click(screen.getByRole("img", { name: "测试插图" }));
    const preview = screen.getByRole("dialog", { name: "图片预览" });
    expect(within(preview).queryByText("关闭")).toBeNull();
    fireEvent.click(within(preview).getByRole("img", { name: "测试插图" }));
    expect(screen.queryByRole("dialog", { name: "图片预览" })).toBeNull();
    fireEvent.click(screen.getByRole("img", { name: "测试插图" }));
    fireEvent.click(screen.getByRole("dialog", { name: "图片预览" }));
    expect(screen.queryByRole("dialog", { name: "图片预览" })).toBeNull();
    fireEvent.click(screen.getByRole("img", { name: "测试插图" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "图片预览" })).toBeNull();
  });

  it.each([390, 1200])("keeps an explicit bookshelf label at width %s", (width) => {
    window.innerWidth = width;
    renderReader();
    const label = within(screen.getByRole("button", { name: "加入书架" })).getByText("加入书架");
    expect(label.className).not.toContain("hidden");
  });

  it("shows contextual actions for selected text and copies without leaving the reader", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent(document, new Event("selectionchange"));

    const toolbar = await screen.findByRole("toolbar", { name: "选中文字工具" });
    expect(toolbar.textContent).toContain("复制");
    expect(toolbar.textContent).toContain("划线");
    expect(toolbar.textContent).toContain("写想法");
    expect(within(toolbar).getAllByRole("button").every((button) => button.classList.contains("reader-selection-action"))).toBe(true);
    expect(screen.getByRole("button", { name: "AI 解释" }).querySelector("svg")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("这是正文。"));
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
  });

  it("reports a content correction quoting the selected passage and chapter", async () => {
    renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));

    fireEvent.click(await screen.findByRole("button", { name: "内容纠错" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("这是正文。");
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
    fireEvent.change(screen.getByLabelText("问题说明"), { target: { value: "应为「这是正文！」" } });
    fireEvent.click(screen.getByRole("button", { name: "提交反馈" }));

    await waitFor(() => expect(feedbackApi.submitFeedback).toHaveBeenCalledWith({
      topic: "content_correction", message: "应为「这是正文！」", quote: "这是正文。",
      contentType: "book", contentId: "test-books:test-books:full-book", contentTitle: "测试书", section: "第一章", screen: "book_reader",
    }));
  });

  it("suppresses the reader context menu and removes actions when selection collapses", () => {
    renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    expect(fireEvent.contextMenu(paragraph)).toBe(false);
    expect(screen.getByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();
    window.getSelection()?.removeAllRanges();
    fireEvent(document, new Event("selectionchange"));
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
  });

  it("persists a selected passage and initial comment through the shared annotation API", async () => {
    annotationApi.createAnnotation.mockResolvedValue({
      id: "annotation-1",
      contentType: "book",
      contentId: "test-books:test-books:full-book",
      sectionId: "chapter-1",
      contentTitle: "测试书 · 第一章",
      contentUrl: "/book/test-books/test-books:full-book",
      authorId: "11111111-1111-4111-8111-111111111111",
      authorName: "测试读者-ABC",
      quote: "这是正文。",
      prefix: "第一章",
      suffix: "[1]这是注释。",
      startOffset: 3,
      endOffset: 8,
      createdAt: "2026-08-18T10:00:00Z",
      comments: [],
    });
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    fireEvent.click(await screen.findByRole("button", { name: "写想法" }));
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "写想法" }).querySelector("blockquote")?.textContent).toBe("这是正文。");
    expect(screen.queryByRole("button", { name: "打开听本章播放器" })).toBeNull();
    expect(window.getSelection()?.toString()).toBe("");
    fireEvent(document, new Event("selectionchange"));
    fireEvent.change(screen.getByPlaceholderText("写下此刻的想法……"), { target: { value: "值得继续讨论" } });
    expect(screen.getByRole("radio", { name: "公开" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(annotationApi.createAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ contentType: "book", sectionId: "chapter-1" }),
      expect.objectContaining({ quote: "这是正文。" }),
      "值得继续讨论",
      "public",
      "11111111-1111-4111-8111-111111111111",
    ));
    expect(await screen.findByRole("complementary", { name: "划线详情" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "写想法" })).toBeNull();
  });

  it.each([390, 1200])("hides listening controls while reader panels are open at %ipx", (width) => {
    window.innerWidth = width;
    const { container } = renderReader();
    const launcher = screen.getByRole("button", { name: "打开听本章播放器" });
    fireEvent.click(screen.getByRole("button", { name: "打开书内 AI" }));
    expect(screen.queryByRole("button", { name: "打开听本章播放器" })).toBeNull();
    expect(container.querySelector(".speech-player")?.hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "关闭书内 AI" })[0]!);
    expect(screen.getByRole("button", { name: "打开听本章播放器" })).toBe(launcher);
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    expect(screen.queryByRole("button", { name: "打开听本章播放器" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "关闭书内导航" })[0]!);
    expect(screen.getByRole("button", { name: "打开听本章播放器" })).toBe(launcher);
  });

  it.each([390, 1200])("keeps the selected quote and draft independent of browser selection at %ipx", async (width) => {
    window.innerWidth = width;
    renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(await screen.findByRole("button", { name: "写想法" }));
    const composer = screen.getByRole("dialog", { name: "写想法" });
    const input = within(composer).getByRole("textbox", { name: "想法内容" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "不应该丢失的草稿" } });
    fireEvent(document, new Event("selectionchange"));
    fireEvent.scroll(document.querySelector("[data-book-reading-surface]")!);
    fireEvent.resize(window);
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
    expect(composer.querySelector("blockquote")?.textContent).toBe("这是正文。");
    expect((input as HTMLTextAreaElement).value).toBe("不应该丢失的草稿");
    fireEvent.click(within(composer).getByRole("button", { name: "取消写想法" }));
    expect(screen.queryByRole("dialog", { name: "写想法" })).toBeNull();
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
    expect(screen.getByRole("button", { name: "打开听本章播放器" })).toBeTruthy();
    expect(annotationApi.createAnnotation).not.toHaveBeenCalled();
  });

  it("keeps the thought draft and shows save errors inside the composer", async () => {
    annotationApi.createAnnotation.mockRejectedValueOnce(new Error("暂时无法保存"));
    renderReader();
    const range = document.createRange();
    range.selectNodeContents(screen.getByText("这是正文。"));
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(await screen.findByRole("button", { name: "写想法" }));
    fireEvent.change(screen.getByRole("textbox", { name: "想法内容" }), { target: { value: "只给自己看的想法" } });
    fireEvent.click(screen.getByRole("radio", { name: "仅自己可见" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect((await screen.findByRole("alert")).textContent).toBe("暂时无法保存");
    expect((screen.getByRole("textbox", { name: "想法内容" }) as HTMLTextAreaElement).value).toBe("只给自己看的想法");
    expect(annotationApi.createAnnotation).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ quote: "这是正文。" }), "只给自己看的想法", "private", "11111111-1111-4111-8111-111111111111");
    fireEvent(screen.getByRole("dialog", { name: "写想法" }), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "写想法" })).toBeNull();
  });

  it("keeps the composer in the visible viewport when the mobile keyboard opens", async () => {
    window.innerWidth = 390;
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    vi.stubGlobal("visualViewport", viewport);
    renderReader();
    const range = document.createRange();
    range.selectNodeContents(screen.getByText("这是正文。"));
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(await screen.findByRole("button", { name: "写想法" }));
    const composer = screen.getByRole("dialog", { name: "写想法" });
    act(() => { viewport.height = 380; viewport.offsetTop = 48; viewport.dispatchEvent(new Event("resize")); });
    expect(composer.style.height).toBe("380px");
    expect(composer.style.top).toBe("48px");
    expect(composer.querySelector("blockquote")?.textContent).toBe("这是正文。");
    expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
  });

  const ownUnderline: AnnotationThread = {
      id: "annotation-underline-1",
      contentType: "book",
      contentId: "test-books:test-books:full-book",
      sectionId: "chapter-1",
      contentTitle: "测试书 · 第一章",
      contentUrl: "/book/test-books/test-books:full-book",
      authorId: "11111111-1111-4111-8111-111111111111",
      authorName: "测试读者-ABC",
      quote: "这是正文。",
      prefix: "第一章",
      suffix: "[1]这是注释。",
      startOffset: 3,
      endOffset: 8,
      createdAt: "2026-08-18T10:00:00Z",
      comments: [],
    };


  it("switches between personal and paged public notes while progress keeps the personal count", async () => {
    const privateComment = { id: "mine-comment", annotationId: ownUnderline.id, authorId: "11111111-1111-4111-8111-111111111111", authorName: "我", body: "我的私密想法", visibility: "private" as const, createdAt: ownUnderline.createdAt, parentCommentId: null, reportedByMe: false };
    annotationApi.loadMyBookAnnotations.mockResolvedValue([{ ...ownUnderline, comments: [privateComment] }]);
    const first = { ...ownUnderline, id: "public-1", quote: "公开原文一", publiclyVisible: true, comments: [{ ...privateComment, id: "public-comment", body: "他人的公开想法", authorName: "另一位读者", authorId: "other", visibility: "public" as const }] };
    annotationApi.loadPublicBookAnnotations.mockResolvedValueOnce({ notes: [first], nextCursor: "public-1" }).mockResolvedValueOnce({ notes: [{ ...first, id: "public-2", quote: "公开原文二", comments: [] }], nextCursor: null });
    renderReader();
    fireEvent.click(screen.getByRole("button", {name:"阅读笔记"}));
    await screen.findByText("我的私密想法");
    expect(annotationApi.loadPublicBookAnnotations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", {name:"公开"}));
    await screen.findByText("公开原文一");
    expect(screen.queryByText("我的私密想法")).toBeNull();
    expect(screen.getByText("另一位读者")).toBeTruthy();
    expect(annotationApi.loadPublicBookAnnotations).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"加载更多公开笔记"}));
    await screen.findByText("公开原文二");
    expect(annotationApi.loadPublicBookAnnotations.mock.lastCall?.[2]).toMatchObject({afterId:"public-1"});
    expect(screen.getByText("公开原文一")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"加载更多公开笔记"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"阅读进度"}));
    const stats=screen.getByRole("complementary",{name:"阅读进度面板"});
    expect(within(stats).getByRole("button",{name:/1.*条.*笔记/})).toBeTruthy();
  });

  it.each([false, true])("saves and deletes an underline without leaving selection feedback (located: %s)", async (located) => {
    annotationApi.createAnnotation.mockResolvedValue(ownUnderline);
    const { container, rerenderFocus } = renderReader(vi.fn(), vi.fn(), located ? { text: "这是正文。" } : undefined);
    if (located) await waitFor(() => expect(container.querySelector("mark[data-book-search-target]")).not.toBeNull());
    const paragraph = container.querySelector("#citation-target")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    fireEvent.click(await screen.findByRole("button", { name: "划线" }));

    await waitFor(() => expect(annotationApi.createAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ contentType: "book", sectionId: "chapter-1" }),
      expect.objectContaining({ quote: "这是正文。" }),
      undefined,
      "public",
      "11111111-1111-4111-8111-111111111111",
    ));
    expect(screen.queryByRole("complementary", { name: "划线详情" })).toBeNull();
    expect(screen.getByText("已划线")).toBeTruthy();
    expect(window.getSelection()?.rangeCount).toBe(0);
    expect(container.querySelector("mark[data-book-search-target]")).toBeNull();
    if (located) {
      // Rerendering the same focus request must not resurrect its pink highlight.
      rerenderFocus({ text: "这是正文。", token: 1 });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 180)); });
      expect(container.querySelector("mark[data-book-search-target]")).toBeNull();
      // A deliberate new jump to this note must still work.
      rerenderFocus({ text: "这是正文。", token: 2 });
      await waitFor(() => expect(container.querySelector("mark[data-book-search-target]")).not.toBeNull());
    }
    annotationApi.deleteMyAnnotationMark.mockResolvedValue(null);
    const mark = await screen.findByRole("button", { name: "查看这处划线，1 人划线" });
    vi.spyOn(mark, "getBoundingClientRect").mockReturnValue(new DOMRect(240, 220, 180, 30));
    fireEvent.click(mark);
    const toolbar = screen.getByRole("toolbar", { name: "划线工具" });
    const remainingSelection = document.createRange();
    remainingSelection.selectNodeContents(mark);
    window.getSelection()?.addRange(remainingSelection);
    fireEvent.click(within(toolbar).getByRole("button", { name: "删除划线" }));
    await waitFor(() => expect(container.querySelector("mark[data-content-annotation]")).toBeNull());
    expect(window.getSelection()?.rangeCount).toBe(0);
    expect(container.querySelector("mark[data-book-search-target]")).toBeNull();
    expect(container.querySelector("#citation-target")?.textContent).toBe("这是正文。");
    if (located) {
      fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
      fireEvent.click(screen.getByRole("button", { name: "滚动" }));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 180)); });
      expect(container.querySelector("mark[data-book-search-target]")).toBeNull();
    }
    expect(annotationApi.deleteMyAnnotationMark).toHaveBeenLastCalledWith("annotation-underline-1", "11111111-1111-4111-8111-111111111111");
  });

  it("preserves a live selection when a delayed focus pass runs", async () => {
    vi.useFakeTimers();
    const { container, rerenderFocus } = renderReader(vi.fn(), vi.fn(), { text: "这是正文。", token: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    const marker = container.querySelector("mark[data-book-search-target]")!;
    expect(marker).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(marker);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    rerenderFocus({ text: "这是正文。", token: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(window.getSelection()?.toString()).toBe("这是正文。");
    expect(container.querySelector("mark[data-book-search-target]")).toBe(marker);
  });

  it("keeps the selection and existing highlight when saving an underline fails", async () => {
    annotationApi.createAnnotation.mockRejectedValueOnce(new Error("保存失败，请重试"));
    const { container } = renderReader(vi.fn(), vi.fn(), { text: "这是正文。" });
    await waitFor(() => expect(container.querySelector("mark[data-book-search-target]")).not.toBeNull());
    const range = document.createRange();
    range.selectNodeContents(container.querySelector("#citation-target")!);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);
    fireEvent.click(await screen.findByRole("button", { name: "划线" }));
    await screen.findByText("保存失败，请重试");
    expect(window.getSelection()?.toString()).toBe("这是正文。");
    expect(container.querySelector("mark[data-book-search-target]")).not.toBeNull();
    expect(screen.getByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();
  });

  it.each(["这是正文。", "这是注释。"])("clears only overlapping pending focus feedback when saving before its timer (%s)", async (query) => {
    vi.useFakeTimers();
    annotationApi.createAnnotation.mockResolvedValue({ ...ownUnderline, quote: "正文", startOffset: 5, endOffset: 7 });
    const { container } = renderReader(vi.fn(), vi.fn(), { text: query });
    const text = container.querySelector("#citation-target")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 4);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole("button", { name: "划线" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(window.getSelection()?.rangeCount).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(container.querySelector("mark[data-book-search-target]")?.textContent ?? null)
      .toBe(query === "这是正文。" ? null : query);
    expect(container.querySelector("h1[data-book-jump-target]")).toBeNull();
  });

  it("offers bookshelf, annotations and AI to a signed-in reader without rollout flags", async () => {
    const { container } = renderReader();
    expect(screen.getByRole("button", { name: "加入书架" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开书内 AI" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开书内 AI" }));
    expect(screen.getByRole("note", { name: "AI 实验功能说明" }).textContent).toContain("回答可能不准确、遗漏或误解原文");
    fireEvent.click(screen.getAllByRole("button", { name: "关闭书内 AI" })[0]!);

    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    const toolbar = await screen.findByRole("toolbar", { name: "选中文字工具" });
    expect(toolbar.textContent).toContain("复制");
    expect(screen.getByRole("button", { name: "AI 解释" }).querySelector("svg")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "AI 解释" }));

    await waitFor(() => expect(ragApi.askStream).toHaveBeenCalledWith(
      expect.objectContaining({
        datasetIds: ["test-books"],
        itemIds: ["test-books:full-book"],
        manifestObjects: ["content/books/test-books/items/full-book/manifest.jox"],
        scopeMode: "selected",
        focus: expect.objectContaining({
          chapterId: "chapter-1",
          chapterTitle: "第一章",
          quote: "这是正文。",
          prefix: expect.any(String),
          suffix: expect.any(String),
        }),
      }),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    ));
  });

  it("opens the AI panel before checking the shared explanation cache", async () => {
    let finishCacheLookup: ((value: undefined) => void) | undefined;
    readerDataApi.reusableExplanation.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      finishCacheLookup = resolve;
    }));
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    fireEvent.click(await screen.findByRole("button", { name: "AI 解释" }));

    expect(screen.getByRole("complementary", { name: "书内 AI" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("正在查找已有解释");
    expect(screen.queryByRole("button", { name: "打开听本章播放器" })).toBeNull();
    expect(ragApi.askStream).not.toHaveBeenCalled();

    await act(async () => finishCacheLookup?.(undefined));
    await waitFor(() => expect(ragApi.askStream).toHaveBeenCalledTimes(1));
  });

  it("does not cancel the selection-driven AI request during the StrictMode effect check", async () => {
    const cancelStream = vi.fn();
    ragApi.askStream.mockReturnValueOnce(cancelStream);
    const { container } = renderReader(vi.fn(), vi.fn(), undefined, true);
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    fireEvent.click(await screen.findByRole("button", { name: "AI 解释" }));

    await waitFor(() => expect(ragApi.askStream).toHaveBeenCalledTimes(1));
    expect(cancelStream).not.toHaveBeenCalled();
  });

  it("stores only the first selection explanation in the shared cache", async () => {
    readerDataApi.saveExplanation.mockClear();
    const { container } = renderReader();
    const paragraph = screen.getByText("这是正文。");
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);
    fireEvent.click(await screen.findByRole("button", { name: "AI 解释" }));

    await waitFor(() => expect(ragApi.askStream).toHaveBeenCalledTimes(1));
    const firstCall = ragApi.askStream.mock.calls[0]!;
    const reference = {
      citationId: "Jfocus",
      datasetId: "test-books",
      itemId: "test-books:full-book",
      targetId: "chapter-1",
    };
    act(() => {
      (firstCall[1] as (chunk: string) => void)("首次解释[cite:Jfocus]");
      (firstCall[2] as (references: typeof reference[], conversationId: string, metadata: { provider: string; model: string }) => void)(
        [reference],
        "conv-1",
        { provider: "openai-codex", model: "gpt-test" },
      );
    });
    await waitFor(() => expect(readerDataApi.saveExplanation).toHaveBeenCalledWith(expect.objectContaining({
      chapterId: "chapter-1",
      quote: "这是正文。",
      answer: "首次解释[cite:Jfocus]",
      references: [reference],
      metadata: { provider: "openai-codex", model: "gpt-test" },
    })));

    fireEvent.change(screen.getByRole("textbox", { name: "向本书提问" }), { target: { value: "继续追问" } });
    fireEvent.click(screen.getByRole("button", { name: "提问 →" }));
    await waitFor(() => expect(ragApi.askStream).toHaveBeenCalledTimes(2));
    const followUpCall = ragApi.askStream.mock.calls[1]!;
    act(() => {
      (followUpCall[1] as (chunk: string) => void)("追问答案");
      (followUpCall[2] as (references: unknown[], conversationId: string) => void)([], "conv-1");
    });

    expect(readerDataApi.saveExplanation).toHaveBeenCalledTimes(1);
  });

  it("keeps AI visible for a signed-out reader and sends them through login", async () => {
    useAccountSessionStore.setState({ initialized: true, userId: null, displayName: null });
    annotationApi.loadAnnotationThreads.mockClear();
    renderReader();
    fireEvent.click(screen.getByRole("button", { name: "打开书内 AI" }));
    expect(screen.getByTestId("reader-location").textContent).toBe("/account?returnTo=%2Fbook%2Ftest-books%2Ftest-books%3Afull-book");
    expect(screen.queryByRole("complementary", { name: "划线详情" })).toBeNull();
    expect(annotationApi.loadAnnotationThreads).not.toHaveBeenCalled();
  });

  it("keeps selection toolbar visible on scroll and unlocks paging after copying", async () => {
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const { container } = renderReader();
      const paragraph = screen.getByText("这是正文。");
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      fireEvent(document, new Event("selectionchange"));

      expect(await screen.findByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();

      // Scrolling in scroll mode must keep the toolbar alive rather than wiping textSelection.
      fireEvent.scroll(container.querySelector("[data-book-reading-surface]")!);
      expect(screen.getByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();

      // Switch to paged mode, create a self-drawn selection via double-click, and copy:
      // highlights/handles must clear and paging must remain unlocked.
      fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
      fireEvent.click(screen.getByRole("button", { name: "翻页" }));
      const target = screen.getByText("这是正文。");
      const textNode = target.firstChild as Text;
      const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
      Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value: () => [{ left: 240, top: 220, width: 60, height: 30, right: 300, bottom: 250 }],
      });
      Object.defineProperty(document, "caretRangeFromPoint", {
        value: () => {
          const caret = document.createRange();
          caret.setStart(textNode, 0);
          caret.collapse(true);
          return caret;
        },
        configurable: true,
        writable: true,
      });
      try {
        fireEvent.mouseDown(target, { button: 0, detail: 2, clientX: 260, clientY: 235 });
        fireEvent.mouseUp(document, { button: 0, clientX: 260, clientY: 235 });
        // Browser synthesizes a click event right after mouseup; it must not dismiss the selection.
        fireEvent.click(target, { clientX: 260, clientY: 235 });
        expect(await screen.findByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();
        expect((container.querySelector("[data-self-selection-handle='start']") as HTMLElement).style.display).toBe("block");

        fireEvent.click(screen.getByRole("button", { name: "复制" }));
        await waitFor(() => expect(writeText).toHaveBeenCalled());
        expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
        expect((container.querySelector("[data-self-selection-handle='start']") as HTMLElement).style.display).toBe("none");

        // Paging button ("下一页") must still advance to the next chapter instead of locking.
        fireEvent.click(screen.getByRole("button", { name: "下一页" }));
        expect(screen.getByRole("button", { name: "上一页" })).toBeTruthy();
      } finally {
        Reflect.deleteProperty(document, "caretRangeFromPoint");
        if (originalClientRects) Object.defineProperty(Range.prototype, "getClientRects", originalClientRects);
      }
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
    }
  });

  it("resets touch toolbar guard after unmount and blocks image lightbox right after drag-selection", async () => {
    window.localStorage.setItem("jojo-reader-mode", "scroll");
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [{ left: 240, top: 220, width: 80, height: 30, right: 320, bottom: 250 }],
    });
    try {
      const { container } = renderReader();
      const target = screen.getByText("这是正文。");
      const textNode = target.firstChild as Text;
      const img = document.createElement("img");
      img.src = "https://example.com/diagram.png";
      img.alt = "示意图";
      target.appendChild(img);

      Object.defineProperty(document, "caretRangeFromPoint", {
        value: (x: number) => {
          const caret = document.createRange();
          caret.setStart(textNode, x > 260 ? textNode.data.length : 0);
          caret.collapse(true);
          return caret;
        },
        configurable: true,
        writable: true,
      });

      // Drag-select onto the inline image and let the browser synthesize a click on img:
      // it must keep the selection without opening the image preview modal.
      fireEvent.mouseDown(target, { button: 0, detail: 1, clientX: 250, clientY: 235 });
      fireEvent.mouseMove(document, { button: 0, clientX: 300, clientY: 235 });
      fireEvent.mouseUp(document, { button: 0, clientX: 300, clientY: 235 });
      fireEvent.click(img, { clientX: 300, clientY: 235 });
      expect(await screen.findByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "图片预览" })).toBeNull();

      // Tap Copy via touch (pointerdown clears & unmounts before click fires), then select again
      // and click "纠错" via mouse: mouse click must open FeedbackDialog without getting swallowed.
      const copyButton = screen.getByRole("button", { name: "复制" });
      fireEvent.pointerDown(copyButton, { pointerType: "touch" });
      await waitFor(() => {
        expect(writeText).toHaveBeenCalled();
        expect(screen.queryByRole("toolbar", { name: "选中文字工具" })).toBeNull();
      });

      await new Promise((resolve) => setTimeout(resolve, 400));
      fireEvent.mouseDown(target, { button: 0, detail: 2, clientX: 260, clientY: 235 });
      fireEvent.mouseUp(document, { button: 0, clientX: 260, clientY: 235 });
      expect(await screen.findByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();

      const correctionButton = screen.getByRole("button", { name: "内容纠错" });
      fireEvent.pointerDown(correctionButton, { pointerType: "mouse" });
      fireEvent.click(correctionButton);
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(container.querySelector("[data-self-selection-v]")).toBeTruthy();
    } finally {
      Reflect.deleteProperty(document, "caretRangeFromPoint");
      if (originalClientRects) Object.defineProperty(Range.prototype, "getClientRects", originalClientRects);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
    }
  });

  it.each([
    { name: "iPad mini 6/7 portrait", width: 744, height: 1133, expectedColumns: "1", defaultMode: "scroll" },
    { name: "iPad mini 5 portrait", width: 768, height: 1024, expectedColumns: "1", defaultMode: "scroll" },
    { name: "iPad Pro 12.9 portrait", width: 1024, height: 1366, expectedColumns: "1", defaultMode: "paged" },
    { name: "iPad mini 5 landscape", width: 1024, height: 768, expectedColumns: "2", defaultMode: "paged" },
    { name: "iPad mini 6/7 landscape", width: 1133, height: 744, expectedColumns: "2", defaultMode: "paged" },
  ])("uses touch reader layout with full-bleed paper on $name ($width×$height)", ({ width, height, expectedColumns, defaultMode }) => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(pointer: coarse)" })));
    window.innerWidth = width;
    window.innerHeight = height;
    const { container } = renderReader();
    const root = container.querySelector<HTMLElement>(".book-reader-root")!;
    const toolbar = screen.getByRole("navigation", { name: "阅读工具" });
    const launcher = screen.getByRole("button", { name: "打开听本章播放器" });

    expect(root.getAttribute("data-reader-touch")).toBe("true");
    expect(toolbar.className).toContain("book-mobile-toolbar");
    expect(toolbar.hasAttribute("data-reader-mobile-toolbar")).toBe(true);
    expect(within(toolbar).getAllByRole("button")).toHaveLength(5);
    expect(toolbar.contains(launcher)).toBe(false);
    expect(launcher.closest(".speech-player")?.classList.contains("is-above-toolbar")).toBe(true);
    expect(screen.queryByRole("button", { name: "下载整本 EPUB" })).toBeNull();
    expect(screen.queryByRole("button", { name: "上一页" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();

    const article = container.querySelector("article")!;
    expect(article.className).not.toContain("md:border");
    expect(article.className).not.toContain("md:px-20");
    expect(article.className).not.toContain("md:px-16");

    if (defaultMode === "paged") {
      const flow = container.querySelector<HTMLElement>("[data-book-page-flow]")!;
      expect(flow.style.columnCount).toBe(expectedColumns);
      expect(flow.style.columnGap).toBe(expectedColumns === "2" ? "64px" : "48px");
    } else {
      expect(container.querySelector(".book-scroll-surface")).not.toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    const sheet = screen.getByRole("complementary", { name: "目录面板" });
    expect(sheet.className).toContain("book-navigation-sheet--mobile");
    expect(within(sheet).getByRole("button", { name: "调整书内导航高度" })).toBeTruthy();
  });

  it("switches paged columns on iPad mini rotation while preserving touch gestures and toolbar", () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(pointer: coarse)" })));
    window.localStorage.setItem("jojo-reader-mode", "paged");
    window.innerWidth = 744;
    window.innerHeight = 1133;
    const onChapterChange = vi.fn();
    const { container } = renderReader(onChapterChange);

    expect(container.querySelector<HTMLElement>("[data-book-page-flow]")?.style.columnCount).toBe("1");

    window.innerWidth = 1133;
    window.innerHeight = 744;
    fireEvent(window, new Event("resize"));

    const flow = container.querySelector<HTMLElement>("[data-book-page-flow]")!;
    expect(flow.style.columnCount).toBe("2");
    expect(screen.getByRole("navigation", { name: "阅读工具" }).className).toContain("book-mobile-toolbar");

    const paragraph = screen.getByText("这是正文。");
    fireEvent.click(paragraph, { clientX: 566, detail: 1 });
    expect(screen.queryByRole("navigation", { name: "阅读工具" })).toBeNull();
    fireEvent.click(paragraph, { clientX: 566, detail: 1 });
    expect(screen.getByRole("navigation", { name: "阅读工具" })).toBeTruthy();
    fireEvent.click(paragraph, { clientX: 1050, detail: 1 });
    expect(onChapterChange).toHaveBeenCalledWith("chapter-2");
  });

  it("recognizes iPadOS desktop-mode user agent as a touch tablet even when pointer media query does not match", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
    Object.defineProperty(window.navigator, "maxTouchPoints", { configurable: true, value: 5 });
    window.innerWidth = 1133;
    window.innerHeight = 744;

    const { container } = renderReader();
    expect(container.querySelector<HTMLElement>(".book-reader-root")?.getAttribute("data-reader-touch")).toBe("true");
    expect(screen.getByRole("navigation", { name: "阅读工具" }).className).toContain("book-mobile-toolbar");
    expect(container.querySelector<HTMLElement>("[data-book-page-flow]")?.style.columnCount).toBe("2");
  });

  it("keeps desktop layout on touchscreen laptops with a fine primary pointer", () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(pointer: fine)" })));
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    Object.defineProperty(window.navigator, "maxTouchPoints", { configurable: true, value: 10 });
    window.innerWidth = 1440;
    window.innerHeight = 900;

    const { container } = renderReader();
    expect(container.querySelector<HTMLElement>(".book-reader-root")?.hasAttribute("data-reader-touch")).toBe(false);
    expect(screen.getByRole("navigation", { name: "阅读工具" }).className).toContain("book-desktop-toolbar");
    expect(screen.getByRole("button", { name: "下一页" })).toBeTruthy();
  });

  it("reserves bottom toolbar clearance for selection actions on wide touch tablets", async () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(pointer: coarse)" })));
    window.innerWidth = 1133;
    window.innerHeight = 744;
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 240, right: 420, top: 80, bottom: 640, width: 180, height: 560, x: 240, y: 80, toJSON: () => ({}) }),
    });
    const { container } = renderReader();
    const range = document.createRange();
    range.selectNodeContents(container.querySelector("#citation-target")!);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.pointerUp(container.querySelector("[data-book-page-flow]")!);

    const toolbar = await screen.findByRole("toolbar", { name: "选中文字工具" });
    const popover = toolbar.closest<HTMLElement>(".book-selection-tools")!;
    expect(Number.parseFloat(popover.style.top) + 64).toBeLessThanOrEqual(744 - 64);
  });

  it("keeps mobile navigation wrappers un-scrolled when centering the active TOC item", async () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(pointer: coarse)" })));
    window.innerWidth = 768;
    window.innerHeight = 1024;
    renderReader(vi.fn(), vi.fn(), undefined, false, "chapter-2");
    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));

    const sheet = screen.getByRole("complementary", { name: "目录面板" });
    const clip = sheet.closest<HTMLElement>(".book-navigation-sheet-clip")!;
    const content = sheet.querySelector<HTMLElement>(".book-navigation-content")!;
    const scrollIntoView = vi.mocked(HTMLElement.prototype.scrollIntoView);
    scrollIntoView.mockImplementationOnce(() => {
      clip.scrollTop = 120;
      content.scrollTop = 40;
    });

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" }));
    expect(clip.scrollTop).toBe(0);
    expect(content.scrollTop).toBe(0);
  });

  it("defaults iPad landscape to two-column paged mode even after a portrait visit unless scroll was chosen", () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query === "(pointer: coarse)" })));
    window.innerWidth = 744;
    window.innerHeight = 1133;
    const portrait = renderReader();
    expect(portrait.container.querySelector(".book-scroll-surface")).toBeTruthy();
    expect(window.localStorage.getItem("jojo-reader-mode")).toBeNull();

    // Rotating to landscape without an explicit choice switches to two-column paged mode.
    window.innerWidth = 1133;
    window.innerHeight = 744;
    fireEvent(window, new Event("resize"));
    expect(portrait.container.querySelector<HTMLElement>("[data-book-page-flow]")?.style.columnCount).toBe("2");
    portrait.unmount();

    // Reopening in landscape after a portrait visit also starts in two-column paged mode.
    const landscape = renderReader();
    expect(landscape.container.querySelector<HTMLElement>("[data-book-page-flow]")?.style.columnCount).toBe("2");
    expect(landscape.container.querySelector("article > [aria-hidden='true']")).toBeNull();

    // Explicitly switching to scroll renders single-column scrolling and persists across rotation.
    fireEvent.click(screen.getByRole("button", { name: "文字设置" }));
    fireEvent.click(screen.getByRole("button", { name: "滚动" }));
    expect(window.localStorage.getItem("jojo-reader-mode")).toBe("scroll");
    expect(landscape.container.querySelector(".book-scroll-surface")).toBeTruthy();
    expect(landscape.container.querySelector("[data-book-page-flow]")).toBeNull();
  });

  it("renders desktop two-column spreads without a center spine shadow", () => {
    window.innerWidth = 1280;
    window.innerHeight = 800;
    const { container } = renderReader();
    expect(container.querySelector<HTMLElement>("[data-book-page-flow]")?.style.columnCount).toBe("2");
    expect(container.querySelector("article > [aria-hidden='true']")).toBeNull();
  });

  it("selects from paper margins outside glyphs and copies on Ctrl+C or desktop menu request", async () => {
    window.innerWidth = 1280;
    window.innerHeight = 800;
    const writeClipboardText = vi.fn().mockResolvedValue(true);
    let onCopyRequested: (() => void) | undefined;
    const originalJojoDesktop = (window as { jojoDesktop?: unknown }).jojoDesktop;
    Object.defineProperty(window, "jojoDesktop", {
      configurable: true,
      value: {
        onCopyRequested: (cb: () => void) => {
          onCopyRequested = cb;
          return () => { onCopyRequested = undefined; };
        },
        writeClipboardText,
      },
    });
    const originalClientRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    const originalBoundingRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [{ left: 240, top: 220, width: 90, height: 30, right: 330, bottom: 250 }],
    });
    try {
      const { container } = renderReader();
      const article = container.querySelector("article")!;
      const target = screen.getByText("这是正文。");
      const textNode = target.firstChild as Text;
      Object.defineProperty(Range.prototype, "getBoundingClientRect", {
        configurable: true,
        value(this: Range) {
          if (this.startContainer === textNode && this.endOffset - this.startOffset === 1) {
            const left = 240 + this.startOffset * 18;
            return { left, top: 220, right: left + 18, bottom: 250, width: 18, height: 30, x: left, y: 220, toJSON: () => ({}) };
          }
          return { left: 240, right: 330, top: 220, bottom: 250, width: 90, height: 30, x: 240, y: 220, toJSON: () => ({}) };
        },
      });
      Object.defineProperty(document, "caretRangeFromPoint", {
        configurable: true,
        writable: true,
        value: (x: number) => {
          const caret = document.createRange();
          const offset = Math.max(0, Math.min(textNode.data.length, Math.floor((x - 240) / 18)));
          caret.setStart(textNode, offset);
          caret.collapse(true);
          return caret;
        },
      });

      // Drag starting on <article> padding 40px left of the first character selects cleanly.
      fireEvent.mouseDown(article, { button: 0, detail: 1, clientX: 200, clientY: 235 });
      fireEvent.mouseMove(document, { button: 0, clientX: 330, clientY: 235 });
      fireEvent.mouseUp(document, { button: 0, clientX: 330, clientY: 235 });

      expect(await screen.findByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();

      // Copy event (Ctrl+C in Chromium/Electron) writes the selected prose without dismissing.
      const setData = vi.fn();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
      Object.defineProperty(copyEvent, "clipboardData", { value: { setData } });
      document.dispatchEvent(copyEvent);
      expect(setData).toHaveBeenCalledWith("text/plain", "这是正文。");
      expect(screen.getByRole("toolbar", { name: "选中文字工具" })).toBeTruthy();

      // Desktop menu / macOS Cmd+C bridge copies via Electron main clipboard IPC.
      onCopyRequested?.();
      expect(writeClipboardText).toHaveBeenCalledWith("这是正文。");
    } finally {
      Reflect.deleteProperty(document, "caretRangeFromPoint");
      if (originalClientRects) Object.defineProperty(Range.prototype, "getClientRects", originalClientRects);
      if (originalBoundingRect) Object.defineProperty(Range.prototype, "getBoundingClientRect", originalBoundingRect);
      if (originalJojoDesktop === undefined) Reflect.deleteProperty(window, "jojoDesktop");
      else Object.defineProperty(window, "jojoDesktop", { configurable: true, value: originalJojoDesktop });
    }
  });
});
