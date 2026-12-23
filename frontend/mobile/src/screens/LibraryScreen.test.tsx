import { ARCHIVE_PUBLICATIONS, getLatestRmrbAvailableDate } from "@jojo/content";
import { type ComponentProps, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryScreen } from "./LibraryScreen";
import { BookDetailsScreen } from "./BookDetailsScreen";
import { BookshelfScreen } from "./BookshelfScreen";
import { BookCoverCard } from "../components/BookCoverCard";
import type { MobileBook } from "../lib/books";

const mocks = vi.hoisted(() => ({
  eInk: false,
  navigate: vi.fn(),
  user: { id: "reader" } as { id: string } | null,
  loadBooks: vi.fn(async (): Promise<MobileBook[]> => []),
  loadShelf: vi.fn(async (_options?: import("../account/bookshelfCache").BookshelfLoadOptions): Promise<import("../account/accountData").MobileBookshelfEntry[]> => []),
  setShelf: vi.fn(async () => undefined),
  volumes: vi.fn(async () => [{ itemId: "test:full", itemKey: "full", title: "测试书", order: 0, manifestObject: "test.jox" }]),
  openTarget: vi.fn(),
  recentIssues: [] as Array<{ publication: string; issueId: string; currentPage: number }>,
}));

vi.mock("react-native", async () => {
  const { createElement, Fragment } = await import("react");
  return {
    ActivityIndicator: "progress", Pressable: "button", Text: "span", TextInput: "input", View: "div", ScrollView: "nav",
    Modal: "dialog",
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    FlatList: ({ data, renderItem, keyExtractor }: {
      data: unknown[]; renderItem: (info: { item: unknown }) => ReactNode; keyExtractor: (item: unknown) => string;
    }) => createElement("section", null, data.map((item) =>
      createElement(Fragment, { key: keyExtractor(item) }, renderItem({ item })))),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFillObject: {} },
    Platform: { OS: "android", select: (values: { android: string }) => values.android },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});
vi.mock("@expo/vector-icons/Ionicons", () => ({ default: "i" }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "time" }));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useNavigation: () => ({ navigate: mocks.navigate }), useFocusEffect: (callback: () => () => void) => useEffect(callback, [callback]) };
});
vi.mock("../account/auth", () => ({ useMobileAuthStore: (select: (state: { user: typeof mocks.user }) => unknown) => select({ user: mocks.user }) }));
vi.mock("../account/accountData", () => ({ loadMobileBookshelf: mocks.loadShelf, setMobileBookshelf: mocks.setShelf }));
// Download persistence is covered by offline/bookshelf and repository tests.
vi.mock("../offline/books", () => ({
  startMobileOfflineAccountSync: vi.fn(),
  mobileOfflineBooks: { download: vi.fn(), remove: vi.fn() },
  useMobileOfflineBooksStore: (select: (state: unknown) => unknown) => select({ books: [], loading: false, error: "" }),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "main", useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../config/appVariant", () => ({ get IS_EINK_RELEASE() { return mocks.eInk; } }));
vi.mock("../components/BookCoverCard", () => ({ BookCoverCard: "book-card" }));
vi.mock("../components/PeriodicalCoverCard", () => ({ PeriodicalCoverCard: "article" }));
vi.mock("../components/ScreenHeader", () => ({ ScreenHeader: "header" }));
vi.mock("../lib/books", async () => ({
  loadMobileBooks: () => mocks.loadBooks(), loadMobileBookVolumes: mocks.volumes, resolveMobileBookOpenTarget: mocks.openTarget,
  fuzzyBookTitleScore: (await import("@jojo/content/book-title-search")).fuzzyBookTitleScore,
}));
vi.mock("../lib/periodicals", () => ({
  PERIODICAL_BOOKSHELF_ITEM_ID: "periodical",
  loadMobilePeriodicals: async () => [...ARCHIVE_PUBLICATIONS],
  loadMobileDatasetCover: async () => undefined,
}));
vi.mock("../lib/haptics", () => ({ impactHaptic: vi.fn() }));
vi.mock("../store/mobileStore", () => ({
  useMobileStore: (select: (state: { hapticsEnabled: boolean; recentBooks: unknown[]; recentIssues: unknown[] }) => unknown) => select({ hapticsEnabled: false, recentBooks: [], recentIssues: mocks.recentIssues }),
}));

let view: ReactTestRenderer | undefined;
describe("offline bookshelf screen", () => {
  it("waits for source classification before displaying cloud shelf entries", async () => {
    mocks.loadBooks.mockReturnValueOnce(new Promise(() => undefined));
    mocks.loadShelf.mockResolvedValue([{ datasetId: "book", itemId: "book:full", title: "本地书籍" }]);
    const props = { navigation: { navigate: mocks.navigate, goBack() {} } } as unknown as ComponentProps<typeof BookshelfScreen>;
    await act(async () => { view = create(<BookshelfScreen {...props} />); });
    expect(view!.root.findAllByType(BookCoverCard)).toHaveLength(0);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("keeps the shelf visible after a background synchronization error", async () => {
    mocks.loadBooks.mockResolvedValue([{ datasetId: "book", type: "book", title: "本地书籍", indexObject: "index.jox" }]);
    let callbacks: import("../account/bookshelfCache").BookshelfLoadOptions | undefined;
    mocks.loadShelf.mockImplementationOnce(async (options) => { callbacks = options; return [{ datasetId: "book", itemId: "book:full", title: "本地书籍" }]; });
    const props = { navigation: { navigate: mocks.navigate, goBack() {} } } as unknown as ComponentProps<typeof BookshelfScreen>;
    await act(async () => { view = create(<BookshelfScreen {...props} />); });
    await act(async () => callbacks?.onError?.(new Error("offline")));
    expect(view!.root.findByType(BookCoverCard).props.title).toBe("本地书籍");
    await act(async () => callbacks?.onUpdate?.([]));
    expect(view!.root.findAllByType(BookCoverCard)).toHaveLength(0);
  });
});
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.loadBooks.mockResolvedValue([]);
  mocks.user = { id: "reader" };
  mocks.loadShelf.mockResolvedValue([]);
  mocks.setShelf.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (view) await act(async () => view!.unmount());
  view = undefined;
});

describe.each([false, true])("library direct periodical entry (eInk=%s)", (eInk) => {
  beforeEach(() => { mocks.eInk = eInk; mocks.recentIssues.length = 0; });

  it("opens newspapers and magazines directly without a date action or modal", async () => {
    await act(async () => { view = create(<LibraryScreen />); });
    const cards = view!.root.findAllByType("article");
    expect(cards).toHaveLength(ARCHIVE_PUBLICATIONS.length);
    for (const card of cards) {
      expect(card.props).not.toHaveProperty("onPickDate");
      await act(async () => card.props.onOpen());
      const publication = card.props.publication;
      expect(mocks.navigate).toHaveBeenLastCalledWith("Reader", {
        publication: publication.id,
        issueId: publication.id === "rmrb" ? getLatestRmrbAvailableDate() : publication.defaultIssueId,
      });
    }
    expect(mocks.navigate).toHaveBeenCalledTimes(ARCHIVE_PUBLICATIONS.length);
    expect(view!.root.findAllByType("dialog")).toHaveLength(0);
    expect(view!.root.findAllByType("time")).toHaveLength(0);
  });

  it("reopens a periodical at the last page read from the library", async () => {
    const publication = ARCHIVE_PUBLICATIONS.find((item) => item.id === "ckxx")!;
    mocks.recentIssues.push({ publication: "ckxx", issueId: publication.defaultIssueId, currentPage: 4 });
    await act(async () => { view = create(<LibraryScreen />); });
    const card = view!.root.findAllByType("article").find((item) => item.props.publication.id === "ckxx")!;
    await act(async () => card.props.onOpen());
    expect(mocks.navigate).toHaveBeenLastCalledWith("Reader", {
      publication: "ckxx",
      issueId: publication.defaultIssueId,
      page: 4,
    });
  });

  it("still opens a newspaper when the book catalog fails to load", async () => {
    mocks.loadBooks.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { view = create(<LibraryScreen />); });
    expect(view!.root.findByProps({ accessibilityRole: "alert" }).props.children).toContain("报刊仍可正常使用");
    const card = view!.root.findAllByType("article").find((item) => item.props.publication.id === "ckxx")!;
    await act(async () => card.props.onOpen());
    expect(mocks.navigate).toHaveBeenCalledWith("Reader", { publication: "ckxx", issueId: card.props.publication.defaultIssueId });
    expect(view!.root.findAllByType("dialog")).toHaveLength(0);
  });

  it.each(["mao", "maozedong", "mzd"])("matches pinyin %s in the library and volume list", async (query) => {
    const mao: MobileBook = { datasetId: "mao", title: "毛泽东文集", itemCount: 2, type: "book-series", indexObject: "mao.jox" };
    mocks.loadBooks.mockResolvedValue([
      mao,
      { datasetId: "other", title: "青年政治经济学读本", itemCount: 1, type: "book", indexObject: "other.jox" },
    ]);
    await act(async () => { view = create(<LibraryScreen />); });
    await act(async () => view!.root.findByProps({ accessibilityLabel: "搜索馆藏" }).props.onChangeText(query));
    expect(view!.root.findAllByType(BookCoverCard).map((card) => card.props.title)).toEqual(["毛泽东文集"]);
    expect(view!.root.findAllByType("article")).toHaveLength(0);

    mocks.volumes.mockResolvedValueOnce([
      { itemId: "mao:first", itemKey: "first", title: "毛泽东文集 第一卷", order: 1, manifestObject: "first.jox" },
      { itemId: "mao:other", itemKey: "other", title: "青年政治经济学读本", order: 2, manifestObject: "other.jox" },
    ]);
    const props = { route: { params: { book: mao } }, navigation: { navigate: mocks.navigate, goBack: vi.fn() } } as unknown as ComponentProps<typeof BookDetailsScreen>;
    await act(async () => { view!.update(<BookDetailsScreen {...props} />); });
    await act(async () => view!.root.findByProps({ accessibilityLabel: "搜索本书分卷" }).props.onChangeText(query));
    expect(view!.root.findAllByType(BookCoverCard).map((card) => card.props.title)).toEqual(["毛泽东文集 第一卷"]);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  const book: MobileBook = { datasetId: "test", title: "测试书", itemCount: 1, type: "book", indexObject: "test.jox" };
  async function press(label: string) {
    const matches = view!.root.findAllByProps({ accessibilityLabel: label });
    expect(matches.length).toBeGreaterThan(0);
    await act(async () => matches.at(-1)!.props.onPress());
  }

  it("keeps the pressed book visibly busy until its directory is ready", async () => {
    let finish!: (value: { screen: "BookDetails"; book: MobileBook }) => void;
    mocks.openTarget.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    mocks.loadBooks.mockResolvedValue([book]);
    await act(async () => { view = create(<LibraryScreen />); });
    await act(async () => view!.root.findByType(BookCoverCard).props.onPress());
    expect(view!.root.findByType(BookCoverCard).props.busy).toBe(true);
    expect(mocks.navigate).not.toHaveBeenCalled();
    await act(async () => finish({ screen: "BookDetails", book }));
    expect(view!.root.findByType(BookCoverCard).props.busy).toBe(false);
    expect(mocks.navigate).toHaveBeenCalledWith("BookDetails", { book });
  });

  it("adds and removes a book from the library with one shelf read for the whole grid", async () => {
    mocks.loadBooks.mockResolvedValue([book]);
    await act(async () => { view = create(<LibraryScreen />); });
    expect(mocks.loadShelf).toHaveBeenCalledOnce();
    await press("加入书架");
    expect(mocks.setShelf).toHaveBeenCalledWith({ datasetId: "test", itemId: "test:full", title: "测试书", added: true });
    await press("移出书架");
    expect(mocks.setShelf).toHaveBeenLastCalledWith({ datasetId: "test", itemId: "test:full", title: "测试书", added: false });
  });

  it("keeps a guest's entry visible and routes to login without a shelf write", async () => {
    mocks.user = null;
    mocks.loadBooks.mockResolvedValue([book]);
    await act(async () => { view = create(<LibraryScreen />); });
    await press("加入书架");
    expect(mocks.navigate).toHaveBeenCalledWith("Account");
    expect(mocks.loadShelf).not.toHaveBeenCalled();
    expect(mocks.setShelf).not.toHaveBeenCalled();
  });

  it("lets a reader choose a series volume and add it from the volume page", async () => {
    const series = { ...book, itemCount: 2 };
    mocks.loadBooks.mockResolvedValue([series]);
    await act(async () => { view = create(<LibraryScreen />); });
    await press("选择分册");
    expect(mocks.navigate).toHaveBeenCalledWith("BookDetails", { book: series });
    expect(mocks.setShelf).not.toHaveBeenCalled();
    const props = { route: { params: { book: series } }, navigation: { navigate: mocks.navigate } } as unknown as ComponentProps<typeof BookDetailsScreen>;
    await act(async () => { view!.update(<BookDetailsScreen {...props} />); });
    await press("加入书架");
    expect(mocks.setShelf).toHaveBeenCalledWith({ datasetId: "test", itemId: "test:full", title: "测试书", added: true });
  });

  it("retries failed shelf lookup instead of permanently disabling the entry", async () => {
    mocks.loadBooks.mockResolvedValue([book]);
    mocks.loadShelf.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { view = create(<LibraryScreen />); });
    await press("加入书架");
    expect(mocks.loadShelf).toHaveBeenCalledTimes(2);
    expect(mocks.setShelf).toHaveBeenCalledOnce();
    expect(view!.root.findAllByProps({ accessibilityRole: "alert" })).toHaveLength(0);
  });

  it("hides category popup on all-types and untagged periodicals tabs, and filters dynamically on books", async () => {
    const bookA: MobileBook = {
      datasetId: "mao-xuan",
      title: "毛泽东选集",
      itemCount: 4,
      type: "book-series",
      indexObject: "mao.jox",
      tags: { types: ["图书"], themes: ["马列毛经典"], labels: ["重点文献"] },
    };
    const bookB: MobileBook = {
      datasetId: "capital",
      title: "资本论",
      itemCount: 3,
      type: "book-series",
      indexObject: "capital.jox",
      tags: { types: ["图书"], themes: ["政治经济学"], labels: ["马克思原著"] },
    };
    mocks.loadBooks.mockResolvedValue([bookA, bookB]);

    await act(async () => { view = create(<LibraryScreen />); });
    expect(view!.root.findAllByProps({ accessibilityLabel: "分类筛选：全部分类" })).toHaveLength(0);

    const tabs = view!.root.findAllByProps({ accessibilityRole: "tab" });
    await act(async () => { tabs[1]!.props.onPress(); });
    expect(view!.root.findAllByProps({ accessibilityLabel: "分类筛选：全部分类" })).toHaveLength(0);

    await act(async () => { tabs[2]!.props.onPress(); });
    const trigger = view!.root.findByProps({ accessibilityLabel: "分类筛选：全部分类" });
    await act(async () => { trigger.props.onPress(); });
    expect(view!.root.findAllByProps({ accessibilityLabel: "重点文献" })).toHaveLength(0);
    expect(view!.root.findAllByType("span").some((node) => typeof node.props.children === "string" && /\d+ 种/.test(node.props.children))).toBe(false);

    await act(async () => { view!.root.findByProps({ accessibilityLabel: "政治经济学" }).props.onPress(); });
    expect(view!.root.findAllByType(BookCoverCard).map((card) => card.props.title)).toEqual(["资本论"]);

    await act(async () => { view!.root.findByProps({ accessibilityLabel: "分类筛选：政治经济学" }).props.onPress(); });
    await act(async () => { view!.root.findByProps({ accessibilityLabel: "全部分类" }).props.onPress(); });
    expect(view!.root.findAllByType(BookCoverCard).map((card) => card.props.title)).toEqual(["毛泽东选集", "资本论"]);
  });

  it("passes card tags matching Web rules and renders tags on BookDetailsScreen", async () => {
    const taggedBook: MobileBook = {
      datasetId: "mao-xuan",
      title: "毛泽东选集",
      itemCount: 4,
      type: "book-series",
      indexObject: "mao.jox",
      tags: { types: ["图书"], themes: ["马列毛经典"], labels: ["重点文献"] },
    };
    const untaggedBook: MobileBook = {
      datasetId: "plain",
      title: "无标签书",
      itemCount: 1,
      type: "book",
      indexObject: "plain.jox",
    };
    mocks.loadBooks.mockResolvedValue([taggedBook, untaggedBook]);

    await act(async () => { view = create(<LibraryScreen />); });
    const allBookCards = view!.root.findAllByType(BookCoverCard);
    expect(allBookCards.find((card) => card.props.title === "毛泽东选集")?.props.tags).toEqual({
      typeTag: "",
      themes: ["马列毛经典"],
      labels: ["重点文献"],
    });
    expect(allBookCards.find((card) => card.props.title === "无标签书")?.props.tags).toEqual({
      typeTag: "图书",
      themes: [],
      labels: [],
    });
    const rmrbCard = view!.root.findAllByType("article").find((card) => card.props.publication.id === "rmrb");
    expect(rmrbCard?.props.tags).toEqual({ typeTag: "报纸", themes: [], labels: [] });

    const tabs = view!.root.findAllByProps({ accessibilityRole: "tab" });
    await act(async () => { tabs[2]!.props.onPress(); });
    const bookTabCards = view!.root.findAllByType(BookCoverCard);
    expect(bookTabCards.find((card) => card.props.title === "毛泽东选集")?.props.tags).toEqual({
      typeTag: "",
      themes: ["马列毛经典"],
      labels: ["重点文献"],
    });
    expect(bookTabCards.find((card) => card.props.title === "无标签书")?.props.tags).toEqual({
      typeTag: "",
      themes: [],
      labels: [],
    });

    const props = { route: { params: { book: taggedBook } }, navigation: { navigate: mocks.navigate, goBack: vi.fn() } } as unknown as ComponentProps<typeof BookDetailsScreen>;
    await act(async () => { view!.update(<BookDetailsScreen {...props} />); });
    const textValues = view!.root.findAllByType("span").map((node) => node.props.children);
    expect(textValues).toContain("图书");
    expect(textValues).toContain("马列毛经典");
    expect(textValues).toContain("重点文献");
  });

  it("allows adding periodicals to bookshelf from LibraryScreen and opening/removing them on BookshelfScreen", async () => {
    await act(async () => { view = create(<LibraryScreen />); });
    const tabs = view!.root.findAllByProps({ accessibilityRole: "tab" });
    await act(async () => { tabs[1]!.props.onPress(); });

    const shelfButtons = view!.root.findAllByProps({ accessibilityLabel: "加入书架" });
    expect(shelfButtons.length).toBeGreaterThan(0);
    await act(async () => { shelfButtons[0]!.props.onPress(); });
    expect(mocks.setShelf).toHaveBeenCalledWith({
      datasetId: "rmrb",
      itemId: "periodical",
      title: "人民日报",
      added: true,
    });

    await act(async () => { view?.unmount(); });
    mocks.loadShelf.mockResolvedValue([{ datasetId: "rmrb", itemId: "periodical", title: "人民日报" }]);
    const props = { navigation: { navigate: mocks.navigate, goBack() {} } } as unknown as ComponentProps<typeof BookshelfScreen>;
    await act(async () => { view = create(<BookshelfScreen {...props} />); });
    const card = view!.root.findByType("article" as never);
    await act(async () => { card.props.onOpen(); });
    expect(mocks.navigate).toHaveBeenCalledWith("Reader", expect.objectContaining({
      publication: "rmrb",
      issueId: getLatestRmrbAvailableDate(),
    }));
  });
});
