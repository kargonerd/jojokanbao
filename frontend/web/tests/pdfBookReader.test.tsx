import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JoxClient } from "@jojo/content";
import { useAccountSessionStore } from "../src/account/session";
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
  BookReader: () => <div data-testid="unexpected-flow-book-reader" />,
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
    expect(screen.queryByTestId("unexpected-flow-book-reader")).toBeNull();
    expect(screen.getByText("新青年影印汇编 第一册")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "选择分册" })).toBeTruthy();
    expect(screen.getByText("1 / 12")).toBeTruthy();
    expect(pdfMocks.usePdfDocument).toHaveBeenCalledWith(expect.objectContaining({
      url: "https://blacknews.jojokanbao.cn/content/books/pdf-book-xqn/items/vol-1/assets/vol-1.pdf.jox?v=sha-book-1",
      protectedPdf: true,
      joxObjectKey: "content/books/pdf-book-xqn/items/vol-1/assets/vol-1.pdf.jox",
    }));
  });
});
