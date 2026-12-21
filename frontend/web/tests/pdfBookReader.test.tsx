import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { gzipSync } from "node:zlib";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JoxClient, transformJoxBytes, type JojoFragment } from "@jojo/content";
import { useAccountSessionStore } from "../src/account/session";
import { useRecentReadingStore } from "../src/library/recentReadingStore";
import type { LoadedItem } from "../src/rag/content";
import { ReaderPage } from "../src/rag/pages/ReaderPage";

const pdfMocks = vi.hoisted(() => ({
  usePdfDocument: vi.fn(),
  PdfViewer: vi.fn(),
}));

const contentMocks = vi.hoisted(() => ({
  loadItem: vi.fn(),
  loadFragment: vi.fn(),
  loadAssetUrl: vi.fn(),
  prefetchBookChapters: vi.fn(),
  loadBookCoverUrl: vi.fn(),
  searchLoadedBook: vi.fn(),
  downloadExport: vi.fn(),
}));

vi.mock("@jojo/pdf-viewer", async () => {
  const actual = await vi.importActual<typeof import("@jojo/pdf-viewer")>("@jojo/pdf-viewer");
  return {
    ...actual,
    usePdfDocument: pdfMocks.usePdfDocument,
    PdfViewer: (props: Record<string, unknown>) => {
      pdfMocks.PdfViewer(props);
      return <div data-testid="mock-book-pdf-viewer">Book PDF Viewer</div>;
    },
  };
});

vi.mock("../src/rag/content", () => contentMocks);

vi.mock("../src/rag/components/BookReader", () => ({
  BookReader: ({ modeSwitcher, children }: { modeSwitcher?: ReactNode; children?: ReactNode }) => (
    <div data-testid="mock-ebook-book-reader">
      {modeSwitcher}
      {children}
    </div>
  ),
}));

vi.mock("../src/reading/SpeechPlayer", () => ({
  SpeechPlayer: () => null,
}));

const pdfBookItem = {
  client: new JoxClient("https://blacknews.jojokanbao.cn", vi.fn()),
  entry: {
    datasetId: "pdf-book-xqn",
    type: "book",
    title: "新青年影印汇编",
    language: "zh-CN",
    indexObject: "content/books/pdf-book-xqn/index.jox",
    publicationStatus: "published",
    access: "public",
  },
  index: {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "pdf-book-xqn",
    type: "book",
    title: "新青年影印汇编",
    language: "zh-CN",
    items: [
      {
        itemId: "pdf-book-xqn:vol-1",
        itemKey: "vol-1",
        type: "book-volume",
        order: 1,
        title: "第一册",
        issueLabel: "第一册",
        manifestObject: "items/vol-1/manifest.jox",
      },
      {
        itemId: "pdf-book-xqn:vol-2",
        itemKey: "vol-2",
        type: "book-volume",
        order: 2,
        title: "第二册",
        issueLabel: "第二册",
        manifestObject: "items/vol-2/manifest.jox",
      },
    ],
  },
  item: {
    itemId: "pdf-book-xqn:vol-1",
    itemKey: "vol-1",
    type: "book-volume",
    order: 1,
    title: "第一册",
    manifestObject: "items/vol-1/manifest.jox",
  },
  manifestObject: "content/books/pdf-book-xqn/items/vol-1/manifest.jox",
  manifest: {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "pdf-book-xqn:vol-1",
    datasetId: "pdf-book-xqn",
    type: "book-volume",
    title: "新青年影印汇编 第一册",
    language: "zh-CN",
    metadata: {},
    content: { schema: "jojo-content/book/1", chapters: [] },
    contentStats: { chapterCount: 0, characterCount: 0 },
    assets: [
      {
        id: "book-pdf-1",
        type: "pdf",
        role: "pdf",
        mediaType: "application/pdf",
        object: "assets/vol-1.pdf.jox",
        size: 200,
        sha256: "sha-book-1",
      },
    ],
    exports: [],
  },
} as unknown as LoadedItem;

beforeEach(() => {
  vi.clearAllMocks();
  useAccountSessionStore.setState({ initialized: true, userId: null, displayName: null });
  useRecentReadingStore.setState({ items: [] });
  contentMocks.loadBookCoverUrl.mockResolvedValue(undefined);
  contentMocks.prefetchBookChapters.mockResolvedValue(undefined);
  contentMocks.loadItem.mockResolvedValue(pdfBookItem);
  pdfMocks.usePdfDocument.mockReturnValue({
    document: { numPages: 12, destroy: vi.fn(async () => undefined) },
    numPages: 12,
    loading: false,
    error: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("PDF-mode books in rag ReaderPage", () => {
  it("renders PdfBookReader instead of empty BookReader when manifest offers PDF without chapters", async () => {
    render(
      <MemoryRouter initialEntries={["/book/pdf-book-xqn/vol-1"]}>
        <Routes>
          <Route path="/book/:notebookId/:sourceId" element={<ReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-book-pdf-viewer")).toBeTruthy();
    expect(screen.queryByTestId("mock-ebook-book-reader")).toBeNull();
    expect(screen.getByText("新青年影印汇编 第一册")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "选择分册" })).toBeTruthy();
    expect(screen.getByText("1 / 12")).toBeTruthy();
    expect(pdfMocks.usePdfDocument).toHaveBeenCalledWith(expect.objectContaining({
      url: "https://blacknews.jojokanbao.cn/content/books/pdf-book-xqn/items/vol-1/assets/vol-1.pdf.jox?v=sha-book-1",
      protectedPdf: true,
      joxObjectKey: "content/books/pdf-book-xqn/items/vol-1/assets/vol-1.pdf.jox",
    }));
    await waitFor(() => expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      progress: 8,
      totalPages: 12,
      href: "/book/pdf-book-xqn/vol-1#page-1",
    }));
  });

  it("restores #page-N from the URL hash and stores 0-100 reading progress", async () => {
    render(
      <MemoryRouter initialEntries={["/book/pdf-book-xqn/vol-1#page-6"]}>
        <Routes>
          <Route path="/book/:notebookId/:sourceId" element={<ReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-book-pdf-viewer")).toBeTruthy();
    expect(screen.getByText("6 / 12")).toBeTruthy();
    expect(pdfMocks.PdfViewer).toHaveBeenCalledWith(expect.objectContaining({
      initialPage: 6,
    }));
    await waitFor(() => expect(useRecentReadingStore.getState().items[0]).toMatchObject({
      progress: 50,
      totalPages: 12,
      subtitle: "第一册 · 第 6 页",
      href: "/book/pdf-book-xqn/vol-1#page-6",
    }));
  });

  it("supports switching across ebook, PDF, and article-text modes on a tri-mode book", async () => {
    const articleKey = "content/books/tri-book/items/vol-1/articles/a1.jox";
    const articleFragment: JojoFragment = {
      formatVersion: "jojo-fragment/1",
      itemId: "tri-book:vol-1",
      fragmentId: "art-1",
      type: "article",
      order: 1,
      title: "文本篇目一",
      status: "available",
      body: { format: "text", value: "这是同一本书的纯文本篇目内容。" },
      assetRefs: [],
      annotations: [],
    };
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const key = new URL(String(input)).pathname.slice(1);
      if (key === articleKey) {
        const gz = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(articleFragment), "utf8")));
        return new Response(transformJoxBytes(gz, key).slice().buffer, { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const triBook = {
      ...pdfBookItem,
      client: new JoxClient("https://blacknews.jojokanbao.cn", fetchFn),
      entry: { ...pdfBookItem.entry, datasetId: "tri-book", title: "三模示范书" },
      index: { ...pdfBookItem.index, datasetId: "tri-book", title: "三模示范书" },
      item: { ...pdfBookItem.item, itemId: "tri-book:vol-1" },
      manifestObject: "content/books/tri-book/items/vol-1/manifest.jox",
      manifest: {
        ...pdfBookItem.manifest,
        itemId: "tri-book:vol-1",
        datasetId: "tri-book",
        title: "三模示范书 第一册",
        availability: { pdf: "available", text: "available" },
        content: {
          schema: "jojo-content/book/1",
          chapters: [
            { id: "ch-1", order: 1, title: "第一章", characterCount: 100, object: "chapters/ch-1.jox", size: 80, sha256: "ch1" },
          ],
          articles: [
            { id: "art-1", order: 1, title: "文本篇目一", characterCount: 50, status: "available", object: "articles/a1.jox" },
          ],
        },
      },
    } as unknown as LoadedItem;

    contentMocks.loadItem.mockResolvedValue(triBook);
    contentMocks.loadFragment.mockResolvedValue({
      formatVersion: "jojo-fragment/1",
      itemId: "tri-book:vol-1",
      fragmentId: "ch-1",
      type: "chapter",
      order: 1,
      title: "第一章",
      body: { format: "html", value: "<p>电子书章节正文内容。</p>" },
      assetRefs: [],
      annotations: [],
    });

    render(
      <MemoryRouter initialEntries={["/book/tri-book/vol-1"]}>
        <Routes>
          <Route path="/book/:notebookId/:sourceId" element={<ReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-ebook-book-reader")).toBeTruthy();
    expect(await screen.findByText("电子书章节正文内容。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "电子书" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "版面 PDF" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "文本阅读" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "版面 PDF" }));
    expect(await screen.findByTestId("mock-book-pdf-viewer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "版面 PDF" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "文本阅读" }));
    expect(await screen.findByText("这是同一本书的纯文本篇目内容。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "文本阅读" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "电子书" }));
    expect(await screen.findByTestId("mock-ebook-book-reader")).toBeTruthy();
  });

  it("opens text-only books directly in article-text reader without a mode switcher", async () => {
    const articleKey = "content/books/text-book/items/vol-1/articles/a1.jox";
    const articleFragment: JojoFragment = {
      formatVersion: "jojo-fragment/1",
      itemId: "text-book:vol-1",
      fragmentId: "art-1",
      type: "article",
      order: 1,
      title: "史料汇编第一篇",
      status: "available",
      body: { format: "text", value: "纯文本图书正文内容。" },
      assetRefs: [],
      annotations: [],
    };
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const key = new URL(String(input)).pathname.slice(1);
      if (key === articleKey) {
        const gz = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(articleFragment), "utf8")));
        return new Response(transformJoxBytes(gz, key).slice().buffer, { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const textOnlyBook = {
      ...pdfBookItem,
      client: new JoxClient("https://blacknews.jojokanbao.cn", fetchFn),
      entry: { ...pdfBookItem.entry, datasetId: "text-book", title: "纯文本史料集" },
      index: { ...pdfBookItem.index, datasetId: "text-book", title: "纯文本史料集" },
      item: { ...pdfBookItem.item, itemId: "text-book:vol-1" },
      manifestObject: "content/books/text-book/items/vol-1/manifest.jox",
      manifest: {
        ...pdfBookItem.manifest,
        itemId: "text-book:vol-1",
        datasetId: "text-book",
        title: "纯文本史料集 第一册",
        availability: { pdf: "missing", text: "available" },
        assets: [],
        content: {
          schema: "jojo-content/book/1",
          articles: [
            { id: "art-1", order: 1, title: "史料汇编第一篇", characterCount: 40, status: "available", object: "articles/a1.jox" },
          ],
        },
      },
    } as unknown as LoadedItem;

    contentMocks.loadItem.mockResolvedValue(textOnlyBook);

    render(
      <MemoryRouter initialEntries={["/book/text-book/vol-1"]}>
        <Routes>
          <Route path="/book/:notebookId/:sourceId" element={<ReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("纯文本图书正文内容。")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "阅读模式" })).toBeNull();
  });
});
