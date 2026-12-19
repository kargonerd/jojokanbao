import { describe, expect, it } from "vitest";
import {
  JOJO_THEME_TAGS,
  STARTER_DATASET_CURATION,
  applyStarterDatasetCuration,
  collectAvailableThemeTags,
  parseYearRangeLabel,
  resolveCuratedDatasetTags,
  resolveDatasetCapabilities,
  resolveDatasetTags,
  resolveItemReadingModes,
} from "../src/index";
import type { JojoCatalogEntry, JojoItemManifest } from "../src/types";

describe("catalog tags and reading capabilities", () => {
  it("parses yearsLabel strings and resolves types, themes, and display labels", () => {
    expect(parseYearRangeLabel("1946 — 至今")).toEqual([1946, null]);
    expect(parseYearRangeLabel("1958 — 1988")).toEqual([1958, 1988]);
    expect(parseYearRangeLabel("1936")).toEqual([1936, 1936]);

    const legacyBook: JojoCatalogEntry = {
      datasetId: "xinqingnian",
      type: "book-series",
      title: "新青年（整理本）",
      language: "zh-CN",
      yearsLabel: "1915 — 1926",
      tags: { types: ["期刊"], themes: ["党史文献", "文学"], labels: ["新文化运动"] },
      indexObject: "content/books/xinqingnian/index.jox",
    };
    expect(resolveDatasetTags(legacyBook)).toEqual({
      types: ["期刊"],
      themes: ["党史文献", "文学"],
      labels: ["新文化运动"],
    });

    const plainLegacyPaper: JojoCatalogEntry = {
      datasetId: "hq",
      type: "magazine",
      title: "红旗",
      language: "zh-CN",
      indexObject: "content/newspapers/hq/index.jox",
    };
    expect(resolveDatasetTags(plainLegacyPaper)).toEqual({
      types: ["期刊"],
      themes: [],
      labels: [],
    });
  });

  it("collects distinct themes in canonical order while preserving custom themes", () => {
    const collected = collectAvailableThemeTags([
      { tags: { themes: ["政治经济学", "自定义分类"] } },
      { tags: { themes: [] } },
      { tags: { themes: ["马列毛经典", "哲学", "马列毛经典"] } },
      { tags: {} },
    ]);
    expect(collected).toEqual(["马列毛经典", "哲学", "政治经济学", "自定义分类"]);
  });

  it("decouples dataset capabilities from aiEnabled and book/periodical type", () => {
    expect(resolveDatasetCapabilities({
      type: "book",
      aiEnabled: false,
    })).toEqual({
      pdf: false,
      text: false,
      ebook: true,
      search: true,
      ai: false,
    });

    expect(resolveDatasetCapabilities({
      type: "magazine",
      capabilities: { pdf: false, text: true, search: true, ai: true },
    })).toEqual({
      pdf: false,
      text: true,
      ebook: false,
      search: true,
      ai: true,
    });
  });

  it("detects ebook, pdf, and article-text reading modes on item manifests", () => {
    const base: JojoItemManifest = {
      formatVersion: "jojo-item-manifest/1",
      revision: 1,
      itemId: "rmrb:1976-09-10",
      datasetId: "rmrb",
      type: "newspaper",
      title: "人民日报 1976-09-10",
      language: "zh-CN",
      availability: { text: "available", pdf: "available" },
      metadata: {},
      content: {
        schema: "jojo-content/newspaper/1",
        articles: [
          { id: "a1", order: 1, title: "头条", characterCount: 300, status: "available", object: "articles/a1.jox" },
          { id: "a2", order: 2, title: "缺失", characterCount: 0, status: "missing", object: null },
        ],
      },
      contentStats: { characterCount: 300 },
      assets: [
        { id: "pdf1", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/issue.pdf.jox", size: 100, sha256: "abc" },
      ],
      exports: [],
    };
    expect(resolveItemReadingModes(base)).toEqual({
      ebook: false,
      pdf: true,
      text: true,
      availableModes: ["pdf", "text"],
      defaultMode: "pdf",
    });

    const textOnly = {
      ...base,
      availability: { text: "available" as const, pdf: "missing" as const },
      assets: [],
    };
    expect(resolveItemReadingModes(textOnly)).toEqual({
      ebook: false,
      pdf: false,
      text: true,
      availableModes: ["text"],
      defaultMode: "text",
    });

    const pdfBook: JojoItemManifest = {
      ...base,
      type: "book",
      availability: { text: "missing", pdf: "available" },
      content: { schema: "jojo-content/book/1", chapters: [] },
    };
    expect(resolveItemReadingModes(pdfBook)).toEqual({
      ebook: false,
      pdf: true,
      text: false,
      availableModes: ["pdf"],
      defaultMode: "pdf",
    });
  });

  it("fills fallback starter categories and labels while respecting explicit overrides", () => {
    const curatedThemes = new Set(
      Object.values(STARTER_DATASET_CURATION).flatMap((item) => item.tags?.themes ?? []),
    );
    for (const theme of JOJO_THEME_TAGS) {
      expect(curatedThemes.has(theme)).toBe(true);
    }

    const uncuratedPaper: JojoCatalogEntry = {
      datasetId: "rmrb",
      type: "newspaper",
      title: "人民日报",
      language: "zh-CN",
      indexObject: "content/newspapers/rmrb/index.jox",
    };
    expect(resolveCuratedDatasetTags(uncuratedPaper)).toEqual({
      types: ["报纸"],
      themes: [],
      labels: [],
    });

    const uncuratedBook: JojoCatalogEntry = {
      datasetId: "mao-ze-dong-xuan-ji",
      type: "book-series",
      title: "毛泽东选集",
      language: "zh-CN",
      indexObject: "content/books/mao-ze-dong-xuan-ji/index.jox",
    };
    expect(resolveCuratedDatasetTags(uncuratedBook)).toEqual({
      types: ["图书"],
      themes: ["马列毛经典"],
      labels: [],
    });

    const explicitClearedBook: JojoCatalogEntry = {
      ...uncuratedBook,
      description: "测试简介",
      tags: { themes: [], labels: ["重点文献"] },
    };
    expect(resolveCuratedDatasetTags(explicitClearedBook)).toEqual({
      types: ["图书"],
      themes: [],
      labels: ["重点文献"],
    });
    expect(applyStarterDatasetCuration(explicitClearedBook).description).toBe("测试简介");

    const xinQingNian = applyStarterDatasetCuration({
      datasetId: "xin-qing-nian-yuan-ban",
      type: "book-series",
    });
    expect(xinQingNian.tags?.themes).toEqual(["党史文献", "文学"]);
    expect(xinQingNian.tags?.labels).toBeUndefined();
    expect(applyStarterDatasetCuration(uncuratedPaper).description).toBeUndefined();

    expect(resolveDatasetTags({
      ...uncuratedBook,
      tags: { types: ["期刊", "图书"], themes: ["文学"] },
    }).types).toEqual(["期刊", "图书"]);
  });
});
