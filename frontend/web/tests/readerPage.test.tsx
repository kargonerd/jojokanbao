import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderPage } from "../src/archive/pages/ReaderPage";
import type { PublicationName } from "../src/archive/publications";
import { useRecentReadingStore } from "../src/library/recentReadingStore";

function deliveredPdf(name: string, issue: string) {
  if (!issue) return { url: "", protectedPdf: true, joxObjectKey: undefined };
  const day = issue.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const path = issue.length === 8 ? `${issue.slice(0, 4)}/${issue.slice(4, 6)}/${day}` : `${issue.slice(0, 4)}/${issue}`;
  const joxObjectKey = `content/newspapers/${name}/items/${path}/assets/issue.pdf.jox`;
  return { url: `https://blacknews.jojokanbao.cn/${joxObjectKey}?v=hash`, protectedPdf: true, joxObjectKey };
}

vi.mock("../src/archive/useArchivePdf", () => ({
  useArchivePdf: (name: string, issue: string) => {
    const pdf = deliveredPdf(name, issue);
    return { source: issue ? { url: pdf.url, objectKey: pdf.joxObjectKey } : null, loading: false, error: null };
  },
}));

// 期次/日历选项改为 Delivery 数据推导；测试固定为各报刊的既有可用数据。
vi.mock("../src/archive/useArchiveIssueOptions", () => {
  const yearSeqMapFromItemKeys = (itemKeys: string[]) => {
    const map: Record<string, number[]> = {};
    for (const itemKey of itemKeys) {
      if (!/^\d{6}$/.test(itemKey)) continue;
      (map[itemKey.slice(0, 4)] ??= []).push(Number(itemKey.slice(4)));
    }
    for (const seqs of Object.values(map)) seqs.sort((a, b) => a - b);
    return map;
  };
  const magazines: Record<string, { years: string[]; yearSeqMap: Record<string, number[]> }> = {
    hq: {
      years: ["1964", "1965"],
      yearSeqMap: {
        "1964": [...Array.from({ length: 24 }, (_, index) => index + 1), 91, 92],
        "1965": [...Array.from({ length: 13 }, (_, index) => index + 1), 91],
      },
    },
    rmhb: { years: ["1972"], yearSeqMap: { "1972": Array.from({ length: 12 }, (_, index) => index + 1) } },
    sjzs: { years: ["1965"], yearSeqMap: { "1965": Array.from({ length: 24 }, (_, index) => index + 1) } },
  };
  // 人民日报日历：1946-06-28..30 缺档（与真实发布的日历一致）。
  const rmrbCalendar = {
    format: "adaptive-calendar/1",
    startDate: "1946-05-15",
    endDate: "2026-10-01",
    default: "available",
    years: { "1946": { exclude: { ranges: [["06-28", "06-30"]] } } },
  };
  return {
    yearSeqMapFromItemKeys,
    useArchiveIssueOptions: (publication: string | null) => {
      if (publication && publication in magazines) {
        return { ...magazines[publication], pdfCalendar: null, loading: false, error: null, retry: () => {} };
      }
      if (publication === "rmrb") {
        return { yearSeqMap: {}, years: [], pdfCalendar: rmrbCalendar, loading: false, error: null, retry: () => {} };
      }
      return { yearSeqMap: {}, years: [], pdfCalendar: null, loading: false, error: null, retry: () => {} };
    },
  };
});

const pdfMocks = vi.hoisted(() => ({
  fetchPdfDownloadBytes: vi.fn(),
  usePdfDocument: vi.fn(),
  viewerProps: [] as Array<Record<string, unknown>>,
}));

const pdfDownloadBridgeMocks = vi.hoisted(() => ({
  isNativeReader: vi.fn(() => false),
  postPdfDownloadToNative: vi.fn(async () => undefined),
}));

vi.mock("../src/archive/pdfDownloadBridge", () => pdfDownloadBridgeMocks);

vi.mock("@jojo/pdf-viewer", async () => ({
  ...await import("../../packages/pdf-viewer/src/outline"),
  fetchPdfDownloadBytes: pdfMocks.fetchPdfDownloadBytes,
  usePdfDocument: pdfMocks.usePdfDocument,
  PdfViewer: (props: Record<string, unknown>) => {
    pdfMocks.viewerProps.push(props);
    const document = props.document as { numPages?: number } | null;
    return (
      <div data-testid="pdf-viewer">
        {Array.from({ length: document?.numPages ?? 0 }, (_, index) => (
          <div id={`page-${index + 1}`} key={index + 1} />
        ))}
        <button type="button" onClick={() => (props.onPageChange as (page: number) => void)(5)}>
          模拟看到第5页
        </button>
        <button type="button" onClick={() => (props.onZoomChange as (zoom: number) => void)(2.75)}>
          模拟缩放
        </button>
        <button type="button" onClick={() => {
          (props.onZoomChange as (zoom: number) => void)(1);
          (props.onZoomEnabledChange as (enabled: boolean) => void)(false);
        }}>
          模拟缩回适配
        </button>
        <button type="button" onClick={() => (props.onPageRendered as (page: number) => void)(props.initialPage as number)}>
          模拟初始页渲染完成
        </button>
        <button type="button" onClick={() => (props.onPageError as (page: number, error: Error) => void)(props.initialPage as number, new Error("render failed"))}>
          模拟初始页加载失败
        </button>
      </div>
    );
  },
}));

const readyDocument = {
  numPages: 6,
  getOutline: vi.fn(),
  getDestination: vi.fn(),
  getPageIndex: vi.fn(),
  getPage: vi.fn(),
};

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.hash}</output>;
}

function HistoryBackProbe() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>模拟返回上页</button>;
}

function renderReader(
  path: string,
  { type = "newspaper", name = "rmrb", from }: {
    type?: "newspaper" | "magazine";
    name?: PublicationName;
    from?: string;
  } = {},
) {
  window.history.replaceState({}, "", path);
  const route = `/${name}/:id`;
  const initialEntries = from ? [from, path] : [path];
  return render(
    <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
      <Routes>
        <Route path={route} element={<ReaderPage type={type} name={name} />} />
        <Route path={`/archive${route}`} element={<ReaderPage type={type} name={name} />} />
        <Route path="/library" element={null} />
      </Routes>
      <LocationProbe />
      <HistoryBackProbe />
    </MemoryRouter>,
  );
}

function latestViewerProps() {
  const props = pdfMocks.viewerProps.at(-1);
  if (!props) throw new Error("PdfViewer was not rendered");
  return props;
}

function setPdfState(overrides: Record<string, unknown> = {}) {
  pdfMocks.usePdfDocument.mockReturnValue({
    document: readyDocument,
    numPages: 6,
    loading: false,
    error: null,
    ...overrides,
  });
}

beforeEach(() => {
  window.localStorage.clear();
  useRecentReadingStore.setState({ items: [] });
  pdfMocks.fetchPdfDownloadBytes.mockReset();
  pdfMocks.usePdfDocument.mockReset();
  pdfMocks.viewerProps.length = 0;
  pdfDownloadBridgeMocks.isNativeReader.mockReturnValue(false);
  pdfDownloadBridgeMocks.postPdfDownloadToNative.mockReset().mockResolvedValue(undefined);
  setPdfState();
  readyDocument.getOutline.mockReset().mockResolvedValue([]);
  readyDocument.getDestination.mockReset().mockResolvedValue(null);
  readyDocument.getPageIndex.mockReset().mockResolvedValue(0);
  readyDocument.getPage.mockReset().mockResolvedValue({
    getViewport: () => ({
      width: 1_000,
      height: 1_000,
      rotation: 0,
      convertToViewportPoint: (x: number, y: number) => [x, 1_000 - y],
    }),
  });
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:archive-pdf"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ReaderPage document states", () => {
  it("derives a newspaper URL from the route and renders document metadata", () => {
    renderReader("/rmrb/19761009");

    expect(pdfMocks.usePdfDocument).toHaveBeenCalledWith(deliveredPdf("rmrb", "19761009"));
    expect(document.querySelector<HTMLElement>("[data-reader-scroll-container]")!.style.scrollPaddingTop).toBe("77px");
    expect(screen.getByText("人民日报 - 19761009")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1976年10月09日" })).toBeTruthy();
    expect(screen.getByText("1 / 6")).toBeTruthy();
    expect(screen.getByLabelText("第 1 页，共 6 页")).toBeTruthy();
    expect(document.title).toBe("人民日报 19761009 - JOJO看报");
    expect(latestViewerProps()).toMatchObject({
      document: readyDocument,
      quality: 3,
      zoom: 1.5,
      zoomEnabled: false,
      initialPage: 1,
      enableTextLayer: true,
    });
    expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      id: "periodical:rmrb:19761009",
      title: "人民日报",
      subtitle: "1976 年 10 月 9 日",
      href: "/archive/rmrb/19761009",
    });
  });

  it("does not construct or download a PDF for an invalid route id", () => {
    setPdfState({ document: null, numPages: 0 });
    renderReader("/rmrb/not-a-date");

    expect(pdfMocks.usePdfDocument).toHaveBeenCalledWith(deliveredPdf("rmrb", ""));
    expect(screen.queryByTestId("pdf-viewer")).toBeNull();
    expect(screen.queryByRole("button", { name: "下载 PDF" })).toBeNull();
    expect(screen.getByRole("button", { name: "选择日期" })).toBeTruthy();
    expect(screen.getByText("阅读链接无效")).toBeTruthy();
    expect(screen.getByText("链接中的日期或期数格式不正确。")).toBeTruthy();
  });

  it("rejects impossible dates and unavailable magazine issues without a PDF request", () => {
    setPdfState({ document: null, numPages: 0 });
    const invalidDate = renderReader("/rmrb/19760231");
    expect(pdfMocks.usePdfDocument).toHaveBeenLastCalledWith(deliveredPdf("rmrb", ""));
    expect(screen.getByText("链接中的日期不是有效日期。")).toBeTruthy();
    invalidDate.unmount();

    renderReader("/hq/196499", { type: "magazine", name: "hq" });
    expect(pdfMocks.usePdfDocument).toHaveBeenLastCalledWith(deliveredPdf("rmrb", ""));
    expect(screen.getByText("该年份没有对应的杂志期数。")).toBeTruthy();
  });

  it("shows the loading overlay without rendering the viewer", () => {
    setPdfState({ document: null, numPages: 0, loading: true });
    renderReader("/rmrb/19761009");

    expect(screen.getByText("正在加载 PDF 文档")).toBeTruthy();
    expect(screen.queryByTestId("pdf-viewer")).toBeNull();
  });

  it("keeps one fullscreen loading overlay until the initial canvas renders", () => {
    renderReader("/rmrb/19761009");

    const pageLoadingText = screen.getByText("正在加载第 1 页");
    expect(pageLoadingText.closest(".fixed")).toBeTruthy();
    expect(screen.getAllByText(/正在加载/)).toHaveLength(1);
    expect(latestViewerProps().suppressPageLoading).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "模拟初始页渲染完成" }));
    expect(screen.queryByText("正在加载第 1 页")).toBeNull();
    expect(latestViewerProps().suppressPageLoading).toBe(false);
  });

  it("reveals the page error instead of leaving the initial loading overlay stuck", () => {
    renderReader("/rmrb/19761009");
    expect(screen.getByText("正在加载第 1 页")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "模拟初始页加载失败" }));
    expect(screen.queryByText("正在加载第 1 页")).toBeNull();
  });

  it("shows the PDF error detail instead of the generic message alone", () => {
    setPdfState({ document: null, numPages: 0, error: "Range response has an invalid Content-Range header" });
    renderReader("/rmrb/19761009");

    expect(screen.getByText("没有当天文档或数据缺失")).toBeTruthy();
    expect(screen.getByText("Range response has an invalid Content-Range header")).toBeTruthy();
  });

  it("shows the access-restricted copy for a blocked response", () => {
    setPdfState({ document: null, numPages: 0, error: "Jox object returned HTTP 567: catalog.jox" });
    renderReader("/rmrb/19761009");

    expect(screen.getByText("访问已被限制")).toBeTruthy();
    expect(screen.getByText("检测到当前网络存在异常访问行为，已限制访问")).toBeTruthy();
    expect(screen.queryByText(/Jox object returned/)).toBeNull();
  });

  it("uses a valid hash as the initial page and ignores an out-of-range hash", () => {
    const first = renderReader("/rmrb/19761009#page-4");
    expect(latestViewerProps().initialPage).toBe(4);
    first.unmount();

    pdfMocks.viewerProps.length = 0;
    renderReader("/rmrb/19761009#page-99");
    expect(latestViewerProps().initialPage).toBe(1);
  });

  it("reopens the saved page when the link has no hash", () => {
    useRecentReadingStore.setState({ items: [{
      id: "periodical:rmrb:19761009", kind: "periodical", publicationId: "rmrb",
      title: "人民日报", subtitle: "1976 年 10 月 9 日 · 第 4 页",
      href: "/archive/rmrb/19761009#page-4", progress: 0, updatedAt: 1, totalPages: 6,
    }] });
    renderReader("/rmrb/19761009");
    expect(latestViewerProps().initialPage).toBe(4);
    expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      href: "/archive/rmrb/19761009#page-4",
    });
  });

  it("remembers the last newspaper page without treating an issue as completable", () => {
    renderReader("/rmrb/19761009#page-4");

    expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      subtitle: "1976 年 10 月 9 日 · 第 4 页",
      href: "/archive/rmrb/19761009#page-4",
      progress: 0,
    });
  });
});

describe("ReaderPage newspaper navigation", () => {
  it("changes to an enabled date and requests only the new route PDF", async () => {
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.click(screen.getByRole("button", { name: "8" }));

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/archive/rmrb/19761008"));
    expect(pdfMocks.usePdfDocument).toHaveBeenLastCalledWith(deliveredPdf("rmrb", "19761008"));
  });

  it("returns to the page before the reader after changing dates", async () => {
    renderReader("/archive/rmrb/19761009", { from: "/library" });

    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.click(screen.getByRole("button", { name: "8" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/archive/rmrb/19761008"));

    fireEvent.click(screen.getByRole("button", { name: "模拟返回上页" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/library"));
  });

  it("prevents selecting a publication date known to be missing", () => {
    renderReader("/rmrb/19460627");
    fireEvent.click(screen.getByRole("button", { name: "1946年06月27日" }));

    expect((screen.getByRole("button", { name: "28日，暂无该期" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "29日，暂无该期" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "30日，暂无该期" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("标记日期：暂无该期")).toBeTruthy();
  });
});

describe("ReaderPage magazine navigation", () => {
  it("shows all issues, marks the current one, and navigates to a supplement", async () => {
    renderReader("/hq/196419", { type: "magazine", name: "hq" });

    expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      id: "periodical:hq:196419",
      title: "红旗",
      subtitle: "1964 年第 19 期",
      href: "/archive/hq/196419",
    });

    const trigger = screen.getByRole("button", { name: "第19期" });
    fireEvent.click(trigger);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(26);
    expect(screen.getByRole("option", { name: "第19期" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("option", { name: "增刊1" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/archive/hq/196491"));
    expect(pdfMocks.usePdfDocument).toHaveBeenLastCalledWith(deliveredPdf("hq", "196491"));
  });

  it("closes the issue list with Escape and an outside click", () => {
    renderReader("/hq/196419", { type: "magazine", name: "hq" });
    const trigger = screen.getByRole("button", { name: "第19期" });

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "期数" })).toBeNull();

    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("listbox", { name: "期数" })).toBeNull();
  });

  it("keeps wheel scrolling inside the issue dropdown", () => {
    renderReader("/hq/196419", { type: "magazine", name: "hq" });
    fireEvent.click(screen.getByRole("button", { name: "第19期" }));

    const listbox = screen.getByRole("listbox", { name: "期数" });
    const panel = listbox.parentElement!;
    const reader = document.querySelector<HTMLElement>("[data-reader-scroll-container]")!;
    const readerWheel = vi.fn();
    reader.addEventListener("wheel", readerWheel);
    Object.defineProperties(listbox, {
      clientHeight: { configurable: true, value: 256 },
      scrollHeight: { configurable: true, value: 600 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });

    const scrollEvent = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    panel.dispatchEvent(scrollEvent);
    expect(scrollEvent.defaultPrevented).toBe(true);
    expect(readerWheel).not.toHaveBeenCalled();
    expect(listbox.scrollTop).toBe(120);

    const boundaryEvent = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 600 });
    panel.dispatchEvent(boundaryEvent);
    expect(listbox.scrollTop).toBe(344);
    expect(listbox.className).toContain("overscroll-y-contain");
  });

  it("selects the first available issue when changing magazine year", async () => {
    renderReader("/hq/196419", { type: "magazine", name: "hq", from: "/library" });

    fireEvent.click(screen.getByRole("button", { name: "1964年" }));
    fireEvent.click(screen.getByRole("button", { name: "1965" }));

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/archive/hq/196501"));
    fireEvent.click(screen.getByRole("button", { name: "模拟返回上页" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/library"));
  });
});

describe("ReaderPage toolbar interactions", () => {
  it("shows report bookmarks under normalized edition entries and jumps to a report destination", async () => {
    readyDocument.getOutline.mockResolvedValue([
      {
        title: "《人民日报》1976年10月09日",
        dest: null,
        items: [
          {
            title: "第03版：国内新闻",
            dest: [{ num: 22, gen: 0 }, { name: "FitH" }, 800],
            items: [
              {
                title: "一篇文章标题",
                dest: [{ num: 22, gen: 0 }, { name: "FitH" }, 700],
                items: [],
              },
            ],
          },
        ],
      },
      { title: "yw4bb05b", dest: [{ num: 23, gen: 0 }, { name: "Fit" }], items: [] },
    ]);
    readyDocument.getPageIndex.mockResolvedValue(2);
    renderReader("/rmrb/19761009");

    const outlineButton = await screen.findByRole("button", { name: "目录" });
    fireEvent.click(outlineButton);
    expect(screen.getByRole("dialog", { name: "PDF 目录" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "第三版（国内新闻）" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "一篇文章标题" })).toBeTruthy();
    expect(screen.queryByText("yw4bb05b")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "收起第三版（国内新闻）" }));
    expect(screen.queryByRole("button", { name: "一篇文章标题" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开第三版（国内新闻）" }));

    fireEvent.click(screen.getByRole("button", { name: "一篇文章标题" }));
    await waitFor(() => expect(window.location.hash).toBe("#page-3"));
    expect(readyDocument.getPageIndex).toHaveBeenCalledWith({ num: 22, gen: 0 });
    expect(readyDocument.getPage).toHaveBeenCalledWith(3);
    expect(screen.queryByRole("dialog", { name: "PDF 目录" })).toBeNull();
  });

  it("does not read or show outlines outside the audited years", async () => {
    readyDocument.getOutline.mockResolvedValue([
      { title: "第一版（要闻）", dest: [{ num: 1, gen: 0 }, { name: "Fit" }], items: [] },
    ]);
    renderReader("/rmrb/20101105");

    await waitFor(() => expect(screen.getByTestId("pdf-viewer")).toBeTruthy());
    expect(readyDocument.getOutline).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "目录" })).toBeNull();
  });

  it("hides production-code bookmarks even in a supported year", async () => {
    readyDocument.getOutline.mockResolvedValue([
      { title: "yw1bb05b", dest: [{ num: 1, gen: 0 }, { name: "Fit" }], items: [] },
    ]);
    renderReader("/rmrb/19761009");

    await waitFor(() => expect(readyDocument.getOutline).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "目录" })).toBeNull();
  });

  it("enables in-place zoom, accepts viewer zoom changes, and exits with Escape", () => {
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "开启区域缩放" }));
    expect(latestViewerProps().zoomEnabled).toBe(true);
    expect(screen.getByRole("button", { name: "关闭区域缩放" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "模拟缩放" }));
    expect(latestViewerProps().zoom).toBe(2.75);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(latestViewerProps().zoomEnabled).toBe(false);
    expect(screen.getByRole("button", { name: "开启区域缩放" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("restores the default zoom when reopening after a pinch returns to fit", () => {
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "开启区域缩放" }));
    fireEvent.click(screen.getByRole("button", { name: "模拟缩回适配" }));
    expect(latestViewerProps().zoom).toBe(1);
    expect(latestViewerProps().zoomEnabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "开启区域缩放" }));
    expect(latestViewerProps().zoom).toBe(1.5);
    expect(latestViewerProps().zoomEnabled).toBe(true);
  });

  it("uses clarity 3 (超清) by default for rmrb, persists manual clarity changes, and limits it to 1-3", () => {
    window.localStorage.removeItem("jojo.reader.pdfClarity");
    renderReader("/rmrb/19761009");
    expect(latestViewerProps().quality).toBe(3);
    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    const clarity = screen.getByRole("slider", { name: "清晰度" }) as HTMLInputElement;
    expect(clarity.value).toBe("3");
    expect(clarity.min).toBe("1");
    expect(clarity.max).toBe("3");
    expect(screen.getByText("超清")).toBeTruthy();
    expect(screen.queryByText(/清晰度\s*\(/)).toBeNull();
    fireEvent.change(clarity, { target: { value: "1" } });
    expect(latestViewerProps().quality).toBe(1);
    expect(screen.getByText("标准")).toBeTruthy();
    expect(window.localStorage.getItem("jojo.reader.pdfClarity")).toBe("1");
    fireEvent.change(clarity, { target: { value: "2" } });
    expect(latestViewerProps().quality).toBe(2);
    expect(screen.getByText("高清")).toBeTruthy();
    window.localStorage.removeItem("jojo.reader.pdfClarity");

    const zoom = screen.getByRole("slider", { name: "页面缩放" }) as HTMLInputElement;
    expect(zoom.step).toBe("0.25");
    fireEvent.change(zoom, { target: { value: "2.25" } });
    expect(latestViewerProps().zoom).toBe(2.25);
    expect(screen.getByText("页面缩放 (225%)")).toBeTruthy();
  });

  it("does not show the clarity control for publications without resolution control", () => {
    renderReader("/ckxx/19760910", { name: "ckxx" });
    expect(latestViewerProps().quality).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    expect(screen.queryByRole("slider", { name: "清晰度" })).toBeNull();
    expect(screen.getByRole("slider", { name: "页面缩放" })).toBeTruthy();
  });

  it("closes settings on outside click and when zoom mode is toggled", () => {
    renderReader("/rmrb/19761009");
    const settings = screen.getByRole("button", { name: "设置" });

    fireEvent.click(settings);
    expect(settings.getAttribute("aria-expanded")).toBe("true");
    fireEvent.mouseDown(document.body);
    expect(settings.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(settings);
    fireEvent.click(screen.getByRole("button", { name: "开启区域缩放" }));
    expect(settings.getAttribute("aria-expanded")).toBe("false");
  });

  it("jumps only to an in-range page and updates the shareable hash", async () => {
    renderReader("/rmrb/19761009");
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const pageInput = screen.getByRole("spinbutton") as HTMLInputElement;
    const reader = document.querySelector<HTMLElement>("[data-reader-scroll-container]")!;
    const toolbar = reader.querySelector<HTMLElement>("[data-reader-controls]")!;
    const page = document.querySelector<HTMLElement>("#page-4")!;
    Object.defineProperty(reader, "scrollTop", { configurable: true, writable: true, value: 100 });
    vi.spyOn(reader, "getBoundingClientRect").mockReturnValue({ top: 56 } as DOMRect);
    vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue({ height: 61 } as DOMRect);
    vi.spyOn(page, "getBoundingClientRect").mockReturnValue({ top: 1000 } as DOMRect);
    const scrollTo = reader.scrollTo as ReturnType<typeof vi.fn>;
    scrollTo.mockClear();

    fireEvent.change(pageInput, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "跳转" }));
    expect(window.location.hash).toBe("#page-4");
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 967 }));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    fireEvent.change(pageInput, { target: { value: "7" } });
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole("button", { name: "跳转" }));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(window.location.hash).toBe("#page-4");
  });

  it("realigns a deep-linked page after its final PDF dimensions are known", async () => {
    renderReader("/rmrb/19761009#page-5");
    const reader = document.querySelector<HTMLElement>("[data-reader-scroll-container]")!;
    const toolbar = reader.querySelector<HTMLElement>("[data-reader-controls]")!;
    const page = document.querySelector<HTMLElement>("#page-5")!;
    Object.defineProperty(reader, "scrollTop", { configurable: true, writable: true, value: 7200 });
    vi.spyOn(reader, "getBoundingClientRect").mockReturnValue({ top: 56 } as DOMRect);
    vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue({ height: 61 } as DOMRect);
    vi.spyOn(page, "getBoundingClientRect").mockReturnValue({ top: 115 } as DOMRect);
    const scrollTo = reader.scrollTo as ReturnType<typeof vi.fn>;
    scrollTo.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "模拟初始页渲染完成" }));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 7182 }));

    scrollTo.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "模拟初始页渲染完成" }));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps the toolbar, jump field, URL, and shared link synchronized with the visible page", async () => {
    renderReader("/rmrb/19761009");
    fireEvent.click(screen.getByRole("button", { name: "模拟看到第5页" }));

    expect(screen.getByText("5 / 6")).toBeTruthy();
    expect(window.location.hash).toBe("#page-5");
    expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      subtitle: "1976 年 10 月 9 日 · 第 5 页",
      href: "/archive/rmrb/19761009#page-5",
      progress: 0,
    });

    fireEvent.click(screen.getByRole("button", { name: "复制阅读链接" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("http://localhost:3000/rmrb/19761009#page-5"));

    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("5");
  });

  it("copies the complete reading URL and reports clipboard failures", async () => {
    renderReader("/rmrb/19761009#page-3");
    const share = screen.getByRole("button", { name: "复制阅读链接" });
    fireEvent.click(share);

    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("http://localhost:3000/rmrb/19761009#page-3"));
    expect(screen.getByRole("button", { name: "已复制阅读链接" })).toBeTruthy();

    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "已复制阅读链接" }));
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith("复制链接失败，请直接复制浏览器地址栏链接。"));
  });

  it("downloads restored PDF bytes with the route-derived filename", async () => {
    pdfMocks.fetchPdfDownloadBytes.mockResolvedValue({ bytes: new Uint8Array([37, 80, 68, 70]), protected: true });
    let clickedDownload: { href: string; download: string } | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function captureDownload(this: HTMLAnchorElement) {
      clickedDownload = { href: this.href, download: this.download };
    });
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "下载 PDF" }));
    await waitFor(() => expect(pdfMocks.fetchPdfDownloadBytes).toHaveBeenCalledWith(
      deliveredPdf("rmrb", "19761009").url,
      true,
      expect.objectContaining({ onDownloadProgress: expect.any(Function) }),
    ));
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: "application/pdf" }));
    expect(clickedDownload).toEqual({ href: "blob:archive-pdf", download: "rmrb-19761009.pdf" });
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:archive-pdf"));
  });

  it("hands decrypted PDF bytes to the native shell inside the mobile WebView", async () => {
    pdfDownloadBridgeMocks.isNativeReader.mockReturnValue(true);
    const bytes = new Uint8Array([37, 80, 68, 70]);
    pdfMocks.fetchPdfDownloadBytes.mockResolvedValue({ bytes, protected: true });
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "下载 PDF" }));
    await waitFor(() => expect(pdfDownloadBridgeMocks.postPdfDownloadToNative).toHaveBeenCalledWith(bytes, "rmrb-19761009.pdf"));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "下载 PDF" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("falls back to the copy-link hint when the native hand-off fails", async () => {
    pdfDownloadBridgeMocks.isNativeReader.mockReturnValue(true);
    pdfMocks.fetchPdfDownloadBytes.mockResolvedValue({ bytes: new Uint8Array([37, 80, 68, 70]), protected: true });
    pdfDownloadBridgeMocks.postPdfDownloadToNative.mockRejectedValue(new Error("文件过大，请复制链接在浏览器中打开后下载"));
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "下载 PDF" }));
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith("文件过大，请复制链接在浏览器中打开后下载"));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "下载 PDF" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("prevents duplicate downloads and surfaces a download error", async () => {
    let rejectDownload!: (error: Error) => void;
    pdfMocks.fetchPdfDownloadBytes.mockReturnValue(new Promise((_, reject) => { rejectDownload = reject; }));
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "下载 PDF" }));
    const pendingButton = screen.getByRole("button", { name: "下载中" });
    fireEvent.click(pendingButton);
    expect(pdfMocks.fetchPdfDownloadBytes).toHaveBeenCalledTimes(1);

    rejectDownload(new Error("network unavailable"));
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith("network unavailable"));
    expect((screen.getByRole("button", { name: "下载 PDF" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows download progress while protected ranges are being restored", async () => {
    let finishDownload!: (value: { bytes: Uint8Array; protected: boolean }) => void;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    pdfMocks.fetchPdfDownloadBytes.mockImplementation(
      (_url: string, _mode: string, options: { onDownloadProgress: (loaded: number, total: number) => void }) => {
        options.onDownloadProgress(21, 100);
        return new Promise((resolve) => { finishDownload = resolve; });
      },
    );
    renderReader("/rmrb/19761009");

    fireEvent.click(screen.getByRole("button", { name: "下载 PDF" }));
    expect(await screen.findByRole("button", { name: "下载中 21%" })).toBeTruthy();

    finishDownload({ bytes: new Uint8Array([37, 80, 68, 70]), protected: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "下载 PDF" })).toBeTruthy());
  });

  it("shows and operates back-to-top only after scrolling down", () => {
    renderReader("/rmrb/19761009");
    const container = document.querySelector<HTMLElement>("[data-reader-scroll-container]")!;
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();

    Object.defineProperty(container, "scrollTop", { configurable: true, writable: true, value: 500 });
    fireEvent.scroll(container);
    fireEvent.click(screen.getByRole("button", { name: "回到顶部" }));
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

    container.scrollTop = 200;
    fireEvent.scroll(container);
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
  });
});


describe("search result location", () => {
  it("waits for a matching article bookmark before enabling text location", async () => {
    let resolveDestination!: (dest: unknown[]) => void;
    readyDocument.getOutline.mockResolvedValue([{ title: "第二版", dest: null, items: [
      { title: "教 育者\n要先受教育", dest: "article", items: [] },
    ] }]);
    readyDocument.getDestination.mockReturnValue(new Promise((resolve) => { resolveDestination = resolve; }));
    renderReader("/archive/rmrb/19651212?query=教育&title=教育者要先受教育&searchPage=2#page-1");
    await waitFor(() => expect(readyDocument.getDestination).toHaveBeenCalledWith("article"));
    expect(latestViewerProps().initialPage).toBe(2);
    expect(latestViewerProps().searchTarget).toBeUndefined();
    expect(screen.getByRole("status", { name: "正在定位" })).toBeTruthy();
    await act(async () => resolveDestination([1, { name: "XYZ" }, 100, 700, null]));
    expect(latestViewerProps().searchTarget).toEqual({ page: 2, query: "", quote: "教育者要先受教育", outline: { top: .3, left: .1 } });
    expect(readyDocument.getOutline).toHaveBeenCalledTimes(1);
    act(() => (latestViewerProps().onSearchResult as (value: unknown) => void)({ status: "outline", matches: 0 }));
    expect(screen.queryByRole("status", { name: "正在定位" })).toBeNull();
    const scrollContainer = document.querySelector<HTMLElement>("[data-reader-scroll-container]")!;
    vi.mocked(scrollContainer.scrollTo).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "模拟初始页渲染完成" }));
    expect(scrollContainer.scrollTo).not.toHaveBeenCalled();
  });

  it.each(["missing", "failed", "page-only"])("falls back to complete-title text when the outline is %s", async (kind) => {
    if (kind === "failed") readyDocument.getOutline.mockRejectedValue(new Error("outline unavailable"));
    if (kind === "page-only") readyDocument.getOutline.mockResolvedValue([{ title: "第二版", dest: null, items: [
      { title: "教育者要先受教育", dest: [1, { name: "Fit" }], items: [] },
    ] }]);
    renderReader("/archive/rmrb/19651212?query=教育&title=教育者要先受教育&searchPage=2#page-2");
    await waitFor(() => expect(latestViewerProps().searchTarget).toEqual({ page: 2, query: "", quote: "教育者要先受教育" }));
  });

  it("shows only a temporary locating indicator and preserves highlighting after it disappears", async () => {
    renderReader("/archive/rmrb/19660701?query=铁路&quote=铁路通车&searchPage=3&returnTo=%2Fsearch%3Fkeyword%3D铁路%26page%3D2#page-3");
    const target = { page: 3, query: "", quote: "铁路通车" };
    await waitFor(() => expect(latestViewerProps().searchTarget).toEqual(target));
    expect(screen.getByRole("status", { name: "正在定位" }).textContent).toBe("正在定位…");
    expect(screen.queryByRole("link", { name: "返回搜索结果" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "模拟看到第5页" }));
    expect(latestViewerProps().searchTarget).toEqual(target);
    act(() => (latestViewerProps().onSearchResult as (value: unknown) => void)({ status: "found", matches: 2 }));
    expect(screen.queryByRole("status", { name: "正在定位" })).toBeNull();
    expect(screen.queryByText(/已定位/)).toBeNull();
    expect(screen.queryByRole("button", { name: "下一处" })).toBeNull();
    expect(screen.queryByRole("button", { name: "上一处" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭原文定位" })).toBeNull();
    expect(latestViewerProps().searchTarget).toEqual(target);
  });
  it.each(["outline", "no-text", "not-found", "unavailable"])("ends the loading indicator on %s without leaving a persistent banner", async (status) => {
    renderReader("/archive/rmrb/19660701?query=铁路&title=铁路通车&searchPage=3#page-3");
    await waitFor(() => expect(latestViewerProps().searchTarget).toBeTruthy());
    expect(screen.getByRole("status", { name: "正在定位" })).toBeTruthy();
    act(() => (latestViewerProps().onSearchResult as (value: unknown) => void)({ status, matches: 0 }));
    expect(screen.queryByRole("status", { name: "正在定位" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下一处" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "原文定位" })).toBeNull();
  });
  it("ends locating when the target page fails to render", () => {
    renderReader("/archive/rmrb/19660701?query=铁路&title=铁路通车&searchPage=3#page-3");
    act(() => (latestViewerProps().onPageError as (page: number, error: Error) => void)(3, new Error("render failed")));
    expect(screen.queryByRole("status", { name: "正在定位" })).toBeNull();
  });
  it("keeps the complete title without keyword navigation", async () => {
    const title = `${"铁路".repeat(100)}建设的新进展`;
    renderReader(`/archive/rmrb/19660701?query=铁路&title=${encodeURIComponent(title)}&searchPage=3#page-3`);
    await waitFor(() => expect(latestViewerProps().searchTarget).toMatchObject({ page: 3, query: "", quote: title }));
    act(() => (latestViewerProps().onSearchResult as (value: unknown) => void)({ status: "not-found", matches: 0 }));
    expect(screen.queryByRole("status", { name: "正在定位" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下一处" })).toBeNull();
    expect(screen.queryByRole("button", { name: "回到命中位置" })).toBeNull();
  });
  it("does not use a search keyword as a title when the title is missing", () => {
    renderReader("/archive/rmrb/19660701?query=铁路&title=&searchPage=3#page-3");
    expect(latestViewerProps().searchTarget).toBeUndefined();
    expect(screen.queryByRole("status", { name: "正在定位" })).toBeNull();
  });
});
