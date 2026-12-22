import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { transformJoxBytes, type TimesTimelineIndex } from "@jojo/content";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VERIFY_USER_AGENT,
  collectMutableCdnTargets,
  mutableCachePolicyViolation,
  verifyDeliveryCdnCache,
} from "../src/verify-cdn-cache.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeJox(root: string, objectKey: string, value: unknown): Promise<void> {
  const clear = Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
  const target = path.join(root, ...objectKey.split("/"));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, transformJoxBytes(gzipSync(clear), objectKey));
}

async function createDeliveryFixture(options: { withNewspaperDate?: boolean } = {}): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jojo-cdn-verify-"));
  tempDirs.push(dir);
  const index: TimesTimelineIndex = {
    formatVersion: "jojo-news-timeline-index/1",
    updatedAt: "2026-12-22T14:30:00.000Z",
    dates: [
      {
        date: "2026-12-22",
        object: "dates/2026/12/2026-12-22.jox",
        articleCount: 60,
        pages: [
          { object: "dates/2026/12/2026-12-22/page-0001.jox", articleCount: 50 },
          { object: "dates/2026/12/2026-12-22/page-0002.jox", articleCount: 10 },
        ],
      },
    ],
    sources: [{ id: "nyt", name: "The New York Times", language: "en" }],
  };
  await writeJox(dir, "content/timeline/index.jox", index);
  if (options.withNewspaperDate) {
    await writeJox(dir, "content/newspapers/nyt/dates/2026/12/2026-12-22.jox", { ok: true });
  }
  return dir;
}

describe("mutableCachePolicyViolation", () => {
  it("accepts EdgeOne max-age=0, B2 max-age=60, and no-cache/no-store", () => {
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "max-age=0" }))).toBeNull();
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "public, max-age=60, must-revalidate", age: "45" }))).toBeNull();
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "no-cache" }))).toBeNull();
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "no-store" }))).toBeNull();
  });

  it("rejects long max-age, long s-maxage, missing Cache-Control, and stale Age headers", () => {
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "max-age=864000" }))).toContain("max-age=864000");
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "no-cache, s-maxage=864000" }))).toContain("s-maxage=864000");
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "public" }))).toContain("lacks max-age");
    expect(mutableCachePolicyViolation(new Headers())).toContain("missing Cache-Control");
    expect(mutableCachePolicyViolation(new Headers({ "cache-control": "max-age=0", age: "50393" }))).toContain("Age header 50393s");
  });
});

describe("verifyDeliveryCdnCache", () => {
  it("collects timeline index, latest day, first page, and updated newspaper date object", async () => {
    const dir = await createDeliveryFixture({ withNewspaperDate: true });
    expect(await collectMutableCdnTargets(dir)).toEqual([
      "content/timeline/index.jox",
      "content/timeline/dates/2026/12/2026-12-22.jox",
      "content/timeline/dates/2026/12/2026-12-22/page-0001.jox",
      "content/newspapers/nyt/dates/2026/12/2026-12-22.jox",
    ]);
  });

  it("passes when CDN serves all mutable objects with max-age=0 using JOJO-Verify UA", async () => {
    const dir = await createDeliveryFixture({ withNewspaperDate: true });
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(init?.method).toBe("HEAD");
      expect((init?.headers as Record<string, string>)["User-Agent"]).toBe(VERIFY_USER_AGENT);
      return new Response(null, {
        status: 200,
        headers: { "cache-control": "max-age=0", age: "12", "eo-cache-status": "HIT" },
      });
    });

    const result = await verifyDeliveryCdnCache({
      deliveryRoot: dir,
      cdnBase: "https://blacknews.jojokanbao.cn",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.violations).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.targets).toHaveLength(4);
    expect(result.targets.every((entry) => entry.status === "ok")).toBe(true);
  });

  it("flags EdgeOne 10-day fallback on dates/page-0001.jox as a violation", async () => {
    const dir = await createDeliveryFixture();
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      const isDateObject = url.includes("/dates/");
      return new Response(null, {
        status: 200,
        headers: isDateObject
          ? { "cache-control": "max-age=864000", age: "50393", "eo-cache-status": "HIT" }
          : { "cache-control": "max-age=0", age: "5", "eo-cache-status": "HIT" },
      });
    });

    const result = await verifyDeliveryCdnCache({
      deliveryRoot: dir,
      cdnBase: "https://blacknews.jojokanbao.cn",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.warnings).toEqual([]);
    expect(result.violations.map((entry) => entry.object)).toEqual([
      "content/timeline/dates/2026/12/2026-12-22.jox",
      "content/timeline/dates/2026/12/2026-12-22/page-0001.jox",
    ]);
  });

  it("retries once on 5xx and downgrades persistent network/5xx errors to warnings instead of violations", async () => {
    const dir = await createDeliveryFixture();
    const calls = new Map<string, number>();
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      const count = (calls.get(url) ?? 0) + 1;
      calls.set(url, count);
      if (url.endsWith("index.jox") && count === 1) {
        return new Response(null, { status: 502 });
      }
      if (url.endsWith("page-0001.jox")) {
        throw new Error("socket hang up");
      }
      return new Response(null, { status: 200, headers: { "cache-control": "max-age=0" } });
    });

    const result = await verifyDeliveryCdnCache({
      deliveryRoot: dir,
      cdnBase: "https://blacknews.jojokanbao.cn",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.violations).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.object).toBe("content/timeline/dates/2026/12/2026-12-22/page-0001.jox");
    expect(calls.get("https://blacknews.jojokanbao.cn/content/timeline/index.jox")).toBe(2);
    expect(calls.get("https://blacknews.jojokanbao.cn/content/timeline/dates/2026/12/2026-12-22/page-0001.jox")).toBe(2);
  });
});
