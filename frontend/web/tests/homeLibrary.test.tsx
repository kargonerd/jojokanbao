import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { useAccountSessionStore } from "../src/account/session";
import { useRecentReadingStore } from "../src/library/recentReadingStore";

const catalogMocks = vi.hoisted(() => ({
  loadBookCoverUrl: vi.fn(),
  loadCatalog: vi.fn(),
  loadItem: vi.fn(),
  downloadExport: vi.fn(),
  fetchJson: vi.fn(),
  fetchDecodedBytes: vi.fn(),
}));

const shelfMocks = vi.hoisted(() => ({
  loadBookshelf: vi.fn(),
  setBookshelf: vi.fn(),
}));

vi.mock("../src/rag/content", () => ({
  loadBookCoverUrl: catalogMocks.loadBookCoverUrl,
  loadCatalog: catalogMocks.loadCatalog,
  loadItem: catalogMocks.loadItem,
  downloadExport: catalogMocks.downloadExport,
}));

vi.mock("../src/archive/archiveClient", () => ({
  archiveClient: {
    fetchJson: catalogMocks.fetchJson,
    fetchDecodedBytes: catalogMocks.fetchDecodedBytes,
  },
}));

vi.mock("../src/archive/pages/ReaderPage", () => ({
  ReaderPage: () => <h1>报刊阅读器</h1>,
}));

vi.mock("../src/rag/pages/ReaderPage", () => ({
  ReaderPage: () => <h1>书籍阅读器</h1>,
}));

vi.mock("../src/rag/readerData", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/rag/readerData")>(),
  loadBookshelf: shelfMocks.loadBookshelf,
  setBookshelf: shelfMocks.setBookshelf,
}));

function renderAt(path: string) {
  window.history.replaceState({}, "", path);
  return render(<App />);
}

const DEFAULT_CATALOG = {
  formatVersion: "jojo-catalog/1",
  revision: 1,
  updatedAt: "2026-11-30T00:00:00Z",
  datasets: [
    {
      datasetId: "rmrb",
      type: "newspaper",
      title: "人民日报",
      language: "zh-CN",
      description: "中国共产党中央委员会机关报，完整记录新中国成立以来党史、时政方针与社会变迁。",
      yearsLabel: "1946 — 至今",
      yearRange: [1946, null],
      sortWeight: 100,
      tags: { types: ["报纸"] },
      capabilities: { pdf: true, text: true, ebook: false, search: true, ai: true },
      indexObject: "content/newspapers/rmrb/index.jox",
    },
    {
      datasetId: "mao",
      type: "book-series",
      title: "毛泽东文集",
      language: "zh-CN",
      itemCount: 2,
      indexObject: "content/books/mao/index.jox",
      yearRange: [1993, 1999],
      yearsLabel: "1993–1999",
      sortWeight: 70,
      tags: { types: ["图书"], themes: ["马列毛经典"], labels: ["毛泽东著作"] },
      capabilities: { ebook: true, pdf: false, text: false, search: true, ai: true },
      aiEnabled: true,
    },
    {
      datasetId: "solo",
      type: "book",
      title: "青年政治经济学读本",
      language: "zh-CN",
      description: "通俗介绍政治经济学基本概念。",
      itemCount: 1,
      indexObject: "content/books/solo/index.jox",
      yearRange: [1956, 1956],
      yearsLabel: "1956",
      sortWeight: 60,
      tags: { types: ["图书"], themes: ["政治经济学"], labels: ["通俗读本"] },
      capabilities: { ebook: true, pdf: false, text: false, search: false, ai: false },
      aiEnabled: false,
    },
    {
      datasetId: "restricted",
      type: "book",
      title: "登录后可见书籍",
      language: "zh-CN",
      itemCount: 1,
      indexObject: "content/books/restricted/index.jox",
      access: "authenticated",
      tags: { types: ["图书"], themes: ["党史文献"] },
      aiEnabled: true,
    },
  ],
};

function defaultIndexFor(indexObject: string) {
  if (indexObject === "content/books/solo/index.jox") {
    return {
      formatVersion: "jojo-delivery-index/1",
      revision: 1,
      datasetId: "solo",
      type: "book",
      title: "青年政治经济学读本",
      language: "zh-CN",
      items: [
        {
          itemKey: "full-book",
          itemId: "solo-full",
          order: 1,
          title: "青年政治经济学读本",
          manifestObject: "content/books/solo/full-book/manifest.jox",
          publicationStatus: "published",
        },
      ],
    };
  }
  if (indexObject === "content/newspapers/rmrb/index.jox") {
    return {
      formatVersion: "jojo-delivery-index/1",
      revision: 1,
      datasetId: "rmrb",
      type: "newspaper",
      title: "人民日报",
      language: "zh-CN",
      items: [],
      availability: {
        formatVersion: "jojo-periodical-availability/1",
        pdf: {
          format: "adaptive-calendar/1",
          startDate: "1946-05-15",
          endDate: "1976-09-30",
          default: "available",
          years: { "1976": { include: { months: ["09"] } } },
        },
        text: {
          format: "adaptive-calendar/1",
          startDate: "1946-05-15",
          endDate: "1976-09-30",
          default: "available",
          years: { "1976": { include: { dates: ["09-10"] } } },
        },
      },
    };
  }
  if (indexObject === "content/newspapers/xqn/index.jox") {
    return {
      formatVersion: "jojo-delivery-index/1",
      revision: 1,
      datasetId: "xqn",
      type: "magazine",
      title: "新青年",
      language: "zh-CN",
      items: [
        {
          itemKey: "191901",
          itemId: "xqn-191901",
          order: 1,
          title: "1919年第1期",
          groupLabel: "1919年",
          issueLabel: "第1期",
          manifestObject: "content/newspapers/xqn/191901/manifest.jox",
        },
        {
          itemKey: "192002",
          itemId: "xqn-192002",
          order: 2,
          title: "1920年第2期",
          groupLabel: "1920年",
          issueLabel: "第2期",
          manifestObject: "content/newspapers/xqn/192002/manifest.jox",
        },
      ],
    };
  }
  return {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "mao",
    type: "book-series",
    title: "毛泽东文集",
    language: "zh-CN",
    items: [
      {
        itemKey: "volume-1",
        itemId: "mao-1",
        order: 1,
        title: "毛泽东文集 第一卷",
        manifestObject: "content/books/mao/volume-1/manifest.jox",
        publicationStatus: "published",
      },
      {
        itemKey: "volume-2",
        itemId: "mao-2",
        order: 2,
        title: "毛泽东文集 第二卷",
        manifestObject: "content/books/mao/volume-2/manifest.jox",
        publicationStatus: "published",
      },
    ],
  };
}

beforeEach(() => {
  window.localStorage.clear();
  useAccountSessionStore.setState({ initialized: true, userId: null, displayName: null });

  useRecentReadingStore.setState({ items: [] });
  catalogMocks.loadBookCoverUrl.mockReset();
  catalogMocks.loadCatalog.mockReset();
  catalogMocks.loadItem.mockReset();
  catalogMocks.downloadExport.mockReset();
  catalogMocks.fetchJson.mockReset();
  catalogMocks.fetchDecodedBytes.mockReset();
  shelfMocks.loadBookshelf.mockReset();
  shelfMocks.setBookshelf.mockReset();
  catalogMocks.loadBookCoverUrl.mockResolvedValue(undefined);
  catalogMocks.loadCatalog.mockResolvedValue(DEFAULT_CATALOG);
  catalogMocks.loadItem.mockResolvedValue({
    dataset: { datasetId: "solo", title: "青年政治经济学读本", type: "book", indexObject: "content/books/solo/index.jox" },
    item: { itemKey: "full-book", itemId: "solo-full", order: 1, title: "青年政治经济学读本", manifestObject: "content/books/solo/full-book/manifest.jox" },
    manifest: {
      formatVersion: "jojo-item-manifest/1",
      revision: 1,
      itemId: "solo-full",
      datasetId: "solo",
      itemKey: "full-book",
      title: "青年政治经济学读本",
      language: "zh-CN",
      assets: [],
      exports: [{ id: "export:epub", role: "export", kind: "epub", objectKey: "content/books/solo/book.epub" }],
      content: { chapters: [{ id: "ch-1", title: "第一章 劳动与价值", blocks: [] }] },
    },
  });
  catalogMocks.downloadExport.mockResolvedValue(undefined);
  catalogMocks.fetchJson.mockImplementation(async (objectKey: string) => defaultIndexFor(objectKey));
  shelfMocks.loadBookshelf.mockResolvedValue([]);
  shelfMocks.setBookshelf.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("app homepage", () => {
  it("keeps the global navigation focused on the public reading tools", () => {
    renderAt("/");

    const navigation = screen.getByRole("navigation", { name: "主导航" });
    expect(navigation).toBeTruthy();
    expect(within(navigation).getByRole("link", { name: "首页" }).className).toContain("is-active");
    expect(within(navigation).queryByRole("link", { name: "书架" })).toBeNull();
    expect(within(navigation).getByRole("link", { name: "资料库" })).toBeTruthy();
    expect(within(navigation).getByRole("link", { name: "搜索" })).toBeTruthy();
    expect(within(navigation).getByRole("link", { name: "关于" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "登录" }).getAttribute("href")).toBe("/account");
    expect(screen.queryByText("Agent")).toBeNull();
    expect(screen.queryByText("新闻")).toBeNull();
  });

  it("keeps notifications and account actions inside the reader menu", async () => {
    renderAt("/");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "长鯙-WUP" }));

    const navigation = screen.getByRole("navigation", { name: "主导航" });
    expect(within(navigation).queryByRole("link", { name: /通知/ })).toBeNull();
    const account = screen.getByRole("button", { name: /长鯙-WUP，账号菜单/ });
    expect(account.querySelector(".app-account-mark")).toBeNull();
    expect(account.querySelector(".app-account-caret")).toBeNull();
    fireEvent.click(account);

    const menu = await screen.findByRole("menu", { name: "读者菜单" });
    expect(within(menu).getByRole("menuitem", { name: /通知/ }).getAttribute("href")).toBe("/notifications");
    expect(within(menu).getByRole("menuitem", { name: /我的书架/ }).getAttribute("href")).toBe("/bookshelf");
    expect(within(menu).getByRole("menuitem", { name: "账号" }).getAttribute("href")).toBe("/account");
    expect(within(menu).getByRole("menuitem", { name: "退出登录" })).toBeTruthy();
    expect(within(menu).queryByText("JOJO 读者账号")).toBeNull();
    expect(within(menu).queryByText("收藏的书")).toBeNull();
    expect(within(menu).queryByText("查看资料")).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "读者菜单" })).toBeNull();
  });

  it("shows a truthful empty state until something has been opened", async () => {
    renderAt("/");
    await act(async () => { await vi.dynamicImportSettled(); });

    expect(await screen.findByText("还没有阅读记录")).toBeTruthy();
    expect(screen.queryByText("今日一读")).toBeNull();
    expect(screen.getByLabelText("每日语录").className).toContain("daily-quote-footnote");
    expect(screen.getByRole("link", { name: /^去资料库\s*→$/ }).getAttribute("href")).toBe("/library");
  });

  it("lets readers choose a periodical or book title and offers a fulltext search shortcut", async () => {
    renderAt("/");
    const input = await screen.findByRole("searchbox", { name: "搜索资料" });
    await waitFor(() => expect(catalogMocks.loadCatalog).toHaveBeenCalled());
    fireEvent.change(input, { target: { value: "毛文集" } });
    const book = await screen.findByRole("link", { name: /毛泽东文集/ });
    expect(within(book).getByText("图书")).toBeTruthy();
    expect(screen.getByRole("link", { name: /在全文检索中搜“毛文集”/ }).getAttribute("href")).toBe("/search?keyword=%E6%AF%9B%E6%96%87%E9%9B%86");
    fireEvent.submit(screen.getByRole("search"));
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("region", { name: "馆藏匹配结果" })).toBeTruthy();
    expect(document.activeElement).not.toBe(input);
    fireEvent.click(book);
    await waitFor(() => expect(window.location.pathname).toBe("/library/mao"));
  });

  it("matches periodicals in the unified homepage search dropdown", async () => {
    renderAt("/");
    const input = await screen.findByRole("searchbox", { name: "搜索资料" });
    fireEvent.change(input, { target: { value: "人民日报" } });
    const paper = await screen.findByRole("link", { name: /^报纸\s*人民日报/ });
    expect(within(paper).getByText("报纸")).toBeTruthy();
    expect(paper.getAttribute("href")).toBe("/library/rmrb?returnTo=%2F");
  });

  it.each(["mao", "mzd"])("matches pinyin query %s while preserving book visibility", async (query) => {
    catalogMocks.loadCatalog.mockResolvedValue({
      formatVersion: 1,
      datasets: [
        { datasetId: "mao", title: "毛泽东文集", type: "book-series", language: "zh-CN", itemCount: 2, indexObject: "content/books/mao/index.jox" },
        { datasetId: "solo", title: "青年政治经济学读本", type: "book", language: "zh-CN", itemCount: 1, indexObject: "content/books/solo/index.jox" },
        { datasetId: "restricted-mao", title: "毛泽东研究资料", type: "book", language: "zh-CN", itemCount: 1, indexObject: "content/books/restricted-mao/index.jox", access: "authenticated" },
      ],
    });
    renderAt("/");
    fireEvent.change(await screen.findByRole("searchbox", { name: "搜索资料" }), { target: { value: query } });

    const book = await screen.findByRole("link", { name: /毛泽东文集/ });
    expect(book.getAttribute("href")).toBe("/library/mao?returnTo=%2F");
    expect(screen.queryByRole("link", { name: /青年政治经济学读本/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /毛泽东研究资料/ })).toBeNull();
    expect(screen.queryByText(/没有找到相近资料/)).toBeNull();

    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));
    expect(await screen.findByRole("link", { name: /毛泽东研究资料/ })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "搜索资料" }).value).toBe(query);
  });

  it("dismisses title suggestions outside the search area and reopens them on focus", async () => {
    renderAt("/");
    const input = await screen.findByRole("searchbox", { name: "搜索资料" });
    fireEvent.change(input, { target: { value: "毛文集" } });
    const book = await screen.findByRole("link", { name: /毛泽东文集/ });
    fireEvent.pointerDown(book);
    expect(screen.getByRole("region", { name: "馆藏匹配结果" })).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("heading", { name: "继续阅读" }));
    expect(screen.queryByRole("region", { name: "馆藏匹配结果" })).toBeNull();
    expect((input as HTMLInputElement).value).toBe("毛文集");
    fireEvent.focus(input);
    expect(screen.getByRole("link", { name: /毛泽东文集/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "馆藏匹配结果" })).toBeNull();
  });

  it("distinguishes a loading or failed catalog from no matches and retries the current query", async () => {
    let rejectCatalog!: (reason: Error) => void;
    catalogMocks.loadCatalog.mockImplementationOnce(() => new Promise((_, reject) => { rejectCatalog = reject; }));
    renderAt("/");
    fireEvent.change(await screen.findByRole("searchbox", { name: "搜索资料" }), { target: { value: "毛文集" } });
    expect(screen.getByRole("status").textContent).toContain("正在载入馆藏目录");
    expect(screen.queryByText(/没有找到相近资料/)).toBeNull();

    await act(async () => rejectCatalog(new Error("offline")));
    expect(screen.getByRole("alert").textContent).toContain("馆藏目录暂时无法载入");
    expect(screen.queryByText(/没有找到相近资料/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新载入" }));

    expect(await screen.findByRole("link", { name: /毛泽东文集/ })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "搜索资料" }).value).toBe("毛文集");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(catalogMocks.loadCatalog).toHaveBeenCalledTimes(2);
  });

  it("only shows no matches after the catalog has loaded successfully", async () => {
    catalogMocks.loadCatalog.mockResolvedValue({ formatVersion: 1, datasets: [] });
    renderAt("/");
    fireEvent.change(await screen.findByRole("searchbox", { name: "搜索资料" }), { target: { value: "不存在的书名" } });
    expect(await screen.findByText("没有找到相近资料，请换个关键词或尝试全文检索。")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps existing reading records recoverable when the visibility catalog fails", async () => {
    catalogMocks.loadCatalog.mockRejectedValueOnce(new Error("offline"));
    useRecentReadingStore.setState({ items: [{
      id: "book:solo:full-book", kind: "book", datasetId: "solo", itemKey: "full-book",
      title: "青年政治经济学读本", subtitle: "第一章", href: "/book/solo/full-book",
      progress: 40, updatedAt: Date.now(),
    }] });
    renderAt("/");
    expect(await screen.findByText("暂时无法恢复阅读记录")).toBeTruthy();
    expect(screen.queryByText("还没有阅读记录")).toBeNull();
    expect(screen.queryByRole("link", { name: /青年政治经济学读本/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试恢复" }));
    expect(await screen.findByRole("link", { name: /青年政治经济学读本/ })).toBeTruthy();
    expect(screen.queryByText("暂时无法恢复阅读记录")).toBeNull();
  });

  it("keeps the homepage focused on continuing to read", async () => {
    renderAt("/");

    expect(await screen.findByRole("heading", { name: "继续阅读" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "我的书架" })).toBeNull();
    expect(screen.getByRole("link", { name: "客户端" }).getAttribute("href")).toBe("/download");
    expect(screen.getByRole("link", { name: "我的书架" }).getAttribute("href")).toBe("/bookshelf");
    expect(shelfMocks.loadBookshelf).not.toHaveBeenCalled();
  });

  it("opens the personal bookshelf as a separate page", async () => {
    renderAt("/bookshelf");
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(await screen.findByRole("heading", { name: "书架" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "我的书架" })).toBeNull();
    expect(screen.getByText("登录后查看你的书架")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^登录\s*→$/ }).getAttribute("href")).toBe("/account?returnTo=%2Fbookshelf");
    expect(within(screen.getByRole("navigation", { name: "主导航" })).queryByRole("link", { name: "书架" })).toBeNull();
  });

  it("loads and manages the signed-in reader's bookshelf", async () => {
    shelfMocks.loadBookshelf.mockResolvedValue([
      { datasetId: "mao", itemId: "volume-1", title: "毛泽东文集 第一卷" },
    ]);

    renderAt("/bookshelf");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));

    const book = await screen.findByRole("link", { name: /毛泽东文集 第一卷/ });
    expect(book.getAttribute("href")).toBe("/book/mao/volume-1");
    expect(screen.queryByText("1 项收藏，最近加入的排在前面")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "移出书架：毛泽东文集 第一卷" }));
    await waitFor(() => expect(shelfMocks.setBookshelf).toHaveBeenCalledWith({
      datasetId: "mao",
      itemId: "volume-1",
      title: "毛泽东文集 第一卷",
      added: false,
    }));
    expect(await screen.findByText("书架还是空的")).toBeTruthy();
  });

  it("clears the previous reader's shelf on account changes and ignores results after logout", async () => {
    const firstBook = { datasetId: "mao", itemId: "volume-1", title: "第一位读者的收藏" };
    const secondBook = { datasetId: "solo", itemId: "full-book", title: "第二位读者的收藏" };
    let finishSecond!: (items: typeof firstBook[]) => void;
    shelfMocks.loadBookshelf.mockResolvedValueOnce([firstBook]).mockImplementationOnce(() =>
      new Promise<typeof firstBook[]>((resolve) => { finishSecond = resolve; }),
    );
    renderAt("/bookshelf");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1" }));
    await screen.findByRole("link", { name: /第一位读者的收藏/ });
    act(() => useAccountSessionStore.setState({ userId: "reader-2" }));
    expect(screen.queryByRole("link", { name: /第一位读者的收藏/ })).toBeNull();
    act(() => useAccountSessionStore.setState({ userId: null }));
    await act(async () => finishSecond([secondBook]));
    expect(screen.queryByRole("link", { name: /第二位读者的收藏/ })).toBeNull();
    expect(screen.getByText("登录后查看你的书架")).toBeTruthy();
  });

  it("keeps search and feedback inside the new app navigation", async () => {
    const searchView = renderAt("/search");
    expect(within(screen.getByRole("navigation", { name: "主导航" })).getByRole("link", { name: "搜索" }).className).toContain("is-active");
    expect(screen.getByRole("textbox", { name: "全文检索关键词" })).toBeTruthy();
    searchView.unmount();
    cleanup();

    renderAt("/support");
    expect(screen.getByRole("link", { name: "关于" }).className).toContain("is-active");
    expect(await screen.findByRole("heading", { name: "关于 JOJO 看报" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "版权说明" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "打开旧版 JOJO 看报" })).toBeNull();
    expect(screen.queryByRole("link", { name: "GitHub 查看源码" })).toBeNull();
  });

  it("keeps the app navigation when entering the newspaper archive", () => {
    renderAt("/archive");

    const navigation = screen.getByRole("navigation", { name: "主导航" });
    expect(within(navigation).getByRole("link", { name: "首页" }).getAttribute("href")).toBe("/");
    expect(within(navigation).getByRole("link", { name: "资料库" })).toBeTruthy();
    expect(within(navigation).queryByText("报纸")).toBeNull();
    expect(within(navigation).queryByText("杂志")).toBeNull();
  });

  it("loads the real book cover for an existing recent-reading record", async () => {
    catalogMocks.loadBookCoverUrl.mockResolvedValue("blob:book-cover");
    useRecentReadingStore.setState({
      items: [{
        id: "book:mao:volume-1",
        kind: "book",
        title: "毛泽东文集 第一卷",
        subtitle: "毛泽东文集",
        href: "/book/mao/volume-1",
        progress: 0,
        updatedAt: Date.now(),
      }],
    });

    renderAt("/");

    await waitFor(() => expect(catalogMocks.loadBookCoverUrl).toHaveBeenCalledWith("mao", "volume-1"));
    const card = await screen.findByRole("link", { name: /毛泽东文集 第一卷/ });
    await waitFor(() => expect(card.querySelector("img")?.getAttribute("src")).toBe("blob:book-cover"));
  });

  it("shows the last book chapter once and keeps progress exclusive to books", async () => {
    catalogMocks.loadCatalog.mockResolvedValue({
      formatVersion: 1,
      datasets: [{ datasetId: "philosophy-new", title: "大众哲学", type: "book", language: "zh-CN", indexObject: "content/books/philosophy-new/index.jox" }],
    });
    useRecentReadingStore.setState({
      items: [
        {
          id: "book:philosophy-new:full-book",
          kind: "book",
          datasetId: "philosophy-new",
          itemKey: "full-book",
          title: "大众哲学",
          subtitle: "第六章 真理是怎样发现的",
          href: "/book/philosophy-new/full-book?chapter=chapter-6",
          progress: 38,
          updatedAt: 3,
        },
        {
          id: "book:philosophy-old:legacy",
          kind: "book",
          datasetId: "philosophy-old",
          itemKey: "legacy",
          title: "大众哲学",
          subtitle: "大众哲学",
          href: "/book/philosophy-old/legacy",
          progress: 0,
          updatedAt: 2,
        },
        {
          id: "periodical:rmrb",
          kind: "periodical",
          publicationId: "rmrb",
          title: "人民日报",
          subtitle: "1989 年 11 月 17 日 · 第 4 页",
          href: "/archive/rmrb/19891117#page-4",
          progress: 0,
          updatedAt: 1,
        },
      ],
    });

    renderAt("/");

    await waitFor(() => expect(screen.getAllByText("大众哲学")).toHaveLength(1));
    expect(screen.getByText("上次读到 · 第六章 真理是怎样发现的")).toBeTruthy();
    const book = screen.getByRole("link", { name: /大众哲学/ });
    expect(within(book).getByText("38%", { selector: "span" })).toBeTruthy();
    const newspaper = screen.getByRole("link", { name: /人民日报/ });
    expect(within(newspaper).getByText("1989 年 11 月 17 日 · 第 4 页")).toBeTruthy();
    expect(newspaper.querySelector("progress")).toBeNull();
    expect(within(newspaper).queryByText("0%")).toBeNull();
  });

  it("does not leak an authenticated book through signed-out recent reading", async () => {
    useRecentReadingStore.setState({
      items: [{
        id: "book:restricted:full-book",
        kind: "book",
        datasetId: "restricted",
        itemKey: "full-book",
        title: "登录后可见书籍",
        subtitle: "第一章",
        href: "/book/restricted/full-book",
        progress: 20,
        updatedAt: Date.now(),
      }],
    });

    renderAt("/");
    await waitFor(() => expect(catalogMocks.loadCatalog).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: /登录后可见书籍/ })).toBeNull();

    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));
    expect(await screen.findByRole("link", { name: /登录后可见书籍/ })).toBeTruthy();
  });
});

describe("app library", () => {
  it("keeps authenticated books out of the signed-out catalog while showing non-AI books", async () => {
    renderAt("/library?type=book");

    await screen.findByRole("link", { name: /毛泽东文集/ });
    expect(screen.getByRole("link", { name: /青年政治经济学读本/ })).toBeTruthy();
    expect(screen.queryByText("登录后可见书籍")).toBeNull();

    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));
    expect(await screen.findByRole("link", { name: /登录后可见书籍/ })).toBeTruthy();
  });

  it("redirects a signed-out direct catalog URL without loading restricted volumes", async () => {
    renderAt("/library/restricted");

    await waitFor(() => expect(window.location.pathname).toBe("/account"));
    expect(window.location.search).toBe("?returnTo=%2Flibrary%2Frestricted");
    expect(catalogMocks.fetchJson).not.toHaveBeenCalledWith("content/books/restricted/index.jox");
  });

  it("filters by multi-label content types and dynamic categories while hiding category filter on all-types or untagged tabs", async () => {
    catalogMocks.loadCatalog.mockResolvedValue({
      formatVersion: 1,
      datasets: [
        ...DEFAULT_CATALOG.datasets,
        {
          datasetId: "xqn",
          type: "magazine",
          title: "新青年",
          language: "zh-CN",
          description: "中国近现代史上最具影响力的革命期刊，后经整理合编为影印与图书合集。",
          itemCount: 12,
          indexObject: "content/newspapers/xqn/index.jox",
          yearRange: [1915, 1926],
          yearsLabel: "1915–1926",
          sortWeight: 88,
          tags: { types: ["期刊", "图书"], themes: ["党史文献"], labels: ["新文化运动", "原版期刊"] },
          capabilities: { pdf: true, text: false, search: false, ai: false, ebook: true },
        },
      ],
    });

    renderAt("/library");
    await screen.findByRole("link", { name: /新青年/ });
    expect(document.querySelector(".library-card-desc")).toBeNull();
    expect(document.querySelector(".library-badge.is-tone-umber")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "分类" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "分类" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "历史时期" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "排序" })).toBeNull();

    // Periodical tab with no themed items keeps category filters hidden.
    fireEvent.click(screen.getByRole("button", { name: "报纸" }));
    expect(screen.queryByRole("group", { name: "分类" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "分类" })).toBeNull();
    expect(screen.queryByText(/双轨/)).toBeNull();

    // Multi-label cross-listed dataset appears in both 期刊 and 图书.
    fireEvent.click(screen.getByRole("button", { name: "期刊" }));
    expect(screen.getByRole("link", { name: /新青年/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /毛泽东文集/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "图书" }));
    expect(screen.getByRole("link", { name: /新青年/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /毛泽东文集/ })).toBeTruthy();

    // Desktop left sidebar category buttons appear under 图书 without item-count clutter or display-only labels.
    expect(screen.queryByRole("button", { name: /新文化运动/ })).toBeNull();
    expect(screen.queryByText(/共 \d+ 种/)).toBeNull();
    expect(screen.getByRole("button", { name: "全部分类" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "党史文献" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "党史文献" }));
    expect(screen.getByRole("link", { name: /新青年/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /毛泽东文集/ })).toBeNull();

    // Mobile category Select stays synchronized and resets back to 全部分类.
    fireEvent.click(screen.getByRole("combobox", { name: "分类" }));
    expect(screen.queryByRole("option", { name: "新文化运动" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "全部分类" }));
    expect(screen.getByRole("link", { name: /毛泽东文集/ })).toBeTruthy();

    // Detail view still displays plain display-only labels.
    fireEvent.click(screen.getByRole("link", { name: /青年政治经济学读本/ }));
    expect(await screen.findByText("通俗读本")).toBeTruthy();
  });

  it("displays all theme tags on multi-category book cards and excludes JOJO Times news feeds", async () => {
    catalogMocks.loadCatalog.mockResolvedValue({
      formatVersion: 1,
      datasets: [
        {
          datasetId: "1844-nian-jing-ji-xue-zhe-xue-shou-gao",
          type: "book",
          title: "1844年经济学哲学手稿",
          language: "zh-CN",
          itemCount: 1,
          tags: { types: ["图书"], themes: ["马列毛经典", "哲学", "政治经济学"] },
          indexObject: "content/books/1844-nian-jing-ji-xue-zhe-xue-shou-gao/index.jox",
        },
        {
          datasetId: "news-ap",
          type: "newspaper",
          title: "AP News",
          language: "en",
          itemCount: 116,
          indexObject: "content/newspapers/ap/index.jox",
          publicationStatus: "published",
          access: "authenticated",
        },
      ],
    });
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));
    renderAt("/library?type=book");

    const card = await screen.findByRole("link", { name: /1844年经济学哲学手稿/ });
    expect(within(card).getByText("马列毛经典")).toBeTruthy();
    expect(within(card).getByText("哲学")).toBeTruthy();
    expect(within(card).getByText("政治经济学")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "报纸" }));
    expect(screen.queryByText("AP News")).toBeNull();
  });

  it("loads a direct periodical detail route without double-fetching index.jox", async () => {
    renderAt("/library/rmrb");
    await screen.findByRole("textbox", { name: "选择日期" });
    expect(catalogMocks.fetchJson).toHaveBeenCalledTimes(1);
    expect(catalogMocks.fetchJson).toHaveBeenCalledWith("content/newspapers/rmrb/index.jox");
  });

  it("opens a multi-volume collection detail view and toggles volumes without exposing Agent tabs", async () => {
    renderAt("/library?type=book");

    const collection = await screen.findByRole("link", { name: /毛泽东文集/ });
    await waitFor(() => expect(catalogMocks.loadBookCoverUrl).toHaveBeenCalledWith("mao", undefined));
    expect(screen.queryByText("人民日报")).toBeNull();
    expect(screen.queryByText("Agent")).toBeNull();
    expect(screen.queryByText("新闻")).toBeNull();

    fireEvent.click(collection);
    await waitFor(() => expect(window.location.pathname).toBe("/library/mao"));
    expect((await screen.findAllByText("毛泽东文集 第一卷")).length).toBeGreaterThan(0);
    expect(document.querySelector(".library-detail-desc")).toBeNull();
    expect(screen.queryByText(/已收录至 JOJO/)).toBeNull();
    expect(screen.getByRole("heading", { name: "全书分卷" })).toBeTruthy();
    expect(screen.queryByText(/共 \d+ 册/)).toBeNull();
    expect(catalogMocks.fetchJson).toHaveBeenCalledWith("content/books/mao/index.jox");
    expect(screen.getByRole("link", { name: "开始阅读（第一册）" }).getAttribute("href")).toBe("/book/mao/volume-1");
    expect(screen.getByRole("link", { name: "全文搜索" }).getAttribute("href")).toBe("/search?type=book&dataset=mao");
  });

  it("opens any single book in the unified detail view without auto-redirecting", async () => {
    renderAt("/library?type=book");

    const single = await screen.findByRole("link", { name: /青年政治经济学读本/ });
    fireEvent.click(single);

    await waitFor(() => expect(window.location.pathname).toBe("/library/solo"));
    expect(await screen.findByRole("heading", { name: "青年政治经济学读本" })).toBeTruthy();
    expect(document.querySelector(".library-detail-desc")?.textContent).toBe("通俗介绍政治经济学基本概念。");
    expect(screen.getByRole("link", { name: "开始阅读" }).getAttribute("href")).toBe("/book/solo/full-book");
    expect(await screen.findByRole("link", { name: /第一章 劳动与价值/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "下载 EPUB" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "全文搜索" })).toBeNull();
  });

  it("sends signed-out readers to login before changing the bookshelf", async () => {
    renderAt("/library?type=book");

    const addButton = await screen.findByRole("button", { name: "登录后加入书架：青年政治经济学读本" });
    fireEvent.click(addButton);

    await waitFor(() => expect(window.location.pathname).toBe("/account"));
    expect(window.location.search).toBe("?returnTo=%2Flibrary%3Ftype%3Dbook");
    expect(shelfMocks.setBookshelf).not.toHaveBeenCalled();
  });

  it("uses the signed-in reader's server bookshelf from single book cards", async () => {
    renderAt("/library?type=book");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));

    const addButton = await screen.findByRole("button", { name: "加入书架：青年政治经济学读本" });
    fireEvent.click(addButton);
    await waitFor(() => expect(shelfMocks.setBookshelf).toHaveBeenCalledWith({
      datasetId: "solo",
      itemId: "full-book",
      title: "青年政治经济学读本",
      added: true,
    }));
    const removeButton = await screen.findByRole("button", { name: "移出书架：青年政治经济学读本" });
    fireEvent.click(removeButton);
    await waitFor(() => expect(shelfMocks.setBookshelf).toHaveBeenLastCalledWith({
      datasetId: "solo",
      itemId: "full-book",
      title: "青年政治经济学读本",
      added: false,
    }));
  });

  it("lets readers add individual volumes from a multi-volume collection", async () => {
    renderAt("/library/mao");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));

    const addSecondVolume = await screen.findByRole("button", { name: "加入书架：毛泽东文集 第二卷" });
    fireEvent.click(addSecondVolume);
    await waitFor(() => expect(shelfMocks.setBookshelf).toHaveBeenCalledWith({
      datasetId: "mao",
      itemId: "volume-2",
      title: "毛泽东文集 第二卷",
      added: true,
    }));
    expect(await screen.findByRole("button", { name: "移出书架：毛泽东文集 第二卷" })).toBeTruthy();
  });

  it("presents clean type sidebar and concise toolbar controls", async () => {
    renderAt("/library");
    await screen.findByRole("link", { name: /人民日报/ });

    expect(screen.getByRole("button", { name: "全部类型" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "图书" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "分类" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "分类" })).toBeNull();
    expect(screen.queryByText("打开日期")).toBeNull();
    expect(screen.queryByText("目录模式")).toBeNull();
    expect(screen.getByRole("searchbox", { name: "搜索馆藏" })).toBeTruthy();
  });

  it("filters periodicals and books from the library search", async () => {
    renderAt("/library");
    await screen.findByRole("link", { name: /人民日报/ });

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索馆藏" }), { target: { value: "毛文集" } });
    expect(screen.getByRole("link", { name: /毛泽东文集/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /人民日报/ })).toBeNull();
  });

  it.each(["mao", "maozedong", "mzd"])("filters library titles by %s without exposing restricted books", async (query) => {
    catalogMocks.loadCatalog.mockResolvedValue({
      formatVersion: 1,
      datasets: [
        { datasetId: "mao", title: "毛泽东文集", type: "book-series", language: "zh-CN", itemCount: 2, indexObject: "content/books/mao/index.jox" },
        { datasetId: "solo", title: "青年政治经济学读本", type: "book", language: "zh-CN", itemCount: 1, indexObject: "content/books/solo/index.jox" },
        { datasetId: "restricted-mao", title: "毛泽东研究资料", type: "book", language: "zh-CN", itemCount: 1, indexObject: "content/books/restricted-mao/index.jox", access: "authenticated" },
      ],
    });
    renderAt("/library");
    await screen.findByRole("link", { name: /毛泽东文集/ });
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索馆藏" }), { target: { value: query } });
    expect(screen.getByRole("link", { name: /毛泽东文集/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /青年政治经济学读本|毛泽东研究资料|人民日报/ })).toBeNull();
    expect(screen.queryByText("没有找到匹配的资料。")).toBeNull();
    act(() => useAccountSessionStore.setState({ userId: "reader-1", displayName: "读者" }));
    expect(await screen.findByRole("link", { name: /毛泽东研究资料/ })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "搜索馆藏" }).value).toBe(query);
  });

  it.each(["mao", "maozedong", "mzd"])("filters collection volumes by %s while keeping draft and restricted items hidden", async (query) => {
    catalogMocks.fetchJson.mockResolvedValue({
      formatVersion: "jojo-delivery-index/1",
      revision: 1,
      datasetId: "mao",
      type: "book-series",
      title: "毛泽东文集",
      language: "zh-CN",
      items: [
        { itemKey: "volume-1", itemId: "mao-1", order: 1, title: "毛泽东文集 第一卷", manifestObject: "m1", publicationStatus: "published" },
        { itemKey: "private", itemId: "restricted", order: 2, title: "毛泽东研究资料", manifestObject: "m2", access: "authenticated", publicationStatus: "published" },
        { itemKey: "draft", itemId: "draft", order: 3, title: "毛泽东资料草稿", manifestObject: "m3", publicationStatus: "draft" },
        { itemKey: "other", itemId: "other", order: 4, title: "青年政治经济学读本", manifestObject: "m4", publicationStatus: "published" },
      ],
    });
    renderAt("/library/mao");
    await screen.findByRole("link", { name: /毛泽东文集 第一卷/ });
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索本书分卷" }), { target: { value: query } });
    expect(screen.getByRole("link", { name: /毛泽东文集 第一卷/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /毛泽东研究资料|毛泽东资料草稿|青年政治经济学读本/ })).toBeNull();
    expect(screen.queryByText("没有找到匹配的分卷。")).toBeNull();
    expect(window.location.pathname).toBe("/library/mao");
  });

  it("shows bundled periodicals immediately even while the remote catalog is pending or offline", async () => {
    let rejectCatalog!: (reason: Error) => void;
    catalogMocks.loadCatalog.mockImplementationOnce(() => new Promise((_, reject) => { rejectCatalog = reject; }));

    renderAt("/library");
    expect(screen.getByRole("link", { name: /人民日报/ })).toBeTruthy();

    rejectCatalog(new Error("offline"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("link", { name: /人民日报/ })).toBeTruthy();
  });

  it("retries a failed library catalog without misreporting an empty collection", async () => {
    catalogMocks.loadCatalog.mockRejectedValueOnce(new Error("offline"));
    renderAt("/library?type=book");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("没有找到匹配的资料。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新载入" }));
    expect(await screen.findByRole("link", { name: /毛泽东文集/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(catalogMocks.loadCatalog).toHaveBeenCalledTimes(2);
  });

  it("retries a failed detail index in place and clears its error", async () => {
    catalogMocks.fetchJson.mockRejectedValueOnce(new Error("offline"));
    renderAt("/library/mao");
    expect((await screen.findByRole("alert")).textContent).toContain("这份资料的目录暂时无法载入");
    expect(screen.queryByText("没有找到匹配的资料。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新载入" }));
    expect(await screen.findByRole("link", { name: /毛泽东文集 第一卷/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(catalogMocks.loadCatalog).toHaveBeenCalledTimes(1);
    expect(catalogMocks.fetchJson).toHaveBeenCalledTimes(2);
  });

  it("dismisses the library keyboard when the reader swipes or submits", async () => {
    renderAt("/library");
    await screen.findByRole("link", { name: /人民日报/ });

    const input = screen.getByRole<HTMLInputElement>("searchbox", { name: "搜索馆藏" });
    const form = input.closest("form");
    const main = input.closest("main");
    expect(form).toBeTruthy();
    expect(main).toBeTruthy();

    fireEvent.change(input, { target: { value: "ma" } });
    input.focus();
    fireEvent.touchMove(main!);
    expect(document.activeElement).not.toBe(input);
    expect(input.value).toBe("ma");

    input.focus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(document.activeElement).not.toBe(input);

    input.focus();
    fireEvent.submit(form!);
    expect(document.activeElement).not.toBe(input);
  });

  it("opens an unread periodical detail view without Start Reading, offers DatePicker shortcuts, and shows Continue Reading once read", async () => {
    renderAt("/library?type=newspaper");
    const paper = await screen.findByRole("link", { name: /人民日报/ });
    fireEvent.click(paper);

    await waitFor(() => expect(window.location.pathname).toBe("/library/rmrb"));
    const dateInput = await screen.findByRole("textbox", { name: "选择日期" });
    expect(dateInput.closest(".library-detail-actions")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "开始阅读" })).toBeNull();
    expect(screen.queryByRole("link", { name: "继续阅读" })).toBeNull();
    expect(screen.getByRole("link", { name: "全文搜索" }).getAttribute("href")).toBe("/search?type=periodical&dataset=rmrb");
    expect(document.querySelector(".library-detail-taxonomy")?.textContent).toBe("报纸");
    expect(document.querySelector(".library-detail-desc")?.textContent).toContain("中国共产党中央委员会机关报");
    expect(document.querySelector(".library-detail-nav")).toBeNull();
    expect(screen.queryByText(/已收录至 JOJO|收录期次导览|收录日期跨度|推荐入口|按日历浏览/)).toBeNull();
    expect(screen.queryByText(/原版影印|影印 \+ 全文|双轨|纯文本|电子书/)).toBeNull();

    // Opening the DatePicker exposes the same quick-select shortcuts as DateRangePicker.
    fireEvent.click(screen.getByRole("button", { name: "选择日期：打开日历" }));
    expect(screen.getByText("快速选择")).toBeTruthy();
    expect(screen.getByRole("button", { name: "最新一期" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "最早一期" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "大跃进" }));
    expect(screen.getByText("1958 年")).toBeTruthy();
    expect(window.location.pathname).toBe("/library/rmrb");

    // Typing a date in the detail DatePicker opens that issue without jumping to Jan 1st.
    fireEvent.change(dateInput, { target: { value: "1976-09-09" } });
    fireEvent.keyDown(dateInput, { key: "Enter" });
    await waitFor(() => expect(window.location.pathname).toBe("/archive/rmrb/19760909"));
    // The archive reader records actual reading; opening the detail view alone must not
    // overwrite the synced page with page 1.
    expect(useRecentReadingStore.getState().items).toHaveLength(0);

    // Once the reader has reading history for a periodical, Continue Reading appears.
    cleanup();
    useRecentReadingStore.setState({
      items: [{
        id: "periodical:rmrb",
        kind: "periodical",
        publicationId: "rmrb",
        title: "人民日报",
        subtitle: "1976 年 9 月 10 日 · 第 2 页",
        href: "/archive/rmrb/19760910#page-2",
        progress: 0,
        updatedAt: Date.now(),
      }],
    });
    renderAt("/library/rmrb");
    expect((await screen.findByRole("link", { name: "继续阅读" })).getAttribute("href")).toBe("/archive/rmrb/19760910#page-2");
  });

  it("renders magazine issue selection as the primary action when unread without bottom grid or item counts", async () => {
    catalogMocks.loadCatalog.mockResolvedValue({
      formatVersion: 1,
      datasets: [
        ...DEFAULT_CATALOG.datasets,
        {
          datasetId: "xqn",
          type: "magazine",
          title: "新青年",
          language: "zh-CN",
          itemCount: 2,
          indexObject: "content/newspapers/xqn/index.jox",
          tags: { types: ["期刊"] },
        },
      ],
    });
    renderAt("/library/xqn");
    const trigger = await screen.findByRole("button", { name: "选择期次" });
    expect(trigger.closest(".library-detail-actions")).toBeTruthy();
    expect(trigger.className).toContain("library-btn-primary");
    expect(screen.queryByRole("link", { name: "开始阅读" })).toBeNull();
    expect(document.querySelector(".library-detail-nav")).toBeNull();
    expect(screen.queryByText(/收录期次导览/)).toBeNull();

    fireEvent.click(trigger);
    expect(screen.queryByText(/（\d+）/)).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "1920年" }));
    fireEvent.click(screen.getByRole("option", { name: "第2期" }));
    await waitFor(() => expect(window.location.pathname).toBe("/archive/xqn/192002"));
  });

  it("uses the saved publication artwork in recent reading", async () => {
    useRecentReadingStore.setState({
      items: [{
        id: "periodical:rmrb",
        kind: "periodical",
        publicationId: "rmrb",
        title: "人民日报",
        subtitle: "1976 年 10 月 9 日",
        href: "/archive/rmrb/19761009",
        progress: 0,
        updatedAt: Date.now(),
      }],
    });

    renderAt("/");

    const card = await screen.findByRole("link", { name: /人民日报/ });
    expect(card.querySelector("img")?.getAttribute("src")).toContain("people-daily-brand");
  });

  it("allows adding and removing periodicals from the library cards, detail view, and bookshelf", async () => {
    shelfMocks.loadBookshelf.mockResolvedValue([]);
    renderAt("/library?type=newspaper");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));

    const cardAddButton = await screen.findByRole("button", { name: "加入书架：人民日报" });
    fireEvent.click(cardAddButton);
    await waitFor(() => expect(shelfMocks.setBookshelf).toHaveBeenCalledWith({
      datasetId: "rmrb",
      itemId: "periodical",
      title: "人民日报",
      added: true,
    }));

    fireEvent.click(screen.getByRole("link", { name: /人民日报/ }));
    await waitFor(() => expect(window.location.pathname).toBe("/library/rmrb"));
    expect(await screen.findByRole("button", { name: "✓ 已在书架" })).toBeTruthy();

    cleanup();
    shelfMocks.loadBookshelf.mockResolvedValue([
      { datasetId: "rmrb", itemId: "periodical", title: "人民日报" },
    ]);
    renderAt("/bookshelf");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));
    const shelfLink = await screen.findByRole("link", { name: /人民日报/ });
    expect(shelfLink.getAttribute("href")).toBe("/library/rmrb?returnTo=%2Fbookshelf");
    expect(shelfLink.querySelector("img")?.getAttribute("src")).toContain("people-daily-brand");

    fireEvent.click(screen.getByRole("button", { name: "移出书架：人民日报" }));
    await waitFor(() => expect(shelfMocks.setBookshelf).toHaveBeenCalledWith({
      datasetId: "rmrb",
      itemId: "periodical",
      title: "人民日报",
      added: false,
    }));
  });

  it("opens periodicals from bookshelf on their detail page even when reading history exists", async () => {
    shelfMocks.loadBookshelf.mockResolvedValue([
      { datasetId: "rmrb", itemId: "periodical", title: "人民日报" },
    ]);
    useRecentReadingStore.setState({
      items: [{
        id: "periodical:rmrb",
        kind: "periodical",
        publicationId: "rmrb",
        title: "人民日报",
        subtitle: "1976 年 9 月 10 日 · 第 2 页",
        href: "/archive/rmrb/19760910#page-2",
        progress: 0,
        updatedAt: Date.now(),
      }],
    });

    renderAt("/bookshelf");
    act(() => useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" }));

    const shelfLink = await screen.findByRole("link", { name: /人民日报/ });
    expect(shelfLink.getAttribute("href")).toBe("/library/rmrb?returnTo=%2Fbookshelf");
    expect(shelfLink.textContent).toContain("上次读到 · 1976 年 9 月 10 日 · 第 2 页");

    fireEvent.click(shelfLink);
    await waitFor(() => expect(window.location.pathname).toBe("/library/rmrb"));
    expect((await screen.findByRole("link", { name: "← 返回书架" })).getAttribute("href")).toBe("/bookshelf");
    expect((await screen.findByRole("link", { name: "继续阅读" })).getAttribute("href")).toBe("/archive/rmrb/19760910#page-2");
    expect(await screen.findByRole("textbox", { name: "选择日期" })).toBeTruthy();
    expect(screen.getByText(/上次读到：1976 年 9 月 10 日 · 第 2 页/)).toBeTruthy();
  });
});
