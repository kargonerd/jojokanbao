import { StrictMode, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { gzipSync } from "node:zlib";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transformJoxBytes, type JojoCatalog, type JojoDatasetIndex, type JojoFragment, type JojoItemManifest } from "@jojo/content";
import { useAccountSessionStore } from "../src/account/session";
import { AppRoutes } from "../src/App";
import { ReaderPage as PeriodicalReaderPage } from "../src/archive/pages/ReaderPage";

const pdfMocks = vi.hoisted(() => ({
  usePdfDocument: vi.fn(),
  PdfViewer: vi.fn(),
  fetchPdfDownloadBytes: vi.fn(),
}));

vi.mock("@jojo/pdf-viewer", async () => {
  const actual = await vi.importActual<typeof import("@jojo/pdf-viewer")>("@jojo/pdf-viewer");
  return {
    ...actual,
    usePdfDocument: pdfMocks.usePdfDocument,
    PdfViewer: (props: Record<string, unknown>) => {
      pdfMocks.PdfViewer(props);
      return <div data-testid="mock-pdf-viewer">PDF Viewer</div>;
    },
    fetchPdfDownloadBytes: pdfMocks.fetchPdfDownloadBytes,
  };
});

vi.mock("../src/rag/components/BookReader", () => ({
  BookReader: ({ embedded, children }: { embedded?: boolean; children?: ReactNode }) => (
    <div data-testid="mock-periodical-ebook-reader" data-embedded={embedded ? "true" : "false"}>
      {children}
    </div>
  ),
}));

vi.mock("../src/reading/SpeechPlayer", () => ({
  SpeechPlayer: () => null,
}));

function encodeJoxJson(value: unknown, key: string): ArrayBuffer {
  const gz = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(value), "utf8")));
  return transformJoxBytes(gz, key).slice().buffer;
}

const TEST_CATALOG: JojoCatalog = {
  formatVersion: "jojo-catalog/1",
  revision: 1,
  updatedAt: "2026-11-30T00:00:00Z",
  datasets: [
    {
      datasetId: "jczbrb",
      type: "newspaper",
      title: "晋察冀日报",
      language: "zh-CN",
      indexObject: "content/newspapers/jczbrb/index.jox",
      capabilities: { pdf: false, text: true, search: false, ai: false },
      periodical: { issueScheme: "group-issue", defaultItemKey: "19480101" },
      publicationStatus: "published",
      access: "public",
    },
    {
      datasetId: "dualpaper",
      type: "newspaper",
      title: "双轨日报",
      language: "zh-CN",
      indexObject: "content/newspapers/dualpaper/index.jox",
      capabilities: { pdf: true, text: true, search: false, ai: false },
      periodical: { issueScheme: "calendar-date", defaultItemKey: "19550501" },
      publicationStatus: "published",
      access: "public",
    },
    {
      datasetId: "xqn_journal",
      type: "magazine",
      title: "新青年整理本",
      language: "zh-CN",
      indexObject: "content/magazines/xqn_journal/index.jox",
      capabilities: { pdf: true, text: false, search: false, ai: false },
      periodical: { issueScheme: "group-issue", defaultItemKey: "v04-n05" },
      publicationStatus: "published",
      access: "public",
    },
    {
      datasetId: "pdf-book-xqn",
      type: "book",
      title: "新青年影印汇编",
      language: "zh-CN",
      indexObject: "content/books/pdf-book-xqn/index.jox",
      capabilities: { pdf: true, text: false, ebook: false, search: false, ai: false },
      publicationStatus: "published",
      access: "public",
    },
    {
      datasetId: "rmrb",
      title: "人民日报",
      language: "zh-CN",
      indexObject: "content/newspapers/rmrb/index.jox",
      publicationStatus: "published",
      access: "public",
    } as JojoCatalog["datasets"][number],
    {
      datasetId: "trimag",
      type: "magazine",
      title: "三模期刊",
      language: "zh-CN",
      indexObject: "content/magazines/trimag/index.jox",
      periodical: { issueScheme: "group-issue", defaultItemKey: "v01-n01" },
      publicationStatus: "published",
      access: "public",
    },
    {
      datasetId: "ebookmag",
      type: "magazine",
      title: "电子书期刊",
      language: "zh-CN",
      indexObject: "content/magazines/ebookmag/index.jox",
      capabilities: { ebook: true, pdf: false, text: false },
      periodical: { issueScheme: "group-issue", defaultItemKey: "v01-n01" },
      publicationStatus: "published",
      access: "public",
    },
  ],
};

const TEST_OBJECTS: Record<string, unknown> = {
  "catalog.jox": TEST_CATALOG,

  "content/newspapers/rmrb/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    datasetId: "rmrb",
    itemPath: "items/{YYYY}/{MM}/{YYYY-MM-DD}/manifest.jox",
    items: [
      { itemKey: "196419", manifestObject: "items/1964/196419/manifest.jox" },
    ],
  },

  "content/newspapers/rmrb/items/1976/10/1976-10-09/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    datasetId: "rmrb",
    itemId: "rmrb:1976-10-09",
    assets: [
      { id: "rmrb-pdf", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/issue.pdf.jox", sha256: "fixture" },
    ],
  },

  "content/newspapers/rmrb/items/1976/09/1976-09-18/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    datasetId: "rmrb",
    itemId: "rmrb:1976-09-18",
    type: "newspaper",
    title: "人民日报 1976-09-18",
    language: "zh-CN",
    availability: { pdf: "available", text: "available" },
    metadata: {},
    content: {
      schema: "jojo-content/newspaper/1",
      articles: [
        {
          id: "rmrb-art-1",
          order: 1,
          title: "人民日报第一篇可用社论",
          page: 1,
          pageLabel: "第 1 版",
          characterCount: 60,
          status: "available",
          object: "articles/rmrb-art-1.jox",
          sha256: "sha-rmrb-1",
        },
        {
          id: "rmrb-art-2",
          order: 2,
          title: "人民日报待补缺正文篇目",
          page: 2,
          pageLabel: "第 2 版",
          characterCount: 0,
          status: "missing",
          object: null,
        },
        {
          id: "rmrb-art-3",
          order: 3,
          title: "人民日报第三篇可用报道",
          page: 3,
          pageLabel: "第 3 版",
          characterCount: 64,
          status: "available",
          object: "articles/rmrb-art-3.jox",
          sha256: "sha-rmrb-3",
        },
        {
          id: "rmrb-art-4",
          order: 4,
          title: "人民日报暂不可用目录",
          page: 4,
          pageLabel: "第 4 版",
          characterCount: 0,
          status: "rejected",
          object: null,
        },
      ],
    },
    contentStats: { articleCount: 4, availableArticleCount: 2, characterCount: 124 },
    assets: [
      { id: "rmrb-pdf-0918", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/issue.pdf.jox", size: 100, sha256: "sha-rmrb-0918" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/newspapers/rmrb/items/1976/09/1976-09-18/articles/rmrb-art-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "rmrb:1976-09-18",
    fragmentId: "rmrb-art-1",
    type: "article",
    order: 1,
    title: "人民日报第一篇可用社论",
    status: "available",
    body: { format: "html", profile: "jojo-semantic-html/1", value: "<p>人民日报第一篇可用社论正文。</p>" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/newspapers/rmrb/items/1976/09/1976-09-18/articles/rmrb-art-3.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "rmrb:1976-09-18",
    fragmentId: "rmrb-art-3",
    type: "article",
    order: 3,
    title: "人民日报第三篇可用报道",
    status: "available",
    body: { format: "html", profile: "jojo-semantic-html/1", value: "<p>人民日报第三篇可用报道正文。</p>" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/newspapers/rmrb/items/1976/09/1976-09-19/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    datasetId: "rmrb",
    itemId: "rmrb:1976-09-19",
    type: "newspaper",
    title: "人民日报 1976-09-19",
    language: "zh-CN",
    availability: { pdf: "available", text: "available" },
    metadata: {},
    content: {
      schema: "jojo-content/newspaper/1",
      articles: [
        {
          id: "rmrb-missing-only",
          order: 1,
          title: "整期缺正文占位篇目",
          page: 1,
          pageLabel: "第 1 版",
          characterCount: 0,
          status: "missing",
          object: null,
        },
      ],
    },
    contentStats: { articleCount: 1, availableArticleCount: 0, characterCount: 0 },
    assets: [
      { id: "rmrb-pdf-0919", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/issue.pdf.jox", size: 100, sha256: "sha-rmrb-0919" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/magazines/trimag/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "trimag",
    type: "magazine",
    title: "三模期刊",
    language: "zh-CN",
    periodical: { issueScheme: "group-issue", defaultItemKey: "v01-n01" },
    items: [
      {
        itemId: "trimag:v01-n01",
        itemKey: "v01-n01",
        type: "magazine",
        order: 1,
        title: "三模期刊 第1卷第1期",
        groupLabel: "第一卷",
        issueLabel: "第1期",
        manifestObject: "items/v01-n01/manifest.jox",
      },
    ],
  } satisfies JojoDatasetIndex,

  "content/magazines/trimag/items/v01-n01/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "trimag:v01-n01",
    datasetId: "trimag",
    type: "magazine",
    title: "三模期刊 第1卷第1期",
    language: "zh-CN",
    availability: { pdf: "available", text: "available" },
    metadata: {},
    content: {
      schema: "jojo-content/magazine/1",
      chapters: [
        { id: "ch-1", order: 1, title: "发刊词", characterCount: 80, object: "chapters/ch-1.jox", size: 80, sha256: "sha-ch1" },
      ],
      articles: [
        { id: "art-1", order: 1, title: "发刊词（文本版）", characterCount: 60, status: "available", object: "articles/art-1.jox" },
      ],
    },
    contentStats: { chapterCount: 1, articleCount: 1, availableArticleCount: 1, characterCount: 80 },
    assets: [
      { id: "pdf-1", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/issue.pdf.jox", size: 100, sha256: "sha-trimag-pdf" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/magazines/trimag/items/v01-n01/chapters/ch-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "trimag:v01-n01",
    fragmentId: "ch-1",
    type: "chapter",
    order: 1,
    title: "发刊词",
    body: { format: "html", value: "<p>三模期刊电子书章节正文。</p>" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/magazines/trimag/items/v01-n01/articles/art-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "trimag:v01-n01",
    fragmentId: "art-1",
    type: "article",
    order: 1,
    title: "发刊词（文本版）",
    status: "available",
    body: { format: "text", value: "三模期刊纯文本篇目正文。" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/magazines/ebookmag/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "ebookmag",
    type: "magazine",
    title: "电子书期刊",
    language: "zh-CN",
    periodical: { issueScheme: "group-issue", defaultItemKey: "v01-n01" },
    items: [
      {
        itemId: "ebookmag:v01-n01",
        itemKey: "v01-n01",
        type: "magazine",
        order: 1,
        title: "电子书期刊 第1卷第1期",
        groupLabel: "第一卷",
        issueLabel: "第1期",
        manifestObject: "items/v01-n01/manifest.jox",
      },
    ],
  } satisfies JojoDatasetIndex,

  "content/magazines/ebookmag/items/v01-n01/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "ebookmag:v01-n01",
    datasetId: "ebookmag",
    type: "magazine",
    title: "电子书期刊 第1卷第1期",
    language: "zh-CN",
    availability: { pdf: "missing", text: "missing" },
    metadata: {},
    content: {
      schema: "jojo-content/magazine/1",
      chapters: [
        { id: "ch-1", order: 1, title: "卷首语", characterCount: 60, object: "chapters/ch-1.jox", size: 60, sha256: "sha-ech1" },
      ],
    },
    contentStats: { chapterCount: 1, characterCount: 60 },
    assets: [],
    exports: [],
  } satisfies JojoItemManifest,

  "content/magazines/ebookmag/items/v01-n01/chapters/ch-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "ebookmag:v01-n01",
    fragmentId: "ch-1",
    type: "chapter",
    order: 1,
    title: "卷首语",
    body: { format: "html", value: "<p>纯电子书模式期刊正文。</p>" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/newspapers/jczbrb/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "jczbrb",
    type: "newspaper",
    title: "晋察冀日报",
    language: "zh-CN",
    periodical: { issueScheme: "group-issue", defaultItemKey: "19480101" },
    items: [
      {
        itemId: "jczbrb:19480101",
        itemKey: "19480101",
        type: "newspaper",
        order: 1,
        title: "1948年1月1日",
        groupLabel: "1948年",
        issueLabel: "1月1日",
        availability: { pdf: "missing", text: "available" },
        manifestObject: "items/19480101/manifest.jox",
      },
      {
        itemId: "jczbrb:19480102",
        itemKey: "19480102",
        type: "newspaper",
        order: 2,
        title: "1948年1月2日",
        groupLabel: "1948年",
        issueLabel: "1月2日",
        availability: { pdf: "missing", text: "available" },
        manifestObject: "items/19480102/manifest.jox",
      },
    ],
  } satisfies JojoDatasetIndex,

  "content/newspapers/jczbrb/items/19480101/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "jczbrb:19480101",
    datasetId: "jczbrb",
    type: "newspaper",
    title: "晋察冀日报 1948年1月1日",
    language: "zh-CN",
    availability: { pdf: "missing", text: "available" },
    metadata: {},
    content: {
      schema: "jojo-content/newspaper/1",
      pages: [{ id: "p1", order: 1, number: 1, label: "第 1 版", title: null, assetRefs: [] }],
      articles: [
        {
          id: "art-1",
          order: 1,
          title: "迎接新的胜利年",
          authors: ["社论"],
          page: 1,
          pageLabel: "第 1 版",
          characterCount: 120,
          status: "available",
          object: "articles/art-1.jox",
          sha256: "sha-art-1",
        },
        {
          id: "art-2",
          order: 2,
          title: "边区生产消息简报",
          page: 2,
          pageLabel: "第 2 版",
          characterCount: 80,
          status: "available",
          object: "articles/art-2.jox",
          sha256: "sha-art-2",
        },
        {
          id: "art-3",
          order: 3,
          title: "缺字补遗启事",
          page: 2,
          pageLabel: "第 2 版",
          characterCount: 0,
          status: "missing",
          object: null,
        },
      ],
    },
    contentStats: { articleCount: 3, availableArticleCount: 2, characterCount: 200 },
    assets: [],
    exports: [],
  } satisfies JojoItemManifest,

  "content/newspapers/jczbrb/items/19480101/articles/art-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "jczbrb:19480101",
    fragmentId: "art-1",
    type: "article",
    order: 1,
    title: "迎接新的胜利年",
    status: "available",
    body: { format: "html", profile: "jojo-semantic-html/1", value: "<p>一九四八年元旦社论正文。</p>" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/newspapers/jczbrb/items/19480101/articles/art-2.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "jczbrb:19480101",
    fragmentId: "art-2",
    type: "article",
    order: 2,
    title: "边区生产消息简报",
    status: "available",
    body: { format: "text", value: "边区各地春耕准备就绪。" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/newspapers/jczbrb/items/19480102/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "jczbrb:19480102",
    datasetId: "jczbrb",
    type: "newspaper",
    title: "晋察冀日报 1948年1月2日",
    language: "zh-CN",
    availability: { pdf: "missing", text: "available" },
    metadata: {},
    content: {
      schema: "jojo-content/newspaper/1",
      articles: [
        {
          id: "art-img-1",
          order: 1,
          title: "带配图报道",
          characterCount: 20,
          status: "available",
          object: "articles/art-img-1.jox",
          sha256: "sha-art-img-1",
        },
      ],
    },
    contentStats: { articleCount: 1, availableArticleCount: 1, characterCount: 20 },
    assets: [
      { id: "asset:img-missing", type: "image", mediaType: "image/jpeg", object: "assets/missing.jpg.jox", size: 12, sha256: "missing" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/newspapers/jczbrb/items/19480102/articles/art-img-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "jczbrb:19480102",
    fragmentId: "art-img-1",
    type: "article",
    order: 1,
    title: "带配图报道",
    status: "available",
    body: {
      format: "html",
      profile: "jojo-semantic-html/1",
      value: '<p>带缺失配图的正文段落。</p><figure data-asset-id="asset:img-missing"><figcaption>图注</figcaption></figure>',
    },
    assetRefs: ["asset:img-missing"],
    annotations: [],
  } satisfies JojoFragment,

  "content/newspapers/dualpaper/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "dualpaper",
    type: "newspaper",
    title: "双轨日报",
    language: "zh-CN",
    availability: {
      formatVersion: "jojo-periodical-availability/1",
      pdf: { format: "adaptive-calendar/1", startDate: "1955-05-01", endDate: "1955-05-10", default: "available", years: {} },
      text: { format: "adaptive-calendar/1", startDate: "1955-05-01", endDate: "1955-05-10", default: "available", years: {} },
    },
    itemPath: "items/{YYYY}/{MM}/{YYYY-MM-DD}/manifest.jox",
    items: [],
  } satisfies JojoDatasetIndex,

  "content/newspapers/dualpaper/items/1955/05/1955-05-01/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "dualpaper:1955-05-01",
    datasetId: "dualpaper",
    type: "newspaper",
    title: "双轨日报 1955-05-01",
    language: "zh-CN",
    availability: { pdf: "available", text: "available" },
    metadata: {},
    content: {
      schema: "jojo-content/newspaper/1",
      articles: [
        {
          id: "dual-art-1",
          order: 1,
          title: "双轨头条社论",
          page: 1,
          pageLabel: "第 1 版",
          characterCount: 50,
          status: "available",
          object: "articles/dual-art-1.jox",
          sha256: "sha-dual-1",
        },
      ],
    },
    contentStats: { articleCount: 1, availableArticleCount: 1, characterCount: 50 },
    assets: [
      { id: "issue-pdf", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/19550501.pdf.jox", size: 100, sha256: "sha-dual-pdf" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/newspapers/dualpaper/items/1955/05/1955-05-01/articles/dual-art-1.jox": {
    formatVersion: "jojo-fragment/1",
    itemId: "dualpaper:1955-05-01",
    fragmentId: "dual-art-1",
    type: "article",
    order: 1,
    title: "双轨头条社论",
    status: "available",
    body: { format: "html", profile: "jojo-semantic-html/1", value: "<p>双轨正文与版面并存。</p>" },
    assetRefs: [],
    annotations: [],
  } satisfies JojoFragment,

  "content/magazines/xqn_journal/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "xqn_journal",
    type: "magazine",
    title: "新青年整理本",
    language: "zh-CN",
    periodical: { issueScheme: "group-issue", defaultItemKey: "v04-n05" },
    items: [
      {
        itemId: "xqn_journal:v04-n05",
        itemKey: "v04-n05",
        type: "magazine",
        order: 1,
        title: "第四卷 第5号",
        groupLabel: "第四卷",
        issueLabel: "第5号",
        availability: { pdf: "available", text: "missing" },
        manifestObject: "items/v04-n05/manifest.jox",
      },
      {
        itemId: "xqn_journal:v05-n01",
        itemKey: "v05-n01",
        type: "magazine",
        order: 2,
        title: "第五卷 第1号",
        groupLabel: "第五卷",
        issueLabel: "第1号",
        availability: { pdf: "available", text: "missing" },
        manifestObject: "items/v05-n01/manifest.jox",
      },
    ],
  } satisfies JojoDatasetIndex,

  "content/magazines/xqn_journal/items/v04-n05/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "xqn_journal:v04-n05",
    datasetId: "xqn_journal",
    type: "magazine",
    title: "新青年 第四卷第5号",
    language: "zh-CN",
    metadata: {},
    content: { schema: "jojo-content/magazine/1" },
    contentStats: { characterCount: 0 },
    assets: [
      { id: "v4-pdf", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/v04-n05.pdf.jox", size: 100, sha256: "sha-v4" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/magazines/xqn_journal/items/v05-n01/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "xqn_journal:v05-n01",
    datasetId: "xqn_journal",
    type: "magazine",
    title: "新青年 第五卷第1号",
    language: "zh-CN",
    metadata: {},
    content: { schema: "jojo-content/magazine/1" },
    contentStats: { characterCount: 0 },
    assets: [
      { id: "v5-pdf", type: "pdf", role: "issue-pdf", mediaType: "application/pdf", object: "assets/v05-n01.pdf.jox", size: 100, sha256: "sha-v5" },
    ],
    exports: [],
  } satisfies JojoItemManifest,

  "content/books/pdf-book-xqn/index.jox": {
    formatVersion: "jojo-delivery-index/1",
    revision: 1,
    datasetId: "pdf-book-xqn",
    type: "book",
    title: "新青年影印汇编",
    language: "zh-CN",
    items: [
      {
        itemId: "pdf-book-xqn:vol-1",
        itemKey: "vol-1",
        type: "book-volume",
        order: 1,
        title: "第一册",
        issueLabel: "第一册",
        manifestObject: "items/vol-1/manifest.jox",
      },
      {
        itemId: "pdf-book-xqn:vol-2",
        itemKey: "vol-2",
        type: "book-volume",
        order: 2,
        title: "第二册",
        issueLabel: "第二册",
        manifestObject: "items/vol-2/manifest.jox",
      },
    ],
  } satisfies JojoDatasetIndex,

  "content/books/pdf-book-xqn/items/vol-1/manifest.jox": {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "pdf-book-xqn:vol-1",
    datasetId: "pdf-book-xqn",
    type: "book-volume",
    title: "新青年影印汇编 第一册",
    language: "zh-CN",
    metadata: {},
    content: { schema: "jojo-content/book/1", chapters: [] },
    contentStats: { chapterCount: 0, characterCount: 0 },
    assets: [
      { id: "book-pdf-1", type: "pdf", role: "pdf", mediaType: "application/pdf", object: "assets/vol-1.pdf.jox", size: 200, sha256: "sha-book-1" },
    ],
    exports: [],
  } satisfies JojoItemManifest,
};

const readyPdfDoc = {
  numPages: 6,
  getOutline: vi.fn(async () => []),
  destroy: vi.fn(async () => undefined),
};

beforeEach(() => {
  vi.clearAllMocks();
  useAccountSessionStore.setState({ initialized: true, userId: null, displayName: null });
  pdfMocks.usePdfDocument.mockImplementation(({ url }: { url: string }) => (
    url
      ? { document: readyPdfDoc, numPages: 6, loading: false, error: null }
      : { document: null, numPages: 0, loading: false, error: null }
  ));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    const key = new URL(url, "https://blacknews.jojokanbao.cn/").pathname.replace(/^\/+/, "");
    if (!(key in TEST_OBJECTS)) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response(encodeJoxJson(TEST_OBJECTS[key], key), {
      status: 200,
      headers: { "Content-Type": "application/octet-stream" },
    });
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("decoupled three-mode readers and dynamic periodical routing", () => {
  it("opens a dynamic text-only periodical directly into lightweight text mode without PDF errors", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/jczbrb/19480101"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("一九四八年元旦社论正文。")).toBeTruthy();
    expect(screen.queryByText("没有当天文档或数据缺失")).toBeNull();
    expect(screen.queryByRole("button", { name: "原版" })).toBeNull();
    expect(document.title).toContain("晋察冀日报");

    const articleList = screen.getByRole("list", { name: "文章列表" });
    fireEvent.click(within(articleList).getByRole("button", { name: /边区生产消息简报/ }));
    expect(await screen.findByText("边区各地春耕准备就绪。")).toBeTruthy();

    fireEvent.click(within(articleList).getByRole("button", { name: /缺字补遗启事/ }));
    expect(await screen.findByText("该篇文章暂无正文文本")).toBeTruthy();
  });

  it("supports switching between Page PDF and Text mode on dual-track periodicals", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/dualpaper/19550501"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    const textBtn = await screen.findByRole("button", { name: "文本" });
    fireEvent.click(textBtn);

    expect(await screen.findByText("双轨正文与版面并存。")).toBeTruthy();
    expect(screen.queryByTestId("mock-pdf-viewer")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "原版" }));
    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
  });

  it("does not surface 读取已取消 when switching to Text mode under React StrictMode", async () => {
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/archive/dualpaper/19550501"]}>
          <Routes>
            <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "文本" }));

    expect(await screen.findByText("双轨正文与版面并存。")).toBeTruthy();
    expect(screen.queryByText("读取已取消")).toBeNull();
  });

  it("uses the 2-column group -> issue picker for non-YYYYSS periodicals", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/xqn_journal/v04-n05"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    const pickerButton = await screen.findByRole("button", { name: /第四卷 · 第5号/ });
    fireEvent.click(pickerButton);

    const groupList = screen.getByRole("listbox", { name: "分组" });
    const issueList = screen.getByRole("listbox", { name: "期次" });
    expect(within(issueList).getByRole("option", { name: "第5号" })).toBeTruthy();

    fireEvent.click(within(groupList).getByRole("option", { name: "第五卷" }));
    const vol5Issue = within(issueList).getByRole("option", { name: "第1号" });
    fireEvent.click(vol5Issue);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /第五卷 · 第1号/ })).toBeTruthy();
    });
  });

  it("redirects /archive/:publication dynamically using catalog/index defaultItemKey", async () => {
    window.history.replaceState({}, "", "/archive/jczbrb");
    render(
      <MemoryRouter initialEntries={["/archive/jczbrb"]}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(await screen.findByText("一九四八年元旦社论正文。")).toBeTruthy();
  });

  it("keeps calendar-date newspapers in date picker mode even on minimal index fixtures", async () => {
    render(
      <MemoryRouter initialEntries={["/rmrb/19761009"]}>
        <Routes>
          <Route path="/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1976年10月09日" })).toBeTruthy();
    expect(screen.queryByText("该报刊没有对应的期次。")).toBeNull();
    expect(pdfMocks.usePdfDocument).toHaveBeenCalledWith(expect.objectContaining({
      joxObjectKey: "content/newspapers/rmrb/items/1976/10/1976-10-09/assets/issue.pdf.jox",
    }));
  });

  it("supports switching across ebook, Page PDF, and article-text modes on a tri-mode periodical regardless of catalog capabilities", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/trimag/v01-n01"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const embedded = await screen.findByTestId("mock-periodical-ebook-reader");
    expect(embedded.getAttribute("data-embedded")).toBe("true");
    expect(await screen.findByText("三模期刊电子书章节正文。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "电子书" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "原版" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "文本" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "原版" }));
    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "原版" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    expect(await screen.findByText("三模期刊纯文本篇目正文。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "文本" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "电子书" }));
    expect(await screen.findByTestId("mock-periodical-ebook-reader")).toBeTruthy();
  });

  it("opens ebook-only periodicals directly in embedded ebook mode without PDF errors or mode switcher", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/ebookmag/v01-n01"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-periodical-ebook-reader")).toBeTruthy();
    expect(await screen.findByText("纯电子书模式期刊正文。")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "阅读模式" })).toBeNull();
    expect(screen.queryByText(/没有当天文档|暂无 PDF/)).toBeNull();
  });

  it("deep-links ?article=, falls back safely on unknown article IDs, shows share button, and scrolls to top on switch", async () => {
    function LocationProbe() {
      const loc = useLocation();
      return <output data-testid="reader-location">{loc.pathname}{loc.search}</output>;
    }

    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: scrollTo,
    });

    const first = render(
      <MemoryRouter initialEntries={["/archive/jczbrb/19480101?article=art-2"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<><PeriodicalReaderPage /><LocationProbe /></>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("边区各地春耕准备就绪。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "复制阅读链接" })).toBeTruthy();

    const articleList = screen.getByRole("list", { name: "文章列表" });
    fireEvent.click(within(articleList).getByRole("button", { name: /迎接新的胜利年/ }));
    expect(await screen.findByText("一九四八年元旦社论正文。")).toBeTruthy();
    expect(screen.getByTestId("reader-location").textContent).toBe("/archive/jczbrb/19480101?article=art-1");
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    first.unmount();

    render(
      <MemoryRouter initialEntries={["/archive/jczbrb/19480101?article=does-not-exist"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("一九四八年元旦社论正文。")).toBeTruthy();
  });

  it("keeps article text readable when an embedded image asset fails to load", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/jczbrb/19480102"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("带缺失配图的正文段落。")).toBeTruthy();
    expect(screen.getByText("图注")).toBeTruthy();
  });

  it("routes mouse wheel events in the 2-column group-issue picker to the hovered column", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/xqn_journal/v04-n05"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /第四卷 · 第5号/ }));

    const groupList = screen.getByRole("listbox", { name: "分组" });
    const issueList = screen.getByRole("listbox", { name: "期次" });
    for (const list of [groupList, issueList]) {
      Object.defineProperty(list, "scrollHeight", { value: 600, configurable: true });
      Object.defineProperty(list, "clientHeight", { value: 200, configurable: true });
      list.scrollTop = 100;
    }

    fireEvent.wheel(within(groupList).getByRole("option", { name: "第四卷" }), { deltaY: 60 });
    expect(groupList.scrollTop).toBe(160);
    expect(issueList.scrollTop).toBe(100);

    fireEvent.wheel(within(issueList).getByRole("option", { name: "第5号" }), { deltaY: 40 });
    expect(groupList.scrollTop).toBe(160);
    expect(issueList.scrollTop).toBe(140);
  });

  it("allows collapsing and re-expanding 本期篇目 on desktop", async () => {
    render(
      <MemoryRouter initialEntries={["/archive/jczbrb/19480101"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("一九四八年元旦社论正文。")).toBeTruthy();
    expect(screen.getByRole("list", { name: "文章列表" })).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "收起本期篇目" })[0]!);
    expect(screen.queryByRole("list", { name: "文章列表" })).toBeNull();
    expect(screen.getByRole("button", { name: /展开篇目/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /展开篇目/ }));
    expect(screen.getByRole("list", { name: "文章列表" })).toBeTruthy();
  });

  it("collapses 本期篇目 by default on mobile and opens a dismissible bottom sheet that auto-closes on selection", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      render(
        <MemoryRouter initialEntries={["/archive/jczbrb/19480101"]}>
          <Routes>
            <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
          </Routes>
        </MemoryRouter>,
      );

      expect(await screen.findByText("一九四八年元旦社论正文。")).toBeTruthy();
      expect(screen.queryByRole("list", { name: "文章列表" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "展开本期篇目" }));
      const dialog = screen.getByRole("dialog", { name: "本期篇目" });
      fireEvent.click(within(dialog).getByRole("button", { name: /边区生产消息简报/ }));

      expect(await screen.findByText("边区各地春耕准备就绪。")).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "本期篇目" })).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("lifts the cinnabar underline mode switcher into AppHeader on mobile and attaches self-selection to periodical text", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 720px)" || query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    pdfMocks.usePdfDocument.mockReturnValue({
      document: { numPages: 6 },
      loading: false,
      error: null,
      numPages: 6,
    });

    try {
      render(
        <MemoryRouter initialEntries={["/archive/dualpaper/19550501"]}>
          <AppRoutes />
        </MemoryRouter>,
      );

      const modeGroup = await screen.findByRole("group", { name: "阅读模式" });
      const mobileHeaderTitle = document.querySelector<HTMLElement>(".app-header .app-mobile-title");
      const toolbar = document.querySelector<HTMLElement>("[data-reader-toolbar]");
      expect(mobileHeaderTitle?.contains(modeGroup)).toBe(true);
      expect(toolbar?.contains(modeGroup)).toBe(false);

      const dateButton = screen.getByRole("button", { name: "1955年05月01日" });
      expect(dateButton.className).toContain("min-w-[116px]");

      fireEvent.click(within(modeGroup).getByRole("button", { name: "文本" }));
      expect(await screen.findByText("双轨正文与版面并存。")).toBeTruthy();
      const articleSurface = document.querySelector<HTMLElement>("[data-periodical-article-content]");
      expect(articleSurface?.querySelector("[data-self-selection-layer]")).not.toBeNull();
      expect(articleSurface?.style.userSelect).toBe("none");
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("hides missing and rejected 人民日报 articles from TOC and navigation, and omits Text tab when an issue has zero available articles", async () => {
    const first = render(
      <MemoryRouter initialEntries={["/archive/rmrb/19760918"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "文本" }));

    expect(await screen.findByText("人民日报第一篇可用社论正文。")).toBeTruthy();
    const toc = screen.getByRole("complementary", { name: "本期篇目" });
    expect(toc.textContent).toContain("（2 篇）");
    expect(toc.textContent).not.toContain("2/4");

    const articleList = within(toc).getByRole("list", { name: "文章列表" });
    expect(within(articleList).getByRole("button", { name: /人民日报第一篇可用社论/ })).toBeTruthy();
    expect(within(articleList).getByRole("button", { name: /人民日报第三篇可用报道/ })).toBeTruthy();
    expect(within(articleList).queryByText("人民日报待补缺正文篇目")).toBeNull();
    expect(within(articleList).queryByText("人民日报暂不可用目录")).toBeNull();
    expect(within(articleList).queryByText("缺正文")).toBeNull();
    expect(within(articleList).queryByText("暂不可用")).toBeNull();

    const nav = screen.getByRole("navigation", { name: "上下篇导航" });
    fireEvent.click(within(nav).getByRole("button", { name: /下一篇.*人民日报第三篇可用报道/ }));
    expect(await screen.findByText("人民日报第三篇可用报道正文。")).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "上下篇导航" })).queryByRole("button", { name: /下一篇/ })).toBeNull();

    first.unmount();

    render(
      <MemoryRouter initialEntries={["/archive/rmrb/19760919"]}>
        <Routes>
          <Route path="/archive/:publication/:id" element={<PeriodicalReaderPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mock-pdf-viewer")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("group", { name: "阅读模式" })).toBeNull();
      expect(screen.queryByRole("button", { name: "文本" })).toBeNull();
    });
  });
});
