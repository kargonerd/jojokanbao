import type { JojoCatalogEntry, JojoDatasetItemSummary } from "@jojo/content";
import { describe, expect, it } from "vitest";
import {
  createMobileBookSearchResult,
  fuzzyBookTitleScore,
  resolveLegacyBookResume,
  selectPublishedBooks,
  selectPublishedBookVolumes,
} from "./books";
import { selectPublishedPeriodicals } from "./periodicals";

describe("mobile book catalog", () => {
  it("migrates a legacy whole-book percentage to a chapter position", () => {
    const chapters = [{ id: "one" }, { id: "two" }, { id: "three" }, { id: "four" }];
    expect(resolveLegacyBookResume(chapters, 63)).toEqual({ chapterId: "three", chapterProgress: 0.52 });
    expect(resolveLegacyBookResume(chapters, 100)).toEqual({ chapterId: "four", chapterProgress: 1 });
    expect(resolveLegacyBookResume(chapters, 0)).toBeUndefined();
  });

  it("keeps only published books and series in title order", () => {
    const entries = [
      { datasetId: "paper", type: "newspaper", title: "报纸", indexObject: "paper.jox", language: "zh" },
      { datasetId: "draft", type: "book", title: "草稿", indexObject: "draft.jox", language: "zh", publicationStatus: "draft" },
      { datasetId: "b", type: "book-series", title: "乙书", indexObject: "b.jox", language: "zh" },
      { datasetId: "a", type: "book", title: "甲书", indexObject: "a.jox", language: "zh", aiEnabled: true },
    ] satisfies JojoCatalogEntry[];
    expect(selectPublishedBooks(entries).map((book) => book.datasetId)).toEqual(["a", "b"]);
    expect(selectPublishedBooks(entries).find((book) => book.datasetId === "a")?.aiEnabled).toBe(true);
  });

  it("sorts published volumes by order and then title", () => {
    const base = { type: "book-volume", manifestObject: "manifest.jox" } as const;
    const items = [
      { ...base, itemId: "b", itemKey: "b", title: "乙", order: 2 },
      { ...base, itemId: "draft", itemKey: "draft", title: "草稿", order: 0, publicationStatus: "draft" },
      { ...base, itemId: "a", itemKey: "a", title: "甲", order: 1 },
    ] satisfies JojoDatasetItemSummary[];
    expect(selectPublishedBookVolumes(items).map((item) => item.itemId)).toEqual(["a", "b"]);
  });

  it("uses the same fuzzy title matching as the Web library", () => {
    expect(fuzzyBookTitleScore("《资本论》第一卷", "资本论")).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(fuzzyBookTitleScore("马克思恩格斯文集", "马恩文")).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(fuzzyBookTitleScore("毛泽东选集", "资本论")).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isFinite(fuzzyBookTitleScore("毛泽东选集", "mao"))).toBe(true);
    expect(Number.isFinite(fuzzyBookTitleScore("毛泽东选集", "mzd"))).toBe(true);
    expect(Number.isFinite(fuzzyBookTitleScore("毛泽东选集", "mao选"))).toBe(true);
  });

  it("builds a bounded in-book search excerpt with an exact match", () => {
    const result = createMobileBookSearchResult(
      "chapter-1",
      "第一章",
      `${"前".repeat(80)}劳动创造价值${"后".repeat(100)}`,
      "创造价值",
    );
    expect(result).toMatchObject({
      chapterId: "chapter-1",
      chapterTitle: "第一章",
      match: "创造价值",
      leadingEllipsis: true,
      trailingEllipsis: true,
    });
    expect(result?.before.endsWith("劳动")).toBe(true);
  });

  it("merges dynamic periodicals with curated tags and capabilities", () => {
    const entries: JojoCatalogEntry[] = [
      {
        datasetId: "jczbrb",
        type: "newspaper",
        title: "晋察冀日报",
        language: "zh-CN",
        yearsLabel: "1937–1948",
        yearRange: [1937, 1948],
        indexObject: "content/newspapers/jczbrb/index.jox",
        tags: { types: ["报纸"], themes: [], labels: ["根据地报刊"] },
        capabilities: { pdf: false, text: true },
        periodical: { issueScheme: "group-issue", defaultItemKey: "19480101" },
      },
    ];
    const resolved = selectPublishedPeriodicals(entries);
    const jczb = resolved.find((item) => item.datasetId === "jczbrb");
    expect(jczb).toBeDefined();
    expect(jczb?.defaultIssueId).toBe("19480101");
    expect(jczb?.tags).toEqual({ types: ["报纸"], themes: [], labels: ["根据地报刊"] });
    expect(jczb?.capabilities).toMatchObject({ pdf: false, text: true });
    expect(resolved.some((item) => item.datasetId === "rmrb")).toBe(true);
  });
});
