import { beforeEach, describe, expect, it, vi } from "vitest";

const content = vi.hoisted(() => ({
  loadCatalog: vi.fn(),
  loadDataset: vi.fn(),
}));

vi.mock("../src/rag/content", () => content);

import { notebookApi } from "../src/rag/api";

describe("AI Dataset catalog", () => {
  beforeEach(() => {
    content.loadCatalog.mockReset();
  });

  it("exposes published AI books and AI-enabled periodicals while filtering disabled and draft entries", async () => {
    content.loadCatalog.mockResolvedValue({
      formatVersion: "jojo-catalog/1",
      revision: 1,
      updatedAt: "2026-08-25T00:00:00.000Z",
      datasets: [
        { datasetId: "book", type: "book", title: "书籍", language: "zh-CN", indexObject: "content/books/book/index.jox", publicationStatus: "published", aiEnabled: true },
        { datasetId: "rmrb", type: "newspaper", title: "人民日报", language: "zh-CN", indexObject: "content/newspapers/rmrb/index.jox", publicationStatus: "published" },
        { datasetId: "xqn", type: "magazine", title: "新青年", language: "zh-CN", indexObject: "content/newspapers/xqn/index.jox", publicationStatus: "published", capabilities: { pdf: true, text: true, search: true, ai: true } },
        { datasetId: "ckxx", type: "newspaper", title: "参考消息", language: "zh-CN", indexObject: "content/newspapers/ckxx/index.jox", publicationStatus: "published", capabilities: { pdf: true, ai: false } },
        { datasetId: "times", type: "newspaper", title: "JOJO 时事", language: "mul", indexObject: "content/newspapers/times/index.jox", publicationStatus: "published", aiEnabled: false },
        { datasetId: "draft", type: "book", title: "草稿书", language: "zh-CN", indexObject: "content/books/draft/index.jox", publicationStatus: "draft", aiEnabled: true },
      ],
    });

    await expect(notebookApi.list()).resolves.toEqual([
      expect.objectContaining({ id: "book", title: "书籍", aiEnabled: true }),
      expect.objectContaining({ id: "rmrb", title: "人民日报", type: "newspaper", aiEnabled: true }),
      expect.objectContaining({ id: "xqn", title: "新青年", type: "magazine", aiEnabled: true }),
    ]);
  });
});
