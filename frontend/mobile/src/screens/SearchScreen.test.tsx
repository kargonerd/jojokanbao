import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchiveSearchResult } from "../lib/search";
import { SearchScreen } from "./SearchScreen";

const mocks = vi.hoisted(() => ({ search: vi.fn(), searchBooks: vi.fn(), loadBooks: vi.fn(), loadPeriodicals: vi.fn(), navigate: vi.fn(), eInk: false }));
vi.mock("react-native", () => ({
  ActivityIndicator: "progress", Pressable: "button", Text: "span", TextInput: "input", View: "div",
  FlatList: ({ data, renderItem, ListHeaderComponent, ListFooterComponent, ListEmptyComponent, onEndReached }: {
    data: ArchiveSearchResult[];
    renderItem: (value: { item: ArchiveSearchResult; index: number }) => ReactNode;
    ListHeaderComponent: ReactNode; ListFooterComponent: ReactNode; ListEmptyComponent: ReactNode;
    onEndReached?: () => void;
  }) => <section>{ListHeaderComponent}{data.length ? data.map((item, index) => <article key={index}>{renderItem({ item, index })}</article>) : ListEmptyComponent}{onEndReached ? <button onClick={onEndReached}><span>加载更多</span></button> : null}{ListFooterComponent}</section>,
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: "android", select: (values: { android: string }) => values.android },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: mocks.navigate }) }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "main" }));
vi.mock("../components/ScreenHeader", () => ({ ScreenHeader: () => null }));
vi.mock("../components/SearchDateFilter", async () => {
  const { createElement } = await import("react");
  return {
    EMPTY_SEARCH_DATE_RANGE: { startDate: "", endDate: "" },
    // The sheet itself is covered by SearchDateFilter.test; here the stub only
    // exposes the applied range and lets a test drive a change.
    SearchDateFilter: ({ value, onChange }: {
      value: { startDate: string; endDate: string };
      onChange: (value: { startDate: string; endDate: string }) => void;
    }) => createElement(
      "button",
      { onClick: () => onChange({ startDate: "19800101", endDate: "19801231" }) },
      createElement("span", null, `时间筛选:${value.startDate || "全部"}`),
    ),
  };
});
vi.mock("../config/appVariant", () => ({ get IS_EINK_RELEASE() { return mocks.eInk; } }));
vi.mock("../lib/haptics", () => ({ impactHaptic: vi.fn() }));
vi.mock("../lib/search", () => ({ searchArchive: mocks.search, searchBooks: mocks.searchBooks }));
vi.mock("../lib/books", () => ({ loadMobileBooks: mocks.loadBooks }));
vi.mock("../lib/periodicals", () => ({ loadMobilePeriodicals: mocks.loadPeriodicals }));
vi.mock("../store/mobileStore", () => ({ useMobileStore: (select: (state: { hapticsEnabled: boolean; librarySources: string[] }) => unknown) => select({ hapticsEnabled: false, librarySources: [] }) }));

const article: ArchiveSearchResult = { title: "测试文章", content: "第一段正文。\n第二段正文。\n第三段正文。\n完整文章的结尾。", date: "1965-01-01", page: 2, datasetId: "rmrb", documentId: "doc-1", itemId: "", type: "newspaper", itemTitle: "" };
// Each fill page carries distinct document ids so load-more dedupe keeps them.
function fillerPage(prefix: string) {
  return Array.from({ length: 10 }, (_, index) => ({ ...article, title: `填充文章 ${prefix}${index + 1}`, documentId: `${prefix}-${index + 1}` }));
}
const firstPage = () => [article, { ...article, title: "另一篇文章", content: "另一篇的正文", documentId: "doc-2" }, ...fillerPage("a").slice(0, 8)];
let view: ReactTestRenderer;
function button(label: string, index = 0) {
  return view.root.findAllByType("button").filter((node) => node.findAllByType("span").some((child) => child.props.children === label))[index]!;
}
function content(text = article.content) {
  return view.root.findAllByType("span").find((node) => node.props.children === text)!;
}
async function search(keyword = "测试") {
  await act(async () => view.root.findByType("input").props.onChangeText(keyword));
  await act(async () => view.root.findByType("input").props.onSubmitEditing());
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  vi.clearAllMocks();
  mocks.search.mockResolvedValue({ results: firstPage(), total: 20 });
  mocks.searchBooks.mockResolvedValue({ results: [], total: 0 });
  mocks.loadBooks.mockResolvedValue([]);
  mocks.loadPeriodicals.mockResolvedValue([]);
  await act(async () => { view = create(<SearchScreen />); });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

describe.each([false, true])("search article reading (eInk=%s)", (eInk) => {
  beforeEach(() => { mocks.eInk = eInk; });

  it("opens search without requesting keyboard focus", () => {
    expect(view.root.findByType("input").props.autoFocus).not.toBe(true);
  });

  it("expands and collapses each article without opening the PDF", async () => {
    await search();
    expect(content().props.numberOfLines).toBe(3);
    expect(content("1965-01-01")).toBeDefined();
    expect(content("第 2 版")).toBeDefined();
    await act(async () => button("显示全文").props.onPress());
    expect(content().props.numberOfLines).toBeUndefined();
    expect(content().props.selectable).toBe(true);
    expect(content("另一篇的正文").props.numberOfLines).toBe(3);
    expect(button("收起全文").props.accessibilityState).toEqual({ expanded: true });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await act(async () => button("收起全文").props.onPress());
    expect(content().props.numberOfLines).toBe(3);
    await act(async () => button("查看原版 PDF").props.onPress());
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("Reader", {
      publication: "rmrb", issueId: "19650101", page: 2, searchQuery: "测试", searchTitle: "测试文章",
    });
  });

  it("appends later pages on scroll and resets on a new search", async () => {
    mocks.search.mockResolvedValueOnce({ results: firstPage(), total: 20 });
    mocks.search.mockResolvedValueOnce({ results: fillerPage("b"), total: 20 });
    await search();
    expect(view.root.findAllByType("article").length).toBe(10);
    await act(async () => button("显示全文").props.onPress());
    expect(content().props.numberOfLines).toBeUndefined();
    await act(async () => button("加载更多").props.onClick());
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "测试", page: 2 }));
    expect(view.root.findAllByType("article").length).toBe(20);
    // Appending keeps the already-expanded article open.
    expect(content().props.numberOfLines).toBeUndefined();
    await act(async () => button("显示全文").props.onPress());
    await search("新关键词");
    expect(view.root.findAllByType("article").length).toBe(10);
    expect(content().props.numberOfLines).toBe(3);
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "新关键词", page: 1 }));
  });

  it("reports the end of the result list once every page is loaded", async () => {
    mocks.search.mockResolvedValueOnce({ results: fillerPage("a"), total: 11 });
    mocks.search.mockResolvedValueOnce({ results: [{ ...article, documentId: "doc-9" }], total: 11 });
    await search();
    expect(content("已显示全部 11 条结果")).toBeUndefined();
    await act(async () => button("加载更多").props.onClick());
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    expect(content("已显示全部 11 条结果")).toBeDefined();
    expect(button("加载更多")).toBeUndefined();
  });

  it("offers a footer retry when loading more results fails", async () => {
    mocks.search.mockResolvedValueOnce({ results: fillerPage("a"), total: 20 });
    mocks.search.mockRejectedValueOnce(new Error("network down"));
    await search();
    await act(async () => button("加载更多").props.onClick());
    expect(content("更多结果加载失败")).toBeDefined();
    expect(view.root.findAllByType("article").length).toBe(10);
    mocks.search.mockResolvedValueOnce({ results: [{ ...article, documentId: "doc-9" }], total: 11 });
    await act(async () => button("重新加载").props.onPress());
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "测试", page: 2 }));
    expect(view.root.findAllByType("article").length).toBe(11);
    expect(content("已显示全部 11 条结果")).toBeDefined();
  });

  it("offers the PDF when article text is unavailable", async () => {
    mocks.search.mockResolvedValue({ results: [{ ...article, content: "", page: 0 }], total: 1 });
    await search();
    expect(content("暂无文字内容，可查看原版 PDF。")).toBeDefined();
    expect(button("显示全文")).toBeUndefined();
    await act(async () => button("查看原版 PDF").props.onPress());
    expect(mocks.navigate).toHaveBeenCalledWith("Reader", expect.objectContaining({ page: undefined }));
  });
});

describe("magazine search results", () => {
  const magazine: ArchiveSearchResult = {
    ...article,
    datasetId: "hq",
    itemId: "hq:196413",
    type: "magazine",
    date: "",
    title: "红旗文章",
    itemTitle: "红旗 1964 年第 13 期",
    page: 3,
  };

  it.each([
    { date: "", itemTitle: magazine.itemTitle, label: magazine.itemTitle },
    { date: "", itemTitle: "", label: "1964 年第 13 期" },
    { date: "1964-01-01", itemTitle: "", label: "1964 年第 13 期" },
  ])("opens the six-digit issue and shows the issue label (date=$date, itemTitle=$itemTitle)", async ({ date, itemTitle, label }) => {
    mocks.search.mockResolvedValue({ results: [{ ...magazine, date, itemTitle }], total: 1 });
    await search();
    expect(content(label)).toBeDefined();
    expect(content("第 3 页")).toBeDefined();
    expect(content(date)).toBeUndefined();
    await act(async () => button("查看原版 PDF").props.onPress());
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("Reader", {
      publication: "hq", issueId: "196413", page: 3, searchQuery: "测试", searchTitle: "红旗文章",
    });
  });

  it("keeps the article readable when the original issue ID is invalid", async () => {
    mocks.search.mockResolvedValue({ results: [{ ...magazine, itemId: "hq:1964-13" }], total: 1 });
    await search();
    expect(content(magazine.content)).toBeDefined();
    expect(button("查看原版 PDF")).toBeUndefined();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("includes dynamic searchable text-only magazines and labels their open action 阅读原文", async () => {
    mocks.loadPeriodicals.mockResolvedValue([
      {
        datasetId: "qiushi",
        type: "magazine",
        title: "求是",
        language: "zh-CN",
        indexObject: "content/magazines/qiushi/index.jox",
        capabilities: { pdf: false, text: true, search: true },
        periodical: { issueScheme: "group-issue", defaultItemKey: "2026-23" },
      },
    ]);
    await act(async () => view.unmount());
    await act(async () => { view = create(<SearchScreen />); });

    mocks.search.mockResolvedValue({
      results: [{
        ...magazine,
        datasetId: "qiushi",
        itemId: "qiushi:2025-01",
        title: "求是社论",
        itemTitle: "",
        page: 0,
      }],
      total: 1,
    });
    await search("政策");

    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({
      datasetIds: ["qiushi"],
      types: ["magazine"],
    }));
    expect(content("2025 年第 1 期")).toBeDefined();
    expect(button("查看原版 PDF")).toBeUndefined();
    await act(async () => button("阅读原文").props.onPress());
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("Reader", expect.objectContaining({
      publication: "qiushi",
      publicationTitle: "求是",
      issueId: "2025-01",
    }));
  });
});

describe("periodical time filter", () => {
  it("re-runs the current query with the selected range", async () => {
    await search();
    expect(button("时间筛选:全部")).toBeDefined();
    await act(async () => button("时间筛选:全部").props.onClick());
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({
      keyword: "测试", page: 1, startDate: "1980-01-01", endDate: "1980-12-31",
    }));
    expect(button("时间筛选:19800101")).toBeDefined();
  });

  it("keeps the range on later pages and drops it for book search", async () => {
    await search();
    await act(async () => button("时间筛选:全部").props.onClick());
    await act(async () => button("加载更多").props.onClick());
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 2, startDate: "1980-01-01", endDate: "1980-12-31",
    }));
    await act(async () => button("书籍").props.onPress());
    expect(button("时间筛选:19800101")).toBeUndefined();
  });
});

describe("book search", () => {
  const bookResult = {
    title: "第三章 失踪的船员",
    snippet: "船上有三名<mark>失踪</mark>的船员。".replaceAll("<mark>", "").replaceAll("</mark>", ""),
    datasetId: "book-a",
    itemId: "book-a:volume-1",
    source: "测试书库",
    itemTitle: "第一卷",
    chapterId: "chapter:3",
  };

  it("searches the delivery-visible books and opens the matching chapter in the reader", async () => {
    mocks.loadBooks.mockResolvedValue([
      { datasetId: "book-a", title: "测试书库", indexObject: "idx.jox", type: "book" },
      { datasetId: "book-b", title: "别的书", indexObject: "idx2.jox", type: "book" },
    ]);
    mocks.searchBooks.mockResolvedValue({ results: [bookResult], total: 1 });
    await act(async () => button("书籍").props.onPress());
    await search("失踪");
    expect(mocks.searchBooks).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      keyword: "失踪", page: 1,
      sources: ["测试书库", "别的书"],
    }));
    expect(content("船上有三名失踪的船员。")).toBeDefined();
    expect(mocks.navigate).not.toHaveBeenCalled();
    await act(async () => button("阅读本章").props.onPress());
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("BookReader", {
      datasetId: "book-a",
      itemKey: "volume-1",
      title: "第一卷",
      bookTitle: "测试书库",
      initialChapterId: "chapter:3",
      initialText: "失踪",
    });
  });

  it("falls back to the source label when the index still uses legacy dataset ids", async () => {
    mocks.loadBooks.mockResolvedValue([
      { datasetId: "ce-shi-shu-ku", title: "测试书库", indexObject: "idx.jox", type: "book" },
    ]);
    mocks.searchBooks.mockResolvedValue({
      results: [{ ...bookResult, datasetId: "book-ce-shi-shu-ku", itemId: "book-ce-shi-shu-ku:volume-1" }],
      total: 1,
    });
    await act(async () => button("书籍").props.onPress());
    await search("失踪");
    await act(async () => button("阅读本章").props.onPress());
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("BookReader", expect.objectContaining({
      datasetId: "ce-shi-shu-ku",
      itemKey: "volume-1",
    }));
  });

  it("reports an empty catalog without calling the search endpoint", async () => {
    await act(async () => button("书籍").props.onPress());
    await search("失踪");
    expect(mocks.searchBooks).not.toHaveBeenCalled();
    expect(content("没有找到相关结果")).toBeDefined();
  });
});
