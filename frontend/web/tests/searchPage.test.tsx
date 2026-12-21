import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTENT_SEARCH_API, type JojoCatalog } from "@jojo/content";
import { SearchPage } from "../src/archive/pages/SearchPage";
import { useAccountSessionStore } from "../src/account/session";
import { loadCatalog } from "../src/rag/content";

vi.mock("axios", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

vi.mock("../src/rag/content", () => ({
  loadCatalog: vi.fn(),
}));

const searchCatalog: JojoCatalog = {
  formatVersion: "jojo-catalog/1",
  revision: 1,
  updatedAt: "2026-08-31T00:00:00Z",
  datasets: [
    {
      datasetId: "mao-selected",
      type: "book-series",
      title: "毛泽东选集",
      language: "zh-CN",
      indexObject: "books/mao-selected/index.jox",
    },
    {
      datasetId: "liu-shaoqi",
      type: "book",
      title: "刘少奇论党的建设",
      language: "zh-CN",
      indexObject: "books/liu-shaoqi/index.jox",
    },
    {
      datasetId: "draft-book",
      type: "book",
      title: "未发布书籍",
      language: "zh-CN",
      publicationStatus: "draft",
      indexObject: "books/draft-book/index.jox",
    },
    {
      datasetId: "restricted-book",
      type: "book",
      title: "登录后可见书籍",
      language: "zh-CN",
      access: "authenticated",
      indexObject: "books/restricted-book/index.jox",
    },
  ],
};

interface ResultFixture {
  title: string;
  content: string;
  date: string;
  page: number;
}

const defaultResult: ResultFixture = {
  title: "革命@highlight@历史@/highlight@文献",
  content: "第一段\n@highlight@重点内容@/highlight@",
  date: "1966-07-01",
  page: 5,
};
const highlightedTitleName = /革命\s*历史\s*文献/;

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{location.pathname}{location.search}{location.hash}</output>
      <button type="button" data-testid="navigate-second-search" onClick={() => navigate("/search?keyword=第二&sort=timeDesc")}>切换测试地址</button>
      <button type="button" data-testid="navigate-back" onClick={() => navigate(-1)}>返回测试地址</button>
    </>
  );
}

function renderSearch(path = "/search", openResultsInNewTab = true) {
  window.history.replaceState({}, "", path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/search" element={<SearchPage openResultsInNewTab={openResultsInNewTab} />} />
        <Route path="/archive/:publication/:issueId" element={<h1>原刊阅读器</h1>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

function searchResponse(results: ResultFixture[] = [defaultResult], total = results.length) {
  return Promise.resolve({ data: { data: { results: results.map(result => ({ ...result, type: "newspaper", datasetId: "rmrb", itemId: result.date.replaceAll("-", ""), source: "人民日报", metadata: {page: result.page} })), total } } });
}

function pendingSearchResponse() {
  let resolve!: (value: Awaited<ReturnType<typeof searchResponse>>) => void;
  const promise = new Promise<Awaited<ReturnType<typeof searchResponse>>>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function getLastRequestParams(): Record<string, unknown> {
  const calls = vi.mocked(axios.post).mock.calls;
  const call = calls.at(-1);
  if (!call) throw new Error("Search API was not called");
  return call[1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", undefined);
  useAccountSessionStore.setState({ initialized: true, userId: null, displayName: null });
  vi.mocked(axios.get).mockReset();
  vi.mocked(axios.post).mockReset();
  vi.mocked(loadCatalog).mockReset();
  vi.mocked(axios.post).mockImplementation(() => searchResponse());
  vi.mocked(loadCatalog).mockResolvedValue(searchCatalog);
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("SearchPage initial search", () => {
  it.each([
    { development: true, endpoint: "/search-api/content/search" },
    { development: false, endpoint: CONTENT_SEARCH_API },
  ])("selects the search endpoint for development=$development", async ({ development, endpoint }) => {
    vi.stubEnv("DEV", development);
    renderSearch("/search?keyword=刘少奇");
    const request = vi.mocked(axios.post);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0]?.[0]).toBe(endpoint);
  });

  it("uses the app canvas", () => {
    renderSearch("/search");
    const redesignedContainer = document.querySelector("[data-search-scroll-container]");
    expect(redesignedContainer?.classList.contains("app-search-page")).toBe(true);
    expect(redesignedContainer?.classList.contains("bg-paper")).toBe(false);

  });

  it("leaves the keyboard closed when opening search and ignores blank submissions", () => {
    renderSearch();
    const input = screen.getByPlaceholderText("检索报刊正文") as HTMLInputElement;

    expect(document.activeElement).not.toBe(input);
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(axios.post).not.toHaveBeenCalled();
    expect(screen.getByTestId("location").textContent).toBe("/search");
  });

  it("submits on Enter, trims the page state, and syncs the keyword to the URL", async () => {
    renderSearch();
    const input = screen.getByPlaceholderText("检索报刊正文");
    fireEvent.change(input, { target: { value: "历史" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(screen.getByRole("heading", { name: highlightedTitleName })).toBeTruthy());
    expect(getLastRequestParams()).toMatchObject({ query: "历史", page: 1, size: 10 });
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E5%8E%86%E5%8F%B2");
  });

  it("lets readers select the full-text scope before submitting without losing their draft", async () => {
    renderSearch("/search");
    expect(screen.getByRole("heading", { name: "全文检索" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "报刊" }).getAttribute("aria-selected")).toBe("true");
    const input = screen.getByRole("textbox", { name: "全文检索关键词" }) as HTMLInputElement;
    expect(input.placeholder).toBe("检索报刊正文");
    fireEvent.change(input, { target: { value: "  历史  " } });
    fireEvent.click(screen.getByRole("tab", { name: "书籍" }));

    expect(screen.getByRole("tab", { name: "书籍" }).getAttribute("aria-selected")).toBe("true");
    expect(input.placeholder).toBe("检索书籍正文");
    expect(input.value).toBe("  历史  ");
    expect(axios.post).not.toHaveBeenCalled();
    expect(screen.getByTestId("location").textContent).toBe("/search");

    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toMatchObject({
      query: "历史",
      types: ["book"],
    });
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).not.toHaveProperty("sources");
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E5%8E%86%E5%8F%B2&type=book");
  });

  it("restores all filters from the URL and requests the matching page", async () => {
    renderSearch("/search?keyword=梁祝&page=2&sort=timeDesc&startDate=19600701&endDate=19940701");

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(getLastRequestParams()).toMatchObject({
      query: "梁祝",
      page: 2,
      size: 10,
      sort: "timeDesc",
      startDate: "1960-07-01",
      endDate: "1994-07-01",
    });
    expect(screen.getByRole("combobox", { name: "排序" }).textContent).toContain("时间降序");
    expect(screen.getByRole("button", { name: "日期范围：1960-07-01 — 1994-07-01" })).toBeTruthy();
  });
});

const magazineResult = {
  type: "magazine",
  datasetId: "hq",
  itemId: "hq:196413",
  title: "历史文献",
  titleHighlights: ["<mark>历史</mark>文献"],
  highlights: ["第一段<mark>重点内容</mark>"],
  metadata: { itemTitle: "红旗 1964 年第 13 期", page: 3 },
};

describe("SearchPage archive datasets", () => {
  it("normalizes a disabled magazine deep link before issuing a request", async () => {
    renderSearch("/search?keyword=历史&dataset=hq");
    await screen.findByRole("heading", { name: highlightedTitleName });

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(getLastRequestParams()).toMatchObject({ datasetIds: ["rmrb"], types: ["newspaper"] });
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E5%8E%86%E5%8F%B2");
    const selector = screen.getByRole("combobox", { name: "选择报刊" });
    expect(selector.textContent).toContain("全部报刊");
    fireEvent.click(selector);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["全部报刊", "人民日报"]);
  });

  it("derives the request scope and keeps sorting and date filters when switching publications", async () => {
    vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
    renderSearch("/search?keyword=历史&sort=match");
    await screen.findByRole("heading", { name: highlightedTitleName });
    const allPeriodicals = { datasetIds: ["rmrb", "hq"], types: ["newspaper", "magazine"] };
    expect(getLastRequestParams()).toMatchObject(allPeriodicals);

    const selector = screen.getByRole("combobox", { name: "选择报刊" });
    fireEvent.click(selector);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["全部报刊", "人民日报", "红旗"]);
    fireEvent.click(screen.getByRole("option", { name: "红旗" }));
    const magazineScope = { datasetIds: ["hq"], types: ["magazine"] };
    expect(getLastRequestParams()).toMatchObject({ ...magazineScope, sort: "match" });
    expect(screen.getByTestId("location").textContent).toContain("dataset=hq");
    expect(screen.getByText(/《红旗》按卷期年份筛选/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    fireEvent.click(screen.getByRole("button", { name: "大跃进" }));
    fireEvent.click(screen.getByRole("combobox", { name: "排序" }));
    fireEvent.click(screen.getByRole("option", { name: "时间降序" }));
    const range = { startDate: "1958-01-01", endDate: "1960-12-31" };
    expect(getLastRequestParams()).toMatchObject({ ...magazineScope, ...range, sort: "timeDesc" });

    fireEvent.click(selector);
    fireEvent.click(screen.getByRole("option", { name: "全部报刊" }));
    expect(getLastRequestParams()).toMatchObject({ ...allPeriodicals, ...range, sort: "timeDesc" });
    expect(screen.queryByText(/《红旗》按卷期年份筛选/)).toBeNull();
    await waitFor(() => expect(screen.queryByText(/搜索中/)).toBeNull());
  });

  it.each([
    { config: " rmrb, ckxx, hq,rmrb,unknown,constructor ", datasetIds: ["rmrb", "ckxx", "hq"], types: ["newspaper", "magazine"] },
    { config: "unknown,constructor", datasetIds: ["rmrb"], types: ["newspaper"] },
  ])("validates and deduplicates configured publication IDs and types ($config)", async ({ config, datasetIds, types }) => {
    vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", config);
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: highlightedTitleName });
    expect(getLastRequestParams()).toMatchObject({ datasetIds, types });
  });

  it.each([
    { metadata: magazineResult.metadata, issueLabel: "红旗 1964 年第 13 期", hash: "#page-3" },
    { metadata: {}, issueLabel: "1964 年第 13 期", hash: "" },
    { metadata: { page: 1.5 }, issueLabel: "1964 年第 13 期", hash: "" },
  ])("opens a dateless magazine result at its issue and verified page ($hash)", async ({ metadata, issueLabel, hash }) => {
    vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
    vi.mocked(axios.post).mockResolvedValue({ data: { data: { total: 1, results: [{ ...magazineResult, metadata }] } } });
    renderSearch("/search?keyword=历史&dataset=hq", false);

    const link = await screen.findByRole("link", { name: /历史\s*文献/ });
    expect(link.querySelector(".search-highlight")?.textContent).toBe("历史");
    expect(screen.getByText("重点内容").classList.contains("search-highlight")).toBe(true);
    expect(screen.getByText(issueLabel)).toBeTruthy();
    expect(Boolean(screen.queryByText("第 3 页"))).toBe(Boolean(hash));
    const href = new URL(link.getAttribute("href")!, "https://reader.test");
    expect(href.searchParams.get("query")).toBe("历史");
    expect(href.searchParams.get("title")).toBe("历史文献");
    expect(href.searchParams.get("returnTo")).toBe("/search?keyword=历史&dataset=hq");

    fireEvent.click(link);
    expect(screen.getByRole("heading", { name: "原刊阅读器" })).toBeTruthy();
    const location = new URL(screen.getByTestId("location").textContent!, "https://reader.test");
    expect(location.pathname + location.hash).toBe(`/archive/hq/196413${hash}`);
  });

  it.each(["hq:1964-13", "rmrb:196413", "hq:19640101", "hq:extra:196413"])(
    "rejects a malformed magazine item ID (%s)",
    async (itemId) => {
      vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
      vi.mocked(axios.post).mockResolvedValue({ data: { data: { total: 1, results: [{ ...magazineResult, itemId, date: "1964-01-01" }] } } });
      renderSearch("/search?keyword=历史&dataset=hq");
      const link = await screen.findByRole("link", { name: /历史\s*文献/ });
      expect(link.getAttribute("href")?.split("?")[0]).toBe("/library");
    },
  );

  it("deep-links dynamic text magazine search hits by articleId and keeps same-issue results independently expandable", async () => {
    vi.mocked(loadCatalog).mockResolvedValue({
      ...searchCatalog,
      datasets: [
        ...searchCatalog.datasets,
        {
          datasetId: "qiushi",
          type: "magazine",
          title: "求是",
          language: "zh-CN",
          indexObject: "content/magazines/qiushi/index.jox",
          capabilities: { pdf: false, text: true, search: true, ai: false },
          periodical: { issueScheme: "group-issue", defaultItemKey: "2026-23" },
        },
      ],
    });
    vi.mocked(axios.post).mockResolvedValue({
      data: {
        data: {
          total: 2,
          results: [
            {
              type: "magazine",
              datasetId: "qiushi",
              itemId: "qiushi:2025-01",
              title: "实施更加积极有为的宏观政策",
              content: "第一篇文章正文。",
              highlights: ["第一篇<mark>经济</mark>政策"],
              metadata: { articleId: "article:4" },
            },
            {
              type: "magazine",
              datasetId: "qiushi",
              itemId: "qiushi:2025-01",
              title: "第二篇同期刊文章",
              content: "第二篇文章正文。",
              highlights: ["第二篇<mark>经济</mark>观察"],
              metadata: { articleId: "article:5" },
            },
          ],
        },
      },
    });
    renderSearch("/search?keyword=经济", false);

    const firstLink = await screen.findByRole("link", { name: /实施更加积极有为的宏观政策/ });
    const firstHref = new URL(firstLink.getAttribute("href")!, "https://reader.test");
    expect(firstHref.pathname).toBe("/archive/qiushi/2025-01");
    expect(firstHref.searchParams.get("article")).toBe("article:4");
    expect(firstHref.hash).toBe("");
    expect(screen.getAllByText("2025 年第 1 期")).toHaveLength(2);

    const expandButtons = screen.getAllByRole("button", { name: "显示全部" });
    expect(expandButtons).toHaveLength(2);
    fireEvent.click(expandButtons[0]!);
    expect(screen.getAllByRole("button", { name: "收起" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "显示全部" })).toHaveLength(1);
  });
});

describe("SearchPage results", () => {
  it("retries a failed book catalog before the first search without losing the draft or selected scope", async () => {
    vi.mocked(loadCatalog)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(searchCatalog);
    renderSearch("/search");
    fireEvent.click(screen.getByRole("tab", { name: "书籍" }));
    const input = screen.getByRole("textbox", { name: "全文检索关键词" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "历史" } });

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("书籍目录加载失败"));
    expect(input.value).toBe("历史");
    expect(screen.queryByText("没有找到相关结果")).toBeNull();
    expect(axios.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重新加载目录" }));
    await waitFor(() => expect(loadCatalog).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("tab", { name: "书籍" }).getAttribute("aria-selected")).toBe("true");
    expect(input.value).toBe("历史");
    expect(axios.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toMatchObject({
      query: "历史",
      types: ["book"],
    });
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).not.toHaveProperty("sources");
  });

  it("recovers a scoped book query after catalog failure without searching unscoped sources", async () => {
    vi.mocked(loadCatalog)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(searchCatalog);
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { data: {
      total: 1,
      results: [{ type: "book", datasetId: "mao-selected", itemId: "mao-selected:volume-1", source: "毛泽东选集", title: "书籍检索结果" }],
    } } });
    renderSearch("/search?keyword=历史&type=book&dataset=mao-selected");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("书籍目录加载失败"));
    expect(axios.post).not.toHaveBeenCalled();
    expect(screen.queryByText("没有找到相关结果")).toBeNull();
    expect(screen.queryByText("搜索中…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重新加载目录" }));
    await screen.findByRole("heading", { name: "书籍检索结果" });
    expect(loadCatalog).toHaveBeenCalledTimes(2);
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toMatchObject({
      query: "历史",
      types: ["book"],
      sources: ["毛泽东选集"],
    });
    expect((screen.getByRole("textbox", { name: "全文检索关键词" }) as HTMLInputElement).value).toBe("历史");
    expect(screen.getByRole("combobox", { name: "选择书籍" }).textContent).toContain("毛泽东选集");
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=历史&type=book&dataset=mao-selected");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows local loading with usable filters while the first redesigned search is pending", async () => {
    const pending = pendingSearchResponse();
    vi.mocked(axios.post).mockReturnValueOnce(pending.promise);
    renderSearch("/search?keyword=历史");

    expect(screen.getByText("搜索中…").getAttribute("role")).toBe("status");
    expect(document.querySelector(".fixed.inset-0.z-50")).toBeNull();
    expect(screen.getByRole("region", { name: "搜索筛选" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "书籍" })).toBeTruthy();
    expect(screen.queryByText("没有找到相关结果")).toBeNull();

    pending.resolve(await searchResponse([], 0));
    expect(await screen.findByText("没有找到相关结果")).toBeTruthy();
    expect(screen.queryByText("搜索中…")).toBeNull();
  });

  it("retains existing results during a redesigned filter request", async () => {
    const pending = pendingSearchResponse();
    vi.mocked(axios.post)
      .mockImplementationOnce(() => searchResponse([{ ...defaultResult, title: "上次结果" }], 25))
      .mockReturnValueOnce(pending.promise);
    renderSearch("/search?keyword=历史&page=2");
    await screen.findByRole("heading", { name: "上次结果" });

    fireEvent.click(screen.getByRole("combobox", { name: "排序" }));
    fireEvent.click(screen.getByRole("option", { name: "时间降序" }));

    expect(screen.getByText("搜索中，暂时保留上次结果…").getAttribute("role")).toBe("status");
    expect(screen.getByRole("region", { name: "搜索结果" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("heading", { name: "上次结果" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "›" })).toBeNull();

    pending.resolve(await searchResponse([{ ...defaultResult, title: "排序后结果" }], 25));
    await screen.findByRole("heading", { name: "排序后结果" });
    expect(screen.queryByRole("heading", { name: "上次结果" })).toBeNull();
    expect(screen.getByRole("button", { name: "›" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "搜索结果" }).getAttribute("aria-busy")).toBe("false");
  });

  it("hides a previous empty state while the next redesigned search is pending", async () => {
    const pending = pendingSearchResponse();
    vi.mocked(axios.post)
      .mockImplementationOnce(() => searchResponse([], 0))
      .mockReturnValueOnce(pending.promise);
    renderSearch("/search?keyword=不存在");
    await screen.findByText("没有找到相关结果");

    fireEvent.change(screen.getByRole("textbox", { name: "全文检索关键词" }), { target: { value: "历史" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    expect(screen.getByText("搜索中…")).toBeTruthy();
    expect(screen.queryByText("没有找到相关结果")).toBeNull();
    pending.resolve(await searchResponse());
    expect(await screen.findByRole("heading", { name: highlightedTitleName })).toBeTruthy();
  });

  it("uses the unified content index only in the redesigned frontend", async () => {
    vi.mocked(axios.post).mockResolvedValue({ data: { data: {
      total: 21,
      results: [{
        type: "newspaper",
        datasetId: "rmrb",
        itemId: "rmrb:1966-07-01",
        title: "革命历史文献",
        content: "完整正文",
        date: "1966-07-01",
        metadata: { page: 5, ordinal: 2 },
        titleHighlights: ["革命<mark>历史</mark>文献"],
        highlights: ["第一段\n<mark>重点内容</mark>"],
      }],
    } } });

    renderSearch("/search?keyword=历史&page=2&sort=timeDesc&startDate=19660701&endDate=19660731");

    const heading = await screen.findByRole("heading", { name: highlightedTitleName });
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.post).toHaveBeenCalledWith("/search-api/content/search", {
      query: "历史",
      page: 2,
      size: 10,
      datasetIds: ["rmrb"],
      types: ["newspaper"],
      sort: "timeDesc",
      startDate: "1966-07-01",
      endDate: "1966-07-31",
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(heading.querySelector("strong")?.textContent).toBe("历史");
    const resultUrl = new URL(heading.closest("a")!.getAttribute("href")!, "https://reader.test");
    expect(resultUrl.pathname).toBe("/archive/rmrb/19660701");
    expect(resultUrl.hash).toBe("#page-5");
    expect(resultUrl.searchParams.get("query")).toBe("历史");
    expect(resultUrl.searchParams.get("title")).toBe("革命历史文献");
    expect(resultUrl.searchParams.has("quote")).toBe(false);
    expect(resultUrl.searchParams.get("searchPage")).toBe("5");
    expect(resultUrl.searchParams.get("returnTo")).toBe("/search?keyword=历史&page=2&sort=timeDesc&startDate=19660701&endDate=19660731");
    expect(screen.getByText("重点内容").className).toContain("search-highlight");
  });

  it("links the full source title even when search returns only a highlighted title fragment", async () => {
    const fullTitle = `${"历史文献".repeat(50)}……完整标题`;
    vi.mocked(axios.post).mockResolvedValue({ data: { data: { total: 1, results: [{
      type: "newspaper", datasetId: "rmrb", itemId: "rmrb:1966-07-01", date: "1966-07-01",
      title: fullTitle, titleHighlights: ["<mark>历史</mark>文献……"], metadata: { page: 5 },
    }] } } });
    renderSearch("/search?keyword=历史");
    const heading = await screen.findByRole("heading", { name: /历史\s*文献……/ });
    const url = new URL(heading.closest("a")!.getAttribute("href")!, "https://reader.test");
    expect(url.searchParams.get("title")).toBe(fullTitle);
  });

  it("applies the two-level periodical and book scope filters", async () => {
    renderSearch("/search?keyword=刘少奇&sort=timeDesc&startDate=19660701&endDate=19660731");

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("tab", { name: "报刊" }).getAttribute("aria-selected")).toBe("true");
    const periodicalSelect = screen.getByRole("combobox", { name: "选择报刊" });
    expect(periodicalSelect.textContent).toContain("报刊");
    expect(periodicalSelect.textContent).not.toContain("来源");
    fireEvent.click(periodicalSelect);

    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      datasetIds: ["rmrb"],
      types: ["newspaper"],
    });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["全部报刊", "人民日报"]);
    fireEvent.click(periodicalSelect);

    fireEvent.click(screen.getByRole("tab", { name: "书籍" }));
    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      query: "刘少奇",
      page: 1,
      size: 10,
      types: ["book"],
    });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("sources");
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("startDate");
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("sort");
    expect(screen.queryByRole("button", { name: /日期范围/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "排序" })).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E5%88%98%E5%B0%91%E5%A5%87&type=book");

    const bookSelect = screen.getByRole("combobox", { name: "选择书籍" });
    fireEvent.click(bookSelect);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索书名" }), { target: { value: "毛泽东选集" } });
    expect(await screen.findByRole("option", { name: "毛泽东选集" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "未发布书籍" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "毛泽东选集" }));

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(3));
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      types: ["book"],
      sources: ["毛泽东选集"],
    });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("datasetIds");
    expect(screen.getByTestId("location").textContent).toContain("type=book&dataset=mao-selected");
  });

  it("hides authenticated books and their search scope until the reader signs in", async () => {
    const signedOutView = renderSearch("/search?keyword=历史&type=book");

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      types: ["book"],
    });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("sources");
    const signedOutSelect = screen.getByRole("combobox", { name: "选择书籍" });
    fireEvent.click(signedOutSelect);
    expect(screen.queryByRole("option", { name: "登录后可见书籍" })).toBeNull();

    signedOutView.unmount();
    cleanup();
    vi.mocked(axios.post).mockClear();
    useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" });
    renderSearch("/search?keyword=历史&type=book");

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      types: ["book"],
    });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("sources");
    const signedInSelect = screen.getByRole("combobox", { name: "选择书籍" });
    fireEvent.click(signedInSelect);
    expect(await screen.findByRole("option", { name: "登录后可见书籍" })).toBeTruthy();
  });

  it("ignores unsupported periodical dataset parameters", async () => {
    renderSearch("/search?keyword=历史&dataset=ckxx");

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      datasetIds: ["rmrb"],
      types: ["newspaper"],
    });
    expect(screen.getByRole("combobox", { name: "选择报刊" }).textContent).toContain("全部报刊");
  });

  it.each(["", "&dataset=mao-selected"])("resolves legacy book IDs against the visible catalog (%s)", async (scope) => {
    vi.mocked(axios.post).mockResolvedValue({ data: { data: {
      total: 1,
      results: [{
        type: "book",
        datasetId: "book-c6e38e9293f6",
        itemId: "book-c6e38e9293f6:volume-5",
        title: "给刘少奇的信",
        content: "刘少奇同志",
        source: "毛泽东选集",
        metadata: { itemTitle: "第五卷", chapterId: "chapter:453" },
      }],
    } } });

    renderSearch(`/search?keyword=刘少奇&type=book${scope}`);

    const heading = await screen.findByRole("heading", { name: "给刘少奇的信" });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toEqual({
      query: "刘少奇",
      page: 1,
      size: 10,
      types: ["book"],
      ...(scope ? { sources: ["毛泽东选集"] } : {}),
    });
    const resultUrl = new URL(heading.closest("a")!.getAttribute("href")!, "https://reader.test");
    expect(resultUrl.pathname).toBe("/book/mao-selected/volume-5");
    expect(resultUrl.searchParams.get("chapter")).toBe("chapter:453");
    expect(resultUrl.searchParams.get("quote")).toBe("刘少奇同志");
    expect(resultUrl.searchParams.get("returnTo")).toBe(`/search?keyword=刘少奇&type=book${scope}`);
    expect(screen.queryByText("没有找到相关结果")).toBeNull();
  });

  it("discards hits outside the visible book scope, including legacy IDs", async () => {
    vi.mocked(axios.post).mockResolvedValue({ data: { data: {
      total: 4,
      results: [
        { type: "book", datasetId: "mao-selected", itemId: "mao-selected:volume-1", source: "毛泽东选集", title: "公开结果" },
        { type: "book", datasetId: "book-restricted", itemId: "book-restricted:book", source: "登录后可见书籍", title: "受限结果" },
        { type: "book", datasetId: "book-draft", itemId: "book-draft:book", source: "未发布书籍", title: "草稿结果" },
        { type: "book", datasetId: "book-unknown", itemId: "book-unknown:book", source: "未知书籍", title: "未知结果" },
      ],
    } } });

    renderSearch("/search?keyword=刘少奇&type=book");

    await screen.findByRole("heading", { name: "公开结果" });
    expect(screen.queryByRole("heading", { name: "受限结果" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "草稿结果" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "未知结果" })).toBeNull();
  });

  it.each(["restricted-book", "draft-book", "unknown-book"])("does not search an unavailable book (%s)", async (datasetId) => {
    renderSearch(`/search?keyword=刘少奇&type=book&dataset=${datasetId}`);

    await screen.findByText("没有找到相关结果");
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("links book chapter hits back to the book reader", async () => {
    vi.mocked(axios.post).mockResolvedValue({ data: { data: {
      total: 1,
      results: [{
        type: "book",
        datasetId: "mao-selected",
        itemId: "mao-selected:volume-1",
        title: "论共产党员的修养",
        content: "书籍正文",
        source: "毛泽东选集",
        metadata: { itemTitle: "第一卷", chapterId: "chapter-8" },
        titleHighlights: ["论共产党员的<mark>修养</mark>"],
        highlights: ["书籍正文"],
      }],
    } } });

    renderSearch("/search?keyword=修养&type=book&dataset=mao-selected&sort=timeDesc&startDate=19660701&endDate=19660731");

    const heading = await screen.findByRole("heading", { name: /论共产党员的\s*修养/ });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("sort");
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).not.toHaveProperty("startDate");
    expect(screen.queryByRole("combobox", { name: "排序" })).toBeNull();
    const resultUrl = new URL(heading.closest("a")!.getAttribute("href")!, "https://reader.test");
    expect(resultUrl.pathname).toBe("/book/mao-selected/volume-1");
    expect(resultUrl.searchParams.get("chapter")).toBe("chapter-8");
    expect(resultUrl.searchParams.get("quote")).toBe("书籍正文");
    expect(resultUrl.searchParams.get("query")).toBe("修养");
    expect(screen.getByText("第一卷")).toBeTruthy();
    expect(screen.getByText("毛泽东选集", { selector: ".tag" })).toBeTruthy();
  });

  it("renders safe result structure, highlights, line breaks, metadata, and links", async () => {
    renderSearch("/search?keyword=历史");
    const heading = await screen.findByRole("heading", { name: highlightedTitleName });
    const resultLink = heading.closest("a")!;
    const content = screen.getByText("重点内容").parentElement!;

    expect(heading.querySelector("strong")?.textContent).toBe("历史");
    expect(heading.querySelector("strong")?.className).toContain("search-highlight");
    const resultUrl = new URL(resultLink.getAttribute("href")!, "https://reader.test");
    expect(resultUrl.pathname).toBe("/archive/rmrb/19660701");
    expect(resultUrl.hash).toBe("#page-5");
    expect(resultUrl.searchParams.get("query")).toBe("历史");
    expect(resultUrl.searchParams.get("returnTo")).toBe("/search?keyword=历史");
    expect(resultLink.getAttribute("target")).toBe("_blank");
    expect(screen.getByText("人民日报")).toBeTruthy();
    expect(screen.getByText("1966-07-01")).toBeTruthy();
    expect(screen.getByText("第5版")).toBeTruthy();
    expect(content.querySelector("br")).toBeTruthy();
    expect(content.querySelector("span.search-highlight")?.textContent).toBe("重点内容");
  });

  it("renders API HTML as inert text while preserving highlight markers", async () => {
    vi.mocked(axios.post).mockImplementation(() => searchResponse([{
      ...defaultResult,
      title: "标题<img src=x onerror=alert(1)>@highlight@历史@/highlight@",
      content: "<script>window.__searchXss = true</script>正文",
    }]));
    renderSearch("/search?keyword=历史");

    const highlight = await screen.findByText("历史", { selector: "strong" });
    const heading = highlight.closest("h3")!;
    expect(highlight.className).toContain("search-highlight");
    expect(heading.textContent).toBe("标题<img src=x onerror=alert(1)>历史");
    expect(heading.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(heading.querySelector("strong")?.textContent).toBe("历史");
    expect(screen.getByText(/<script>window.__searchXss = true<\/script>正文/)).toBeTruthy();
  });

  it("expands a clamped result with keyword highlights, scrolls to the match, and collapses back", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    vi.mocked(axios.post).mockImplementation(() => Promise.resolve({ data: { data: {
      total: 1,
      results: [{
        type: "newspaper",
        datasetId: "rmrb",
        itemId: "rmrb:19660701",
        title: "革命历史文献",
        content: "第一段\n报纸记录了历史事件的全过程。",
        date: "1966-07-01",
        source: "人民日报",
        metadata: { page: 5 },
        titleHighlights: ["革命<mark>历史</mark>文献"],
        highlights: ["报纸记录了<mark>历史</mark>事件"],
      }],
    } } }));
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: highlightedTitleName });
    const expand = screen.getByRole("button", { name: "显示全部" });
    const content = screen.getByText("历史", { selector: "span.search-highlight" }).parentElement!;
    expect(content.className).toContain("line-clamp-3");

    fireEvent.click(expand);
    expect(content.className).not.toContain("line-clamp-3");
    expect(screen.queryByRole("button", { name: "显示全部" })).toBeNull();
    expect(screen.getByRole("button", { name: "收起" })).toBeTruthy();
    expect(content.querySelector("span.search-highlight")?.textContent).toBe("历史");
    expect(content.textContent).toContain("第一段");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });

    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(content.className).toContain("line-clamp-3");
    expect(screen.getByRole("button", { name: "显示全部" })).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("shows an explicit empty result state", async () => {
    vi.mocked(axios.post).mockImplementation(() => searchResponse([], 0));
    renderSearch("/search?keyword=不存在");

    expect(await screen.findByText("没有找到相关结果")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("recovers when a failed request is retried", async () => {
    const request = vi.mocked(axios.post);
    request
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => searchResponse());
    renderSearch("/search?keyword=历史");

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("heading", { name: highlightedTitleName })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("搜索失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("heading", { name: highlightedTitleName })).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("ignores an older response that finishes after a newer filter request", async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof searchResponse>>) => void;
    let resolveSecond!: (value: Awaited<ReturnType<typeof searchResponse>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof searchResponse>>>((resolve) => { resolveFirst = resolve; });
    const second = new Promise<Awaited<ReturnType<typeof searchResponse>>>((resolve) => { resolveSecond = resolve; });
    const request = vi.mocked(axios.post);
    request
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => second);
    renderSearch("/search?keyword=历史");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("combobox", { name: "排序" }));
    fireEvent.click(screen.getByRole("option", { name: "时间降序" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    resolveSecond(await searchResponse([{ ...defaultResult, title: "新的结果" }]));
    expect(await screen.findByRole("heading", { name: "新的结果" })).toBeTruthy();

    resolveFirst(await searchResponse([{ ...defaultResult, title: "过期结果" }]));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(screen.queryByRole("heading", { name: "过期结果" })).toBeNull();
    expect(screen.getByRole("heading", { name: "新的结果" })).toBeTruthy();
  });

  it("resynchronizes controls and results after history navigation", async () => {
    vi.mocked(axios.post).mockImplementation((_url, config) => {
      const request = config as { query: string };
      return searchResponse([{ ...defaultResult, title: `${request.query}结果` }], 25);
    });
    renderSearch("/search?keyword=第一&page=2");
    await screen.findByRole("heading", { name: "第一结果" });

    fireEvent.click(screen.getByTestId("navigate-second-search"));
    await screen.findByRole("heading", { name: "第二结果" });
    expect((screen.getByPlaceholderText("检索报刊正文") as HTMLInputElement).value).toBe("第二");
    expect(getLastRequestParams()).toMatchObject({ query: "第二", page: 1, sort: "timeDesc" });

    fireEvent.click(screen.getByTestId("navigate-back"));
    await screen.findByRole("heading", { name: "第一结果" });
    expect((screen.getByPlaceholderText("检索报刊正文") as HTMLInputElement).value).toBe("第一");
    expect(getLastRequestParams()).toMatchObject({ query: "第一", page: 2 });
  });
});

describe("SearchPage filters", () => {
  it("enables today only after the daily archive sync cutoff", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-17T11:00:00Z"));
    renderSearch("/search?keyword=历史&startDate=20260716&endDate=20260717");
    await screen.findByRole("heading", { name: highlightedTitleName });

    fireEvent.click(screen.getByRole("button", { name: "日期范围：2026-07-16 — 2026-07-17" }));
    fireEvent.click(screen.getByRole("button", { name: "开始日期：打开日历" }));
    fireEvent.click(screen.getByRole("button", { name: "2026 年" }));
    expect((screen.getByRole("button", { name: "2026" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "2027年，暂不可选" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "2026" }));
    expect((screen.getByRole("button", { name: "七月" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "八月，暂不可选" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "七月" }));
    expect((screen.getByRole("button", { name: "17" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "18日，暂不可选" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "18日，暂不可选" }));
    expect((screen.getByRole("textbox", { name: "开始日期" }) as HTMLInputElement).value).toBe("2026-07-16");

    fireEvent.click(screen.getByRole("button", { name: "开始日期：打开日历" }));
    fireEvent.click(screen.getByRole("button", { name: "结束日期：打开日历" }));
    expect((screen.getByRole("button", { name: "18日，暂不可选" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("changes sort immediately, resets to page one, and closes the list", async () => {
    renderSearch("/search?keyword=历史&page=3");
    await screen.findByRole("heading", { name: highlightedTitleName });

    const trigger = screen.getByRole("combobox", { name: "排序" });
    fireEvent.click(trigger);
    expect(screen.getByRole("option", { name: "默认排序" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: "最佳匹配" }));

    await waitFor(() => expect(getLastRequestParams()).toMatchObject({
      query: "历史",
      page: 1,
      size: 10,
      sort: "match",
    }));
    expect(screen.queryByRole("listbox", { name: "排序" })).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E5%8E%86%E5%8F%B2&sort=match");
  });

  it("closes the sort menu with Escape and an outside click without searching", async () => {
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: highlightedTitleName });
    const initialCalls = vi.mocked(axios.post).mock.calls.length;
    const trigger = screen.getByRole("combobox", { name: "排序" });

    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "排序" })).toBeNull();

    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("listbox", { name: "排序" })).toBeNull();
    expect(axios.post).toHaveBeenCalledTimes(initialCalls);
  });

  it("sends a changed start date together with the existing end date", async () => {
    renderSearch("/search?keyword=历史&startDate=20260716&endDate=20260717");
    await screen.findByRole("heading", { name: highlightedTitleName });

    fireEvent.click(screen.getByRole("button", { name: "日期范围：2026-07-16 — 2026-07-17" }));
    fireEvent.click(screen.getByRole("button", { name: "开始日期：打开日历" }));
    fireEvent.click(screen.getByRole("button", { name: "15" }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "开始日期" }) as HTMLInputElement).value).toBe("2026-07-15"));
    fireEvent.click(screen.getByRole("button", { name: "应用" }));

    await waitFor(() => expect(getLastRequestParams()).toMatchObject({
      query: "历史",
      page: 1,
      size: 10,
      startDate: "2026-07-15",
      endDate: "2026-07-17",
    }));
    expect(screen.getByTestId("location").textContent).toContain("startDate=20260715");
  });

  it("clears both applied dates and immediately searches without a date range", async () => {
    renderSearch("/search?keyword=梁祝&startDate=19600701&endDate=19940701");
    await screen.findByRole("heading", { name: highlightedTitleName });

    fireEvent.click(screen.getByRole("button", { name: "清除日期" }));

    await waitFor(() => expect(getLastRequestParams()).toMatchObject({
      query: "梁祝",
      page: 1,
      size: 10,
    }));
    expect(screen.queryByRole("button", { name: "清除日期" })).toBeNull();
    expect(screen.getByRole("button", { name: "日期范围：选择日期范围" })).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E6%A2%81%E7%A5%9D");
  });

  it("waits for both dates before applying a date range", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-17T11:00:00Z"));
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: highlightedTitleName });
    const callsBeforeDate = vi.mocked(axios.post).mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    fireEvent.click(screen.getByRole("button", { name: "开始日期：打开日历" }));
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(axios.post).toHaveBeenCalledTimes(callsBeforeDate);
  });

  it("accepts a directly typed historical date range without calendar navigation", async () => {
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: highlightedTitleName });
    const callsBeforeDate = vi.mocked(axios.post).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    const startInput = screen.getByRole("textbox", { name: "开始日期" }) as HTMLInputElement;
    const endInput = screen.getByRole("textbox", { name: "结束日期" }) as HTMLInputElement;

    fireEvent.change(startInput, { target: { value: "1946.9.25" } });
    fireEvent.keyDown(startInput, { key: "Enter" });
    await waitFor(() => expect(startInput.value).toBe("1946-09-25"));
    expect(axios.post).toHaveBeenCalledTimes(callsBeforeDate);

    fireEvent.change(endInput, { target: { value: "1960.5.6" } });
    fireEvent.keyDown(endInput, { key: "Enter" });
    expect(axios.post).toHaveBeenCalledTimes(callsBeforeDate);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));

    await waitFor(() => expect(getLastRequestParams()).toMatchObject({
      query: "历史",
      page: 1,
      size: 10,
      startDate: "1946-09-25",
      endDate: "1960-05-06",
    }));
    expect(endInput.value).toBe("1960-05-06");
    expect(screen.getByTestId("location").textContent).toContain("startDate=19460925&endDate=19600506");
  });

  it("discovers searchable periodicals and adapts period shortcuts from catalog metadata", async () => {
    vi.mocked(loadCatalog).mockResolvedValue({
      formatVersion: "jojo-catalog/1",
      revision: 2,
      updatedAt: "2026-11-30T00:00:00Z",
      datasets: [
        ...searchCatalog.datasets,
        {
          datasetId: "rmrb",
          type: "newspaper",
          title: "人民日报",
          language: "zh-CN",
          indexObject: "newspapers/rmrb/index.jox",
          yearRange: [1946, 2026],
          sortWeight: 100,
          capabilities: { pdf: true, text: true, search: true, ai: true },
        },
        {
          datasetId: "xqn",
          type: "magazine",
          title: "新青年",
          language: "zh-CN",
          indexObject: "newspapers/xqn/index.jox",
          yearRange: [1915, 1926],
          sortWeight: 80,
          capabilities: { pdf: true, text: true, search: true, ai: true },
        },
        {
          datasetId: "ckxx",
          type: "newspaper",
          title: "参考消息",
          language: "zh-CN",
          indexObject: "newspapers/ckxx/index.jox",
          yearRange: [1957, 2000],
          capabilities: { pdf: true, text: false, search: false, ai: false },
        },
      ],
    });
    vi.mocked(axios.post).mockResolvedValue({
      data: {
        data: {
          total: 1,
          results: [{
            type: "magazine",
            datasetId: "xqn",
            itemId: "xqn:191501",
            source: "新青年",
            title: "敬告青年",
            content: "青年如初春",
            date: "1915-09-15",
            metadata: { page: 2 },
          }],
        },
      },
    });

    renderSearch("/search?keyword=青年");

    const heading = await screen.findByRole("heading", { name: "敬告青年" });
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toMatchObject({
      datasetIds: ["rmrb", "xqn"],
      types: ["newspaper", "magazine"],
    });
    expect(new URL(heading.closest("a")!.getAttribute("href")!, "https://reader.test").pathname).toBe("/archive/xqn/191501");
    expect(screen.getByText("新青年", { selector: ".tag" })).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "选择报刊" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["全部报刊", "人民日报", "新青年"]);
    fireEvent.click(screen.getByRole("option", { name: "新青年" }));

    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({
      datasetIds: ["xqn"],
      types: ["magazine"],
    });

    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    expect(screen.getByRole("button", { name: "建党与早期" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "改革开放新时期" })).toBeNull();
  });

  it("preserves VITE_ARCHIVE_SEARCH_DATASETS with uncurated catalog periodicals, ignores Times feeds, and hides unsearchable books", async () => {
    vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
    useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" });
    vi.mocked(loadCatalog).mockResolvedValue({
      formatVersion: "jojo-catalog/1",
      revision: 3,
      updatedAt: "2026-12-20T00:00:00Z",
      datasets: [
        ...searchCatalog.datasets,
        {
          datasetId: "pdf-only-book",
          type: "book",
          title: "纯影印画册",
          language: "zh-CN",
          indexObject: "books/pdf-only-book/index.jox",
          capabilities: { pdf: true, ebook: false, text: false, search: false, ai: false },
        },
        {
          datasetId: "rmrb",
          type: "newspaper",
          title: "人民日报",
          language: "zh-CN",
          indexObject: "content/newspapers/rmrb/index.jox",
          aiEnabled: false,
        },
        {
          datasetId: "hq",
          type: "magazine",
          title: "红旗",
          language: "zh-CN",
          indexObject: "content/newspapers/hq/index.jox",
          aiEnabled: false,
        },
        {
          datasetId: "news-ap",
          type: "newspaper",
          title: "AP News",
          language: "en",
          indexObject: "content/newspapers/ap/index.jox",
          access: "authenticated",
          capabilities: { text: true, search: true },
        },
      ],
    });

    renderSearch("/search?keyword=历史&dataset=hq");
    await screen.findByRole("heading", { name: highlightedTitleName });

    expect(getLastRequestParams()).toMatchObject({ datasetIds: ["hq"], types: ["magazine"] });
    const periodicalSelect = screen.getByRole("combobox", { name: "选择报刊" });
    fireEvent.click(periodicalSelect);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["全部报刊", "红旗", "人民日报"]);
    fireEvent.click(periodicalSelect);

    fireEvent.click(screen.getByRole("tab", { name: "书籍" }));
    fireEvent.click(screen.getByRole("combobox", { name: "选择书籍" }));
    expect(screen.queryByRole("option", { name: "纯影印画册" })).toBeNull();
    expect(await screen.findByRole("option", { name: "毛泽东选集" })).toBeTruthy();
  });

  it("applies a common historical period with one click", async () => {
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: highlightedTitleName });

    expect(screen.queryByRole("button", { name: "大跃进" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    const periodButton = screen.getByRole("button", { name: "大跃进" });
    fireEvent.click(periodButton);

    await waitFor(() => expect(getLastRequestParams()).toMatchObject({
      query: "历史",
      page: 1,
      size: 10,
      startDate: "1958-01-01",
      endDate: "1960-12-31",
    }));
    fireEvent.click(screen.getByRole("button", { name: "日期范围：1958-01-01 — 1960-12-31" }));
    expect(screen.getByRole("button", { name: "大跃进" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("location").textContent).toContain("startDate=19580101&endDate=19601231");
  });
});

describe("SearchPage pagination", () => {
  it("requests the next page and scrolls after rendering results", async () => {
    vi.mocked(axios.post).mockImplementation((_url, data) => {
      const page = Number((data as { page: number }).page);
      return searchResponse([{ ...defaultResult, title: `第${page}页结果` }], 25);
    });
    renderSearch("/search?keyword=历史");
    await screen.findByRole("heading", { name: "第1页结果" });
    const container = document.querySelector<HTMLElement>("[data-search-scroll-container]")!;

    fireEvent.click(screen.getByRole("button", { name: "›" }));

    await screen.findByRole("heading", { name: "第2页结果" });
    expect(vi.mocked(axios.post).mock.calls.at(-1)?.[1]).toMatchObject({ query: "历史", page: 2, size: 10 });
    expect(screen.getByTestId("location").textContent).toBe("/search?keyword=%E5%8E%86%E5%8F%B2&page=2");
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  });
});

describe("SearchPage desktop transport", () => {
  const desktopResult = {
    type: "newspaper",
    datasetId: "rmrb",
    itemId: "19660701",
    source: "人民日报",
    title: defaultResult.title,
    content: defaultResult.content,
    date: defaultResult.date,
    metadata: { page: defaultResult.page },
  };

  afterEach(() => {
    Reflect.deleteProperty(window, "jojoDesktop");
  });

  it("relays searches through the Electron main process instead of the renderer", async () => {
    const search = vi.fn().mockResolvedValue({ ok: true, status: 200, data: { data: { total: 1, results: [desktopResult] } } });
    Object.defineProperty(window, "jojoDesktop", { configurable: true, value: { appName: "jojo-desktop", search } });

    renderSearch("/search?keyword=大寨");

    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect(search.mock.calls[0]?.[0]).toMatchObject({ query: "大寨", page: 1, size: 10, types: ["newspaper"] });
    await screen.findByRole("heading", { name: highlightedTitleName });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("relays the enabled magazine scope through the same Electron transport", async () => {
    vi.stubEnv("VITE_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
    const search = vi.fn().mockResolvedValue({ ok: true, status: 200, data: { data: { total: 1, results: [magazineResult] } } });
    Object.defineProperty(window, "jojoDesktop", { configurable: true, value: { appName: "jojo-desktop", search } });

    renderSearch("/search?keyword=历史&dataset=hq");

    await screen.findByRole("link", { name: /历史\s*文献/ });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]?.[0]).toMatchObject({ query: "历史", datasetIds: ["hq"], types: ["magazine"] });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("surfaces a failed desktop transport like a network failure", async () => {
    const search = vi.fn().mockResolvedValue({ ok: false, status: 502, error: "搜索服务暂时不可用" });
    Object.defineProperty(window, "jojoDesktop", { configurable: true, value: { appName: "jojo-desktop", search } });

    renderSearch("/search?keyword=大寨");

    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/搜索失败/)).toBeTruthy();
    expect(axios.post).not.toHaveBeenCalled();
  });
});
