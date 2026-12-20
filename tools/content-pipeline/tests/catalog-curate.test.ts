import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  ARCHIVE_PUBLICATION_BY_ID,
  JOJO_THEME_TAGS,
  gunzipJoxJson,
  transformJoxBytes,
  type JojoCatalog,
  type JojoDatasetIndex,
} from "@jojo/content";
import { afterEach, describe, expect, it } from "vitest";
import { curateDeliveryCatalog, loadCatalogCuration } from "../src/catalog-curate";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function putJox(root: string, key: string, value: unknown) {
  const target = path.join(root, ...key.split("/"));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, transformJoxBytes(gzipSync(JSON.stringify(value)), key));
}

describe("catalog curation registry", () => {
  it("applies curated tags, display labels, descriptions, sortWeight, and capabilities without rebuilding payloads", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "jojo-curate-"));
    tempDirs.push(root);
    const delivery = path.join(root, "delivery");
    await putJox(delivery, "catalog.jox", {
      formatVersion: "jojo-catalog/1",
      revision: 1,
      updatedAt: "2026-10-01T00:00:00Z",
      datasets: [
        {
          datasetId: "sjzs",
          type: "magazine",
          title: "世界知识",
          language: "zh-CN",
          indexObject: "content/newspapers/sjzs/index.jox",
          periodical: { issueScheme: "group-issue", defaultItemKey: "196513" },
        },
        {
          datasetId: "xin-qing-nian-zheng-li-ben",
          type: "book-series",
          title: "新青年（整理本）",
          language: "zh-CN",
          indexObject: "content/books/xin-qing-nian-zheng-li-ben/index.jox",
          aiEnabled: true,
        },
      ],
    } satisfies JojoCatalog);

    await putJox(delivery, "content/books/xin-qing-nian-zheng-li-ben/index.jox", {
      formatVersion: "jojo-delivery-index/1",
      revision: 1,
      datasetId: "xin-qing-nian-zheng-li-ben",
      type: "book-series",
      title: "新青年（整理本）",
      language: "zh-CN",
      items: [],
    } satisfies JojoDatasetIndex);

    const curationPath = path.join(root, "curation.json");
    await writeFile(curationPath, JSON.stringify({
      formatVersion: "jojo-catalog-curation/1",
      datasets: {
        "xin-qing-nian-zheng-li-ben": {
          yearsLabel: "1915 — 1926",
          yearRange: [1915, 1926],
          sortWeight: 98,
          description: "五四新文化运动及建党早期重要期刊校勘整理本。",
          tags: {
            types: ["期刊", "图书"],
            themes: ["党史文献", "文学"],
            labels: ["五四时期", "整理本"],
          },
          capabilities: { ebook: true, search: true, ai: true },
        },
        "sjzs": {
          yearsLabel: "1934 — 2025",
          yearRange: [1934, 2025],
          sortWeight: 90,
          description: "横跨九十余年的连续国际政治期刊。",
          tags: {
            types: ["期刊"],
            labels: ["国际问题"],
          },
          capabilities: { pdf: true, text: false, search: false, ai: false },
          periodical: { issueScheme: "group-issue", enableTextLayer: true },
        },
      },
    }));

    const result = await curateDeliveryCatalog({
      deliveryRoot: delivery,
      curationPath,
      updatedAt: "2026-10-02T00:00:00Z",
    });
    expect(result).toEqual({ datasets: 2, curatedDatasets: 2, indexesUpdated: 1 });

    const catalog = await gunzipJoxJson<JojoCatalog>(
      new Uint8Array(await readFile(path.join(delivery, "catalog.jox"))),
      "catalog.jox",
    );
    expect(catalog.revision).toBe(2);
    expect(catalog.datasets.map((d) => d.datasetId)).toEqual([
      "xin-qing-nian-zheng-li-ben",
      "sjzs",
    ]);
    expect(catalog.datasets[0]).toMatchObject({
      datasetId: "xin-qing-nian-zheng-li-ben",
      description: "五四新文化运动及建党早期重要期刊校勘整理本。",
      tags: {
        types: ["期刊", "图书"],
        themes: ["党史文献", "文学"],
        labels: ["五四时期", "整理本"],
      },
      capabilities: { ebook: true, search: true, ai: true },
    });
    expect(catalog.datasets[1]?.tags).toEqual({
      types: ["期刊"],
      labels: ["国际问题"],
    });
    expect(catalog.datasets[1]?.periodical).toEqual({
      issueScheme: "group-issue",
      defaultItemKey: "196513",
      enableTextLayer: true,
    });

    const index = await gunzipJoxJson<JojoDatasetIndex>(
      new Uint8Array(await readFile(path.join(delivery, "content/books/xin-qing-nian-zheng-li-ben/index.jox"))),
      "content/books/xin-qing-nian-zheng-li-ben/index.jox",
    );
    expect(index.revision).toBe(2);
    expect(index.tags).toEqual({
      types: ["期刊", "图书"],
      themes: ["党史文献", "文学"],
      labels: ["五四时期", "整理本"],
    });
  });

  it("loads the repository catalog-curation.json registry with all periodicals and book categories", async () => {
    const curationPath = path.resolve(import.meta.dirname, "../../catalog-curation.json");
    const datasets = await loadCatalogCuration(curationPath);

    expect(datasets.rmrb?.yearsLabel).toBe(ARCHIVE_PUBLICATION_BY_ID.rmrb.years);
    expect(datasets.rmrb?.description).toContain("中国共产党中央委员会机关报");
    expect(datasets.hq?.capabilities?.search).toBe(true);
    expect(datasets.qiushi?.capabilities).toMatchObject({ pdf: false, text: true });
    expect(datasets["1844-nian-jing-ji-xue-zhe-xue-shou-gao"]?.tags?.themes).toEqual([
      "马列毛经典",
      "哲学",
      "政治经济学",
    ]);

    const themes = new Set(
      Object.values(datasets).flatMap((entry) => entry.tags?.themes ?? []),
    );
    for (const theme of JOJO_THEME_TAGS) {
      expect(themes.has(theme)).toBe(true);
    }
  });
});
