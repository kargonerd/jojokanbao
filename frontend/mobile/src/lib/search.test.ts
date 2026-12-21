import { CONTENT_SEARCH_API } from "@jojo/content";
import { afterEach, expect, it, vi } from "vitest";
import { searchArchive } from "./search";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  { config: undefined, datasetIds: ["rmrb"], types: ["newspaper"] },
  { config: "rmrb,hq", datasetIds: ["rmrb", "hq"], types: ["newspaper", "magazine"] },
  { config: " rmrb,ckxx,hq,rmrb,invalid,constructor ", datasetIds: ["rmrb", "ckxx", "hq"], types: ["newspaper", "magazine"] },
  { config: "invalid,constructor", datasetIds: ["rmrb"], types: ["newspaper"] },
])("sends explicit archive datasets and types for config $config", async ({ config, datasetIds, types }) => {
  vi.stubEnv("EXPO_PUBLIC_ARCHIVE_SEARCH_DATASETS", config);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { results: [], total: 0 } }) });
  vi.stubGlobal("fetch", fetch);

  await searchArchive({ keyword: "历史" });

  expect(fetch).toHaveBeenCalledExactlyOnceWith(CONTENT_SEARCH_API, expect.objectContaining({ method: "POST" }));
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({ query: "历史", page: 1, size: 10, datasetIds, types });
});

it("uses explicit dataset IDs in place of the configured scope", async () => {
  vi.stubEnv("EXPO_PUBLIC_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { results: [], total: 0 } }) });
  vi.stubGlobal("fetch", fetch);

  await searchArchive({ keyword: "历史", datasetIds: ["hq"] });

  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({ datasetIds: ["hq"], types: ["magazine"] });
});

it("forwards catalog-discovered dynamic dataset IDs and types without filtering against legacy presets", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { results: [], total: 0 } }) });
  vi.stubGlobal("fetch", fetch);

  await searchArchive({ keyword: "政策", datasetIds: ["rmrb", "qiushi", "qiushi"], types: ["newspaper", "magazine"] });

  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
    query: "政策",
    datasetIds: ["rmrb", "qiushi"],
    types: ["newspaper", "magazine"],
  });
});

it("preserves dateless magazine metadata and legacy newspaper results from the unified endpoint", async () => {
  vi.stubEnv("EXPO_PUBLIC_ARCHIVE_SEARCH_DATASETS", "rmrb,hq");
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        total: 2,
        results: [
          {
            type: "magazine",
            datasetId: "hq",
            itemId: "hq:196413",
            documentId: "hq-doc",
            title: "红旗文章",
            content: "杂志正文",
            metadata: { page: 3, itemTitle: "1964 年第 13 期" },
          },
          {
            title: "人民日报文章",
            content: "报纸正文",
            date: "1965-01-01",
            metadata: { page: "2" },
          },
        ],
      },
    }),
  });
  vi.stubGlobal("fetch", fetch);

  await expect(searchArchive({ keyword: " 历史 ", startDate: "1964-01-01", endDate: "1965-12-31" })).resolves.toEqual({
    total: 2,
    results: [
      {
        type: "magazine", datasetId: "hq", itemId: "hq:196413", documentId: "hq-doc", title: "红旗文章",
        content: "杂志正文", date: "", page: 3, itemTitle: "1964 年第 13 期",
      },
      {
        type: "", datasetId: "rmrb", itemId: "", documentId: "", title: "人民日报文章",
        content: "报纸正文", date: "1965-01-01", page: 2, itemTitle: "",
      },
    ],
  });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(CONTENT_SEARCH_API, expect.objectContaining({ method: "POST" }));
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({
    query: "历史", page: 1, size: 10, datasetIds: ["rmrb", "hq"], types: ["newspaper", "magazine"],
    startDate: "1964-01-01", endDate: "1965-12-31",
  });
});
