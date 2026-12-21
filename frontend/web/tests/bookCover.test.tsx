import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookCover } from "../src/library/BookCover";

const contentMocks = vi.hoisted(() => ({
  loadBookCoverUrl: vi.fn(),
  fetchDecodedBytes: vi.fn(),
}));

vi.mock("../src/rag/content", () => ({
  loadBookCoverUrl: contentMocks.loadBookCoverUrl,
}));

vi.mock("../src/archive/archiveClient", () => ({
  archiveClient: {
    fetchDecodedBytes: contentMocks.fetchDecodedBytes,
  },
}));

afterEach(() => {
  cleanup();
  contentMocks.loadBookCoverUrl.mockReset();
  contentMocks.fetchDecodedBytes.mockReset();
  vi.restoreAllMocks();
});

describe("BookCover", () => {
  it("does not paint a fake cover while loading and reuses the decoded cover after remount", async () => {
    let resolveCover!: (url: string) => void;
    contentMocks.loadBookCoverUrl.mockReturnValue(new Promise((resolve) => { resolveCover = resolve; }));

    const first = render(
      <BookCover title="缓存测试书" tone="red" datasetId="cache-test" itemKey="volume-1" />,
    );
    expect(screen.queryByText("缓存测试书")).toBeNull();
    expect(first.container.querySelector(".book-cover")?.className).toContain("is-loading");

    await act(async () => { resolveCover("blob:cached-cover"); });
    await waitFor(() => expect(first.container.querySelector("img")?.getAttribute("src")).toBe("blob:cached-cover"));
    first.unmount();

    const second = render(
      <BookCover title="缓存测试书" tone="red" datasetId="cache-test" itemKey="volume-1" />,
    );
    expect(second.container.querySelector("img")?.getAttribute("src")).toBe("blob:cached-cover");
    expect(contentMocks.loadBookCoverUrl).toHaveBeenCalledTimes(1);
  });

  it("retries a failed cover load instead of keeping the placeholder cover", async () => {
    contentMocks.loadBookCoverUrl
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce("blob:retried-cover");

    const view = render(
      <BookCover title="重试测试书" tone="ink" datasetId="retry-test" itemKey="volume-1" />,
    );
    expect(view.container.querySelector(".book-cover")?.className).toContain("is-loading");

    await waitFor(
      () => expect(view.container.querySelector("img")?.getAttribute("src")).toBe("blob:retried-cover"),
      { timeout: 3000 },
    );
    expect(contentMocks.loadBookCoverUrl).toHaveBeenCalledTimes(2);
  });

  it("loads direct coverObject assets without calling loadBookCoverUrl", async () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const createObjectUrl = vi.fn(() => "blob:direct-cover");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: createObjectUrl });
    contentMocks.fetchDecodedBytes.mockResolvedValue(new Uint8Array([1, 2, 3]));

    try {
      const view = render(
        <BookCover
          title="直连封面书"
          tone="red"
          datasetId="direct-book"
          coverObject="content/books/direct-book/cover.jpg"
          coverSha256="abc123"
        />,
      );
      await waitFor(() => expect(view.container.querySelector("img")?.getAttribute("src")).toBe("blob:direct-cover"));
      expect(contentMocks.fetchDecodedBytes).toHaveBeenCalledWith("content/books/direct-book/cover.jpg", undefined, "abc123");
      expect(contentMocks.loadBookCoverUrl).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: originalCreateObjectUrl });
    }
  });

  it("renders the typographic cover immediately for periodicals without coverObject or fallbackImage", () => {
    const view = render(
      <BookCover
        title="求是"
        tone="red"
        datasetId="qiushi"
        disableBookCoverLookup
      />,
    );
    expect(screen.getByText("求是")).toBeTruthy();
    expect(view.container.querySelector(".book-cover")?.className).not.toContain("is-loading");
    expect(contentMocks.loadBookCoverUrl).not.toHaveBeenCalled();
    expect(contentMocks.fetchDecodedBytes).not.toHaveBeenCalled();
  });
});