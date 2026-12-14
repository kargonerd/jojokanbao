import { describe, expect, it } from "vitest";
import {
  JOJO_THEME_TAGS,
  STARTER_DATASET_CURATION,
  applyStarterDatasetCuration,
  derivePeriodTags,
  parseYearRangeLabel,
  resolveCuratedDatasetTags,
  resolveDatasetCapabilities,
  resolveDatasetTags,
  resolveItemReadingModes,
} from "../src/index";
import type { JojoCatalogEntry, JojoItemManifest } from "../src/types";

describe("catalog tags and period derivation", () => {
  it("derives overlapping historical periods for cross-1949 publications", () => {
    expect(derivePeriodTags([1934, 2025])).toEqual([
      "土地革命与抗战",
      "解放战争",
      "建国初期",
      "文革十年",
      "改革开放后",
    ]);
    expect(derivePeriodTags([1946, null], 2026)).toEqual([
      "解放战争",
      "建国初期",
      "文革十年",
      "改革开放后",
    ]);
    expect(derivePeriodTags([1915, 1926])).toEqual(["建党与早期"]);
  });

  it("parses yearsLabel strings and fills default nature tags when omitted", () => {
    expect(parseYearRangeLabel("1946 — 至今")).toEqual([1946, null]);
    expect(parseYearRangeLabel("1958 — 1988")).toEqual([1958, 1988]);
    expect(parseYearRangeLabel("1936")).toEqual([1936, 1936]);

    const legacyBook: JojoCatalogEntry = {
      datasetId: "xinqingnian",
      type: "book-series",
      title: "新青年（整理本）",
      language: "zh-CN",
      yearsLabel: "1915 — 1926",
      tags: { types: ["期刊"], themes: ["时政新闻", "党史与文献"] },
      indexObject: "content/books/xinqingnian/index.jox",
    };
    expect(resolveDatasetTags(legacyBook)).toEqual({
      types: ["期刊"],
      themes: ["时政新闻", "党史与文献"],
      periods: ["建党与早期"],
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
      periods: [],
    });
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

  it("fills fallback starter themes across all six themes without overriding explicit catalog tags", () => {
    const curatedThemes = new Set(
      Object.values(STARTER_DATASET_CURATION).flatMap((item) => item.tags?.themes ?? []),
    );
    for (const theme of JOJO_THEME_TAGS) {
      expect(curatedThemes.has(theme)).toBe(true);
    }

    const uncuratedBook: JojoCatalogEntry = {
      datasetId: "mao-ze-dong-xuan-ji",
      type: "book-series",
      title: "毛泽东选集",
      language: "zh-CN",
      indexObject: "content/books/mao-ze-dong-xuan-ji/index.jox",
    };
    expect(resolveCuratedDatasetTags(uncuratedBook)).toEqual({
      types: ["图书文献"],
      themes: ["党史与文献"],
      periods: ["建党与早期", "土地革命与抗战", "解放战争", "建国初期"],
    });

    const explicitBook: JojoCatalogEntry = {
      ...uncuratedBook,
      tags: { themes: ["哲学思想"], periods: ["建国初期"] },
    };
    expect(resolveCuratedDatasetTags(explicitBook)).toEqual({
      types: ["图书文献"],
      themes: ["哲学思想"],
      periods: ["建国初期"],
    });

    expect(applyStarterDatasetCuration({
      datasetId: "xin-qing-nian-yuan-ban",
      type: "book-series",
    }).tags?.types).toEqual(["期刊", "图书文献"]);
  });
});
