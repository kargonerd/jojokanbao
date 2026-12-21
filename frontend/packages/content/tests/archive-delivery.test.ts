import { describe, expect, it, vi } from "vitest";
import {
  loadArchiveArticleFragment,
  loadArchiveIssueEntries,
  loadArchiveIssueKeys,
  loadArchiveIssueManifest,
  loadArchivePdf,
} from "../src/archive-delivery";
import { JoxClient, transformJoxBytes } from "../src/jox";
import { gzipSync, strToU8 } from "fflate";

function fixture(publication = "rmrb", issue = "1976-10-09") {
  const newspaper = publication === "rmrb" || publication === "ckxx" || publication === "whb" || publication === "jfjb";
  const indexKey = `content/newspapers/${publication}/index.jox`;
  const itemPath = newspaper ? `items/${issue.slice(0, 4)}/${issue.slice(5, 7)}/${issue}/manifest.jox` : `items/${issue.slice(0, 4)}/${issue}/manifest.jox`;
  const manifestKey = `${indexKey.slice(0, -9)}${itemPath}`;
  const objects: Record<string, unknown> = {
    "catalog.jox": { formatVersion: "jojo-catalog/1", datasets: [{ datasetId: publication, indexObject: indexKey }] },
    [indexKey]: { formatVersion: "jojo-delivery-index/1", datasetId: publication,
      ...(newspaper ? { itemPath: "items/{YYYY}/{MM}/{YYYY-MM-DD}/manifest.jox" } : { items: [{ itemKey: issue, manifestObject: itemPath }] }),
    },
    [manifestKey]: { formatVersion: "jojo-item-manifest/1", itemId: `${publication}:${issue}`, datasetId: publication,
      assets: [{ type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/changed-name.pdf.jox", sha256: "new-revision" }],
    },
  };
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const key = new URL(String(input)).pathname.slice(1);
    if (!(key in objects)) return new Response(null, { status: 404 });
    return new Response(transformJoxBytes(gzipSync(strToU8(JSON.stringify(objects[key]))), key).slice().buffer);
  });
  return { objects, manifestKey, fetchFn, client: new JoxClient("https://cdn.example/", fetchFn) };
}

describe("Archive Delivery PDFs", () => {
  it.each([["rmrb", "1976-10-09", "19761009"], ["ckxx", "1976-09-10", "19760910"], ["whb", "1976-09-10", "19760910"], ["jfjb", "1976-09-10", "19760910"],
    ["hq", "196419", "196419"], ["rmhb", "197292", "197292"], ["sjzs", "196513", "196513"]] as const)(
    "resolves %s from the catalog, index and manifest", async (publication, itemKey, routeId) => {
      const { client, manifestKey, fetchFn } = fixture(publication, itemKey);
      const objectKey = manifestKey.replace("manifest.jox", "assets/changed-name.pdf.jox");
      await expect(loadArchivePdf(client, publication, routeId)).resolves.toEqual({ objectKey, url: `https://cdn.example/${objectKey}?v=new-revision` });
      expect(fetchFn).toHaveBeenCalledTimes(3);
      expect(fetchFn.mock.calls.every(([input]) => !/\/(RMRB|CKXX|WHB|JFJB|HQ|RMHB|SJZS)\//.test(String(input)))).toBe(true);
    },
  );

  it("reports a missing PDF without requesting an old directory", async () => {
    const { client, objects, manifestKey, fetchFn } = fixture();
    Object.assign(objects[manifestKey] as object, { availability: { pdf: "missing" } });
    await expect(loadArchivePdf(client, "rmrb", "19761009")).rejects.toThrow("暂无 PDF");
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("rejects the wrong issue rather than showing another day's PDF", async () => {
    const { client, objects, manifestKey } = fixture();
    Object.assign(objects[manifestKey] as object, { itemId: "rmrb:1976-10-08" });
    await expect(loadArchivePdf(client, "rmrb", "19761009")).rejects.toThrow("不匹配");
  });

  it("rejects impossible dates before fetching", async () => {
    const { client, fetchFn } = fixture();
    await expect(loadArchivePdf(client, "rmrb", "19760231")).rejects.toThrow("无效");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("loads legacy magazine issue keys even when catalog and index omit explicit type", async () => {
    const { client } = fixture("hq", "196419");
    await expect(loadArchiveIssueKeys(client, "hq")).resolves.toEqual(["196419"]);
    const newspaper = fixture("rmrb", "1976-10-09");
    await expect(loadArchiveIssueKeys(newspaper.client, "rmrb")).rejects.toThrow("不提供期数索引");
  });

  it("supports semantic volume-issue keys, text-only periodicals, and article fragments", async () => {
    const indexKey = "content/magazines/xqn/index.jox";
    const manifestKey = "content/magazines/xqn/items/v04-n05/manifest.jox";
    const articleKey = "content/magazines/xqn/items/v04-n05/articles/art1.jox";
    const objects: Record<string, unknown> = {
      "catalog.jox": {
        formatVersion: "jojo-catalog/1",
        datasets: [{ datasetId: "xqn", type: "magazine", title: "新青年", indexObject: indexKey }],
      },
      [indexKey]: {
        formatVersion: "jojo-delivery-index/1",
        datasetId: "xqn",
        type: "magazine",
        items: [
          {
            itemId: "xqn:v04-n05",
            itemKey: "v04-n05",
            type: "magazine",
            order: 23,
            title: "新青年 第4卷第5号",
            groupLabel: "第4卷 (1918)",
            issueLabel: "第5号",
            manifestObject: "items/v04-n05/manifest.jox",
          },
        ],
      },
      [manifestKey]: {
        formatVersion: "jojo-item-manifest/1",
        revision: 1,
        itemId: "xqn:v04-n05",
        datasetId: "xqn",
        type: "magazine",
        title: "新青年 第4卷第5号",
        language: "zh-CN",
        availability: { text: "available", pdf: "missing" },
        metadata: {},
        content: {
          schema: "jojo-content/magazine/1",
          articles: [
            { id: "article:1", order: 1, title: "狂人日记", characterCount: 500, status: "available", object: "articles/art1.jox" },
          ],
        },
        contentStats: { characterCount: 500 },
        assets: [],
        exports: [],
      },
      [articleKey]: {
        formatVersion: "jojo-fragment/1",
        itemId: "xqn:v04-n05",
        fragmentId: "article:1",
        type: "article",
        order: 1,
        title: "狂人日记",
        status: "available",
        body: { format: "text", value: "今天晚上，很好的月光。" },
        assetRefs: [],
        annotations: [],
      },
    };
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const key = new URL(String(input)).pathname.slice(1);
      if (!(key in objects)) return new Response(null, { status: 404 });
      return new Response(transformJoxBytes(gzipSync(strToU8(JSON.stringify(objects[key]))), key).slice().buffer);
    });
    const client = new JoxClient("https://cdn.example/", fetchFn);

    const entries = await loadArchiveIssueEntries(client, "xqn");
    expect(entries).toEqual([
      expect.objectContaining({
        itemKey: "v04-n05",
        groupLabel: "第4卷 (1918)",
        issueLabel: "第5号",
      }),
    ]);

    const loaded = await loadArchiveIssueManifest(client, "xqn", "v04-n05");
    expect(loaded.modes).toEqual({
      ebook: false,
      pdf: false,
      text: true,
      availableModes: ["text"],
      defaultMode: "text",
    });

    const fragment = await loadArchiveArticleFragment(
      client,
      loaded.manifestObject,
      loaded.manifest,
      loaded.manifest.content.articles![0]!,
    );
    expect(fragment.title).toBe("狂人日记");
    expect(fragment.body.value).toContain("很好的月光");
  });

  it("derives fallback groupLabel and issueLabel for YYYY-NN and YYYY-special-N item keys", async () => {
    const indexKey = "content/magazines/qiushi/index.jox";
    const objects: Record<string, unknown> = {
      "catalog.jox": {
        formatVersion: "jojo-catalog/1",
        datasets: [{ datasetId: "qiushi", type: "magazine", title: "求是", indexObject: indexKey }],
      },
      [indexKey]: {
        formatVersion: "jojo-delivery-index/1",
        datasetId: "qiushi",
        type: "magazine",
        items: [
          { itemKey: "2025-01", manifestObject: "items/2025/2025-01/manifest.jox" },
          { itemKey: "2025-special-2", manifestObject: "items/2025/2025-special-2/manifest.jox" },
        ],
      },
    };
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const key = new URL(String(input)).pathname.slice(1);
      if (!(key in objects)) return new Response(null, { status: 404 });
      return new Response(transformJoxBytes(gzipSync(strToU8(JSON.stringify(objects[key]))), key).slice().buffer);
    });
    const client = new JoxClient("https://cdn.example/", fetchFn);

    const entries = await loadArchiveIssueEntries(client, "qiushi");
    expect(entries).toEqual([
      expect.objectContaining({ itemKey: "2025-01", groupLabel: "2025年", issueLabel: "第1期" }),
      expect.objectContaining({ itemKey: "2025-special-2", groupLabel: "2025年", issueLabel: "增刊2" }),
    ]);
  });
});
