import { gzipSync } from "node:zlib";
import { CONTENT_SEARCH_API, transformJoxBytes } from "@jojo/content";
import { describe, expect, it, vi } from "vitest";
import { createRagTools, createRagToolsAsync, type RagScope } from "../src/rag-tools";
import { toolSourceReferences } from "../src/runtime";

const article = {
  type: "newspaper", datasetId: "rmrb", itemId: "rmrb:1999-06-25",
  documentId: "article-1", title: "关注黄河", content: "黄河原文。".repeat(2000),
  date: "1999-06-25", metadata: { page: 5 }, highlights: ["关注<mark>黄河</mark>"],
};

const defaultCatalogPayload = transformJoxBytes(gzipSync(JSON.stringify({
  formatVersion: "jojo-catalog/1",
  revision: 1,
  updatedAt: "2026-11-30T00:00:00Z",
  datasets: [
    {
      datasetId: "rmrb",
      type: "newspaper",
      title: "人民日报",
      language: "zh-CN",
      indexObject: "content/newspapers/rmrb/index.jox",
      capabilities: { pdf: true, text: true, search: true, ai: true },
    },
    {
      datasetId: "ckxx",
      type: "newspaper",
      title: "参考消息",
      language: "zh-CN",
      indexObject: "content/newspapers/ckxx/index.jox",
      capabilities: { pdf: true, text: false, search: false, ai: false },
    },
  ],
})), "catalog.jox");

function fixture(
  scope: RagScope = { contentType: "periodical", datasetIds: ["rmrb"] },
  catalogBytes: Uint8Array = defaultCatalogPayload,
) {
  const esFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    data: { total: 10, results: [article] },
  }));
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input).endsWith("/catalog.jox")) {
      return new Response(catalogBytes.slice().buffer);
    }
    return esFetch(input, init);
  });
  const tools = createRagTools({ contentCdnBase: "https://cdn.test", scope, fetchFn });
  return { tools, esFetch, fetchFn, tool: (name: string) => tools.find((tool) => tool.name === name)! };
}

describe("periodical RAG tools", () => {
  it("uses only the ES service for periodicals and preserves citations through article reading", async () => {
    const { tools, tool, esFetch } = fixture();
    expect(tools.map((tool) => tool.name)).toEqual(["search_periodicals", "read_periodical_article"]);
    const controller = new AbortController();
    const searched = await tool("search_periodicals").execute("search", {
      query: "黄河", startDate: "1999-01-01", endDate: "1999-12-31", sort: "timeAsc", page: 2,
    }, controller.signal);
    const [url, init] = esFetch.mock.calls[0]!;
    expect(url).toBe(CONTENT_SEARCH_API);
    expect(JSON.parse(String(init?.body))).toEqual({
      query: "黄河", datasetIds: ["rmrb"], types: ["newspaper"], page: 2, size: 8,
      startDate: "1999-01-01", endDate: "1999-12-31", sort: "timeAsc",
    });
    expect(searched.details).toMatchObject({ total: 10, hits: [{ text: "关注黄河", page: 5 }] });
    const [citation] = toolSourceReferences(searched);
    expect(citation).toMatchObject({
      citationId: expect.any(String), type: "newspaper", datasetId: "rmrb", itemId: "rmrb:1999-06-25",
      targetId: "article-1", date: "1999-06-25", page: 5, title: "关注黄河",
    });
    const read = await tool("read_periodical_article").execute("read", { targetId: "article-1", limit: 10 }, undefined);
    expect(read.details).toMatchObject({ text: article.content.slice(0, 10), hasMore: true, nextOffset: 10 });
    expect(toolSourceReferences(read)[0]?.citationId).toBe(citation?.citationId);
    const rest = await tool("read_periodical_article").execute("rest", { targetId: "article-1", offset: 10 }, undefined);
    expect(rest.details).toMatchObject({ text: article.content.slice(10, 6010) });
    expect(esFetch).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
  });

  it("does not expose ES tools to explicit book scopes and rejects unsupported periodicals from catalog", async () => {
    for (const scope of [{ contentType: "book" as const }, { datasetIds: ["book-a"] }]) {
      expect(fixture(scope).tools.map((tool) => tool.name)).not.toContain("search_periodicals");
    }
    const { tool, esFetch } = fixture({ contentType: "periodical", datasetIds: ["ckxx"] });
    await expect(tool("search_periodicals").execute("search", { query: "测试" }, undefined))
      .rejects.toThrow("暂不支持 AI 问答: ckxx");
    expect(esFetch).not.toHaveBeenCalled();

    expect(() => fixture({ contentType: "periodical", manifestObjects: ["content/books/book-a/manifest.jox"] }))
      .toThrow("不支持书籍章节范围");
  });

  it("supports dynamically enabled magazines and preserves non-date item keys", async () => {
    const magazineCatalog = transformJoxBytes(gzipSync(JSON.stringify({
      formatVersion: "jojo-catalog/1",
      revision: 2,
      updatedAt: "2026-11-30T00:00:00Z",
      datasets: [
        {
          datasetId: "xqn",
          type: "magazine",
          title: "新青年",
          language: "zh-CN",
          indexObject: "content/newspapers/xqn/index.jox",
          capabilities: { pdf: true, text: true, search: true, ai: true },
        },
      ],
    })), "catalog.jox");

    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/catalog.jox")) {
        return new Response(magazineCatalog.slice().buffer);
      }
      return Response.json({
        data: {
          total: 1,
          results: [{
            type: "magazine",
            datasetId: "xqn",
            itemId: "xqn:191501",
            documentId: "xqn-doc-1",
            title: "敬告青年",
            content: "青年如初春，如朝日。",
            metadata: { page: 3, itemTitle: "第一卷第一号" },
            highlights: ["<mark>青年</mark>如初春"],
          }],
        },
      });
    });

    const tools = await createRagToolsAsync({
      contentCdnBase: "https://cdn.test",
      scope: { contentType: "periodical", datasetIds: ["xqn"] },
      fetchFn,
    });
    const search = tools.find((item) => item.name === "search_periodicals")!;
    const searched = await search.execute("search", { query: "青年" }, undefined);
    const esBody = JSON.parse(String(fetchFn.mock.calls[1]?.[1]?.body));
    expect(esBody).toMatchObject({ datasetIds: ["xqn"], types: ["magazine"] });
    const [citation] = toolSourceReferences(searched);
    expect(citation).toMatchObject({
      type: "magazine",
      datasetId: "xqn",
      datasetTitle: "新青年",
      itemId: "xqn:191501",
      itemTitle: "第一卷第一号",
      page: 3,
    });
  });

  it("falls back to starter AI periodicals when live catalog periodicals lack explicit capabilities, while honoring explicit disable", async () => {
    const legacyCatalog = transformJoxBytes(gzipSync(JSON.stringify({
      formatVersion: "jojo-catalog/1",
      revision: 1,
      updatedAt: "2026-12-20T00:00:00Z",
      datasets: [
        {
          datasetId: "rmrb",
          type: "newspaper",
          title: "人民日报",
          language: "zh-CN",
          indexObject: "content/newspapers/rmrb/index.jox",
          aiEnabled: false,
        },
        {
          datasetId: "news-ap",
          type: "newspaper",
          title: "AP News",
          language: "en",
          indexObject: "content/newspapers/ap/index.jox",
          access: "authenticated",
          capabilities: { ai: true },
        },
      ],
    })), "catalog.jox");
    const legacyFixture = fixture({ contentType: "periodical", datasetIds: ["rmrb"] }, legacyCatalog);
    await expect(legacyFixture.tool("search_periodicals").execute("search", { query: "黄河" }, undefined))
      .resolves.toMatchObject({ details: { total: 10 } });
    expect(JSON.parse(String(legacyFixture.esFetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      datasetIds: ["rmrb"],
      types: ["newspaper"],
    });

    const explicitlyDisabledCatalog = transformJoxBytes(gzipSync(JSON.stringify({
      formatVersion: "jojo-catalog/1",
      revision: 2,
      updatedAt: "2026-12-20T00:00:00Z",
      datasets: [
        {
          datasetId: "rmrb",
          type: "newspaper",
          title: "人民日报",
          language: "zh-CN",
          indexObject: "content/newspapers/rmrb/index.jox",
          capabilities: { pdf: true, text: true, search: true, ai: false },
        },
      ],
    })), "catalog.jox");
    const disabledFixture = fixture({ contentType: "periodical", datasetIds: ["rmrb"] }, explicitlyDisabledCatalog);
    await expect(disabledFixture.tool("search_periodicals").execute("search", { query: "黄河" }, undefined))
      .rejects.toThrow("暂不支持 AI 问答: rmrb");
  });

  it("defaults to AI-enabled periodicals and filters results outside the selected issue", async () => {
    const { tool, esFetch } = fixture({ contentType: "periodical", itemIds: [article.itemId] });
    esFetch.mockResolvedValueOnce(Response.json({ data: { total: 4, results: [
      article,
      { ...article, datasetId: "ckxx", itemId: "ckxx:1999-06-25", documentId: "other-paper" },
      { ...article, date: "1999-06-26", itemId: "rmrb:1999-06-26", documentId: "other-issue" },
      { ...article, type: "book", documentId: "book" },
    ] } }));
    const searched = await tool("search_periodicals").execute("search", { query: "黄河" }, undefined);
    expect((searched.details as { hits: unknown[] }).hits).toHaveLength(1);
    expect(JSON.parse(String(esFetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      datasetIds: ["rmrb"], itemIds: [article.itemId],
    });
    await expect(tool("read_periodical_article").execute("read", { targetId: "other-issue" }, undefined))
      .rejects.toThrow("请先检索");
  });

  it.each([
    { query: " " }, { query: "黄河", startDate: "1999-01-01" },
    { query: "黄河", startDate: "1999-02-30", endDate: "1999-03-01" },
    { query: "黄河", startDate: "2000-01-01", endDate: "1999-01-01" },
    { query: "黄河", page: 0 }, { query: "黄河", size: 9 },
  ])("rejects invalid search parameters before fetching: %j", async (args) => {
    const { tool, esFetch } = fixture();
    await expect(tool("search_periodicals").execute("search", args, undefined)).rejects.toThrow();
    expect(esFetch).not.toHaveBeenCalled();
  });

  it("surfaces ES errors and malformed responses, and handles an empty search", async () => {
    const { tool, esFetch } = fixture();
    esFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(tool("search_periodicals").execute("search", { query: "黄河" }, undefined)).rejects.toThrow("HTTP 503");
    esFetch.mockResolvedValueOnce(Response.json({ data: { results: [] } }));
    await expect(tool("search_periodicals").execute("search", { query: "黄河" }, undefined)).rejects.toThrow("无效结果");
    esFetch.mockResolvedValueOnce(Response.json({ data: { total: 0, results: [] } }));
    expect((await tool("search_periodicals").execute("search", { query: "黄河" }, undefined)).details)
      .toMatchObject({ total: 0, hits: [], hasMore: false });
  });
});
