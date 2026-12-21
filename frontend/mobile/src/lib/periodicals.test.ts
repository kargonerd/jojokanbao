import { describe, expect, it } from "vitest";
import { selectPublishedPeriodicals } from "./periodicals";

describe("selectPublishedPeriodicals", () => {
  it("excludes JOJO Times news-* feeds, parses full year ranges, and keeps dynamic periodicals", () => {
    const items = selectPublishedPeriodicals([
      {
        datasetId: "news-ap",
        type: "newspaper",
        title: "AP News",
        language: "en",
        indexObject: "content/newspapers/ap/index.jox",
        publicationStatus: "published",
        access: "authenticated",
      },
      {
        datasetId: "xqn",
        type: "magazine",
        title: "新青年",
        language: "zh-CN",
        yearsLabel: "1915 — 1926",
        yearRange: [1915, 1926],
        indexObject: "content/newspapers/xqn/index.jox",
        publicationStatus: "published",
      },
    ]);

    expect(items.some((item) => item.datasetId === "news-ap")).toBe(false);
    expect(items.find((item) => item.datasetId === "xqn")).toMatchObject({
      title: "新青年",
      yearRange: [1915, 1926],
    });
    expect(items.find((item) => item.datasetId === "rmrb")?.yearRange).toEqual([1946, null]);
    expect(items.find((item) => item.datasetId === "ckxx")?.yearRange).toEqual([1957, 1998]);
    expect(items.find((item) => item.datasetId === "rmhb")?.yearRange).toEqual([1950, 1976]);
  });
});
