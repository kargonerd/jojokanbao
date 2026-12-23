import type { ComponentProps } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderScreen } from "./ReaderScreen";

const mocks = vi.hoisted(() => ({
  eInk: false,
  state: {
    hapticsEnabled: false,
    textScale: 1 as 0.9 | 1 | 1.12,
    setTextScale: vi.fn((next: 0.9 | 1 | 1.12) => {
      mocks.state.textScale = next;
    }),
    pdfClarity: null as 1 | 2 | 3 | null,
    setPdfClarity: vi.fn((next: 1 | 2 | 3) => {
      mocks.state.pdfClarity = next;
    }),
    rememberIssue: vi.fn(),
    recentIssues: [] as Array<{ publication: string; issueId: string; currentPage: number }>,
  },
  loadMobileArchivePdf: vi.fn(),
  loadMobileArchiveArticle: vi.fn(),
  loadMobileArchiveIssueOptions: vi.fn(),
  exportArchivePdfToCacheAsync: vi.fn(),
  saveExportedPdfFile: vi.fn(),
  goToPage: vi.fn(async () => undefined),
  setZoom: vi.fn(async () => undefined),
  scrollToTop: vi.fn(async () => undefined),
  clearSelection: vi.fn(async () => undefined),
  setClipboardString: vi.fn(async () => true),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "progress",
  Alert: { alert: vi.fn() },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  Linking: { openURL: vi.fn() },
  Modal: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null),
  Platform: { OS: "android", Version: 34, select: (values: { android: string }) => values.android },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Pressable: "button",
  ScrollView: "section",
  Share: { share: vi.fn() },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFillObject: {}, hairlineWidth: 1 },
  Text: "span",
  TextInput: "input",
  View: "div",
}));
vi.mock("@expo/vector-icons/Ionicons", () => ({ default: "i" }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "datepicker" }));
vi.mock("@react-native-community/slider", () => ({ default: "slider" }));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (callback: () => () => void) => useEffect(callback, [callback]) };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "main" }));
vi.mock("react-native-webview", async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  return {
    WebView: forwardRef((props: Record<string, unknown>, ref) => {
      useImperativeHandle(ref, () => ({ injectJavaScript: vi.fn() }));
      return createElement("article", { testID: "pdf-webview", ...props });
    }),
  };
});
vi.mock("../config/appVariant", () => ({ get IS_EINK_RELEASE() { return mocks.eInk; } }));
vi.mock("../components/ReaderEnvironment", () => ({ ReaderEnvironment: () => null }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setClipboardString }));
vi.mock("../lib/haptics", () => ({ impactHaptic: vi.fn(), selectionHaptic: vi.fn() }));
vi.mock("../store/mobileStore", () => ({
  useMobileStore: Object.assign(
    (select: (state: typeof mocks.state) => unknown) => select(mocks.state),
    { getState: () => mocks.state },
  ),
}));
vi.mock("../lib/pdfDownloadReceive", async () => {
  const actual = await vi.importActual<typeof import("../lib/pdfDownloadReceive")>("../lib/pdfDownloadReceive");
  return {
    ...actual,
    saveExportedPdfFile: mocks.saveExportedPdfFile,
  };
});
vi.mock("../../modules/jojo-pdf/src", async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  return {
    JojoPdfView: forwardRef((props: Record<string, unknown>, ref) => {
      useImperativeHandle(ref, () => ({
        goToPage: mocks.goToPage,
        setZoom: mocks.setZoom,
        scrollToTop: mocks.scrollToTop,
        clearSelection: mocks.clearSelection,
      }));
      return createElement("article", { ...props, testID: "jojo-pdf-view" });
    }),
    exportArchivePdfToCacheAsync: mocks.exportArchivePdfToCacheAsync,
  };
});
vi.mock("../lib/archivePdf", async () => {
  const actual = await vi.importActual<typeof import("../lib/archivePdf")>("../lib/archivePdf");
  return {
    ...actual,
    loadMobileArchivePdf: mocks.loadMobileArchivePdf,
    loadMobileArchiveArticle: mocks.loadMobileArchiveArticle,
    loadMobileArchiveIssueOptions: mocks.loadMobileArchiveIssueOptions,
  };
});

let view: ReactTestRenderer;
const pdfView = () => view.root.findByProps({ testID: "jojo-pdf-view" });
const webview = () => view.root.findByProps({ testID: "pdf-webview" });

async function emitPage(page: number, numPages = 8, showBackTop = page > 1) {
  await act(async () => {
    pdfView().props.onPageChanged({ nativeEvent: { page, numPages, showBackTop } });
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.state.recentIssues = [];
  mocks.state.pdfClarity = null;
  mocks.loadMobileArchivePdf.mockImplementation(async (pub: string, id: string) => ({
    url: `https://blacknews.jojokanbao.cn/content/newspapers/${pub}/items/${id}/assets/issue.pdf.jox?v=1`,
    objectKey: `content/newspapers/${pub}/items/${id}/assets/issue.pdf.jox`,
  }));
  mocks.loadMobileArchiveIssueOptions.mockResolvedValue({
    years: ["1964"],
    yearSeqMap: { "1964": [19, 91] },
    pdfCalendar: null,
  });
});

async function renderReader(params: Record<string, unknown> = {}) {
  const props = {
    route: { params: { publication: "rmrb", issueId: "20260906", ...params } },
    navigation: { goBack: vi.fn(), navigate: vi.fn() },
  } as unknown as ComponentProps<typeof ReaderScreen>;
  await act(async () => {
    view = create(<ReaderScreen {...props} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(async () => {
  await act(async () => view.unmount());
  vi.useRealTimers();
});

describe.each([false, true])("Native PDF reader progress (eInk=%s)", (eInk) => {
  beforeEach(() => {
    mocks.eInk = eInk;
  });

  it("loads the Delivery Jox source, saves debounced page reports, and flushes on quick exit", async () => {
    await renderReader();
    expect(pdfView().props.url).toContain("rmrb/items/20260906/assets/issue.pdf.jox");
    expect(pdfView().props.eInkMode).toBe(eInk);

    await emitPage(1, 8);
    await emitPage(2, 8);
    expect(mocks.state.rememberIssue).not.toHaveBeenCalled();
    expect(view.root.findAllByType("span").some((node) => JSON.stringify(node.props.children).includes("2/8"))).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(mocks.state.rememberIssue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ currentPage: 2, totalPages: 8, issueId: "20260906" }),
    );

    await emitPage(3, 8);
    await act(async () => view.unmount());
    expect(mocks.state.rememberIssue).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentPage: 3, issueId: "20260906" }),
    );
    expect(mocks.state.rememberIssue).toHaveBeenCalledTimes(2);
  });

  it("does not persist an unloaded document and switches issues cleanly", async () => {
    await renderReader();
    await emitPage(1, 0);
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(mocks.state.rememberIssue).not.toHaveBeenCalled();

    const prevButton = view.root.findByProps({ accessibilityLabel: "前一期" });
    await act(async () => {
      prevButton.props.onPress();
      await Promise.resolve();
    });
    expect(pdfView().props.url).toContain("20260905");
    await emitPage(4, 6);
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(mocks.state.rememberIssue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        publication: "rmrb",
        issueId: "20260905",
        title: "人民日报",
        currentPage: 4,
        totalPages: 6,
      }),
    );
  });
});

it("passes native search hit parameters directly to JojoPdfView and clears locating indicator on result", async () => {
  await renderReader({ page: 3, searchQuery: "铁路", searchQuote: "铁路通车" });
  expect(pdfView().props.initialPage).toBe(3);
  expect(pdfView().props.searchPage).toBe(3);
  expect(pdfView().props.searchQuery).toBe("铁路");
  expect(pdfView().props.searchQuote).toBe("铁路通车");
  expect(view.root.findAllByProps({ accessibilityLabel: "正在定位" })).toHaveLength(1);

  await act(async () => {
    pdfView().props.onSearchResult({ nativeEvent: { status: "found", matches: 1, page: 3 } });
  });
  expect(view.root.findAllByProps({ accessibilityLabel: "正在定位" })).toHaveLength(0);
});

it("preserves complete long article titles from native search without truncation", async () => {
  const title = `${"教育".repeat(100)}者要先受教育……`;
  await renderReader({ page: 2, searchQuery: "教育", searchTitle: title });
  expect(pdfView().props.searchQuote).toBe(title);
  expect(pdfView().props.searchPage).toBe(2);
});

it("normalizes edition outlines, filters production codes, and highlights clicked outline articles", async () => {
  await renderReader({ publication: "rmrb", issueId: "19761009" });
  await act(async () => {
    pdfView().props.onDocumentLoaded({
      nativeEvent: {
        numPages: 6,
        outline: [
          {
            title: "第03版：国内新闻",
            page: 3,
            items: [{ title: "一篇文章标题", page: 3, items: [] }],
          },
          { title: "yw1bb05b", page: 4, items: [] },
        ],
      },
    });
  });

  const outlineBtn = view.root.findByProps({ accessibilityLabel: "目录" });
  await act(async () => {
    outlineBtn.props.onPress();
  });

  expect(view.root.findByProps({ accessibilityLabel: "第三版（国内新闻）" })).toBeTruthy();
  expect(view.root.findAllByProps({ accessibilityLabel: "yw1bb05b" })).toHaveLength(0);

  const articleBtn = view.root.findByProps({ accessibilityLabel: "一篇文章标题" });
  await act(async () => {
    articleBtn.props.onPress();
  });

  expect(mocks.goToPage).toHaveBeenCalledWith(3, 0);
  expect(pdfView().props.highlightPage).toBe(3);
  expect(pdfView().props.highlightTitle).toBe("一篇文章标题");
});

it("does not reload the PDF document when reading progress updates recentIssues", async () => {
  vi.useFakeTimers();
  try {
    mocks.state.rememberIssue.mockImplementation((entry: { publication: string; issueId: string; currentPage: number }) => {
      mocks.state.recentIssues = [entry];
    });
    await renderReader({ publication: "rmrb", issueId: "19761009" });
    expect(mocks.loadMobileArchivePdf).toHaveBeenCalledTimes(1);

    await emitPage(3, 6, true);
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });

    expect(mocks.state.rememberIssue).toHaveBeenCalledWith(
      expect.objectContaining({ publication: "rmrb", issueId: "19761009", currentPage: 3 }),
    );
    expect(mocks.loadMobileArchivePdf).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("exports decrypted PDF bytes natively with progress updates", async () => {
  mocks.exportArchivePdfToCacheAsync.mockImplementation(async ({ onProgress }) => {
    onProgress?.(50, 100);
    return { uri: "file:///cache/rmrb-20260906.pdf", path: "/cache/rmrb-20260906.pdf", bytesWritten: 100 };
  });
  await renderReader();
  await emitPage(1, 4);

  const downloadBtn = view.root.findByProps({ accessibilityLabel: "下载 PDF" });
  await act(async () => {
    await downloadBtn.props.onPress();
  });

  expect(mocks.exportArchivePdfToCacheAsync).toHaveBeenCalledWith(
    expect.objectContaining({
      filename: "rmrb-20260906.pdf",
      joxObjectKey: "content/newspapers/rmrb/items/20260906/assets/issue.pdf.jox",
    }),
  );
  expect(mocks.saveExportedPdfFile).toHaveBeenCalledWith("file:///cache/rmrb-20260906.pdf", "rmrb-20260906.pdf");
});

it("displays ReaderSelectionToolbar with 复制 and 纠错 only (no AI 解释), and switches clarity labels without 1/2/3 digits", async () => {
  const navigate = vi.fn();
  await act(async () => {
    view = create(
      <ReaderScreen
        navigation={{ goBack: vi.fn(), navigate } as unknown as ComponentProps<typeof ReaderScreen>["navigation"]}
        route={{ key: "Reader-sel", name: "Reader", params: { publication: "rmrb", issueId: "20260906" } }}
      />,
    );
  });
  await act(async () => {});
  await emitPage(3, 8, true);

  const shell = view.root.findAll((node) => typeof node.props.onLayout === "function")[0]!;
  await act(async () => {
    shell.props.onLayout({ nativeEvent: { layout: { x: 0, y: 100, width: 390, height: 700 } } });
    pdfView().props.onSelectionChanged({
      nativeEvent: {
        page: 3,
        text: "从严管党治党，筑牢执政根基",
        rect: { left: 40, top: 220, right: 260, bottom: 248 },
        viewport: { width: 390, height: 700 },
      },
    });
  });

  const copyBtn = view.root.findByProps({ accessibilityLabel: "复制" });
  expect(view.root.findAllByProps({ accessibilityLabel: "AI 解释" })).toHaveLength(0);
  expect(view.root.findByProps({ accessibilityLabel: "纠错" })).toBeTruthy();

  await act(async () => {
    copyBtn.props.onPress();
  });
  expect(mocks.setClipboardString).toHaveBeenCalledWith("从严管党治党，筑牢执政根基");
  expect(mocks.clearSelection).toHaveBeenCalled();

  await act(async () => {
    pdfView().props.onSelectionChanged({
      nativeEvent: {
        page: 3,
        text: "从严管党治党",
        rect: { left: 40, top: 220, right: 180, bottom: 248 },
        viewport: { width: 390, height: 700 },
      },
    });
  });
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "纠错" }).props.onPress();
  });
  expect(navigate).toHaveBeenCalledWith(
    "Feedback",
    expect.objectContaining({
      screen: "报刊阅读",
      correction: expect.objectContaining({
        quote: "从严管党治党",
        contentType: "periodical",
        section: "第 3 页",
      }),
    }),
  );

  // Open settings and check clarity labels ("标准", "高清", "超清" without numeric prefixes)
  // as well as Android-safe vertical centering styles on the page jump TextInput.
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "设置" }).props.onPress();
  });
  const jumpInputNode = view.root.findByProps({ accessibilityLabel: "页码输入" });
  const jumpInputStyle = Object.assign(
    {},
    ...(Array.isArray(jumpInputNode.props.style) ? jumpInputNode.props.style : [jumpInputNode.props.style]),
  );
  expect(jumpInputStyle.paddingVertical).toBe(0);
  expect(jumpInputStyle.includeFontPadding).toBe(false);
  expect(jumpInputStyle.textAlignVertical).toBe("center");
  expect(jumpInputNode.props.value).toBe("3");

  // While focused, background page reports do not clobber user's typed jump number.
  await act(async () => {
    jumpInputNode.props.onFocus();
    jumpInputNode.props.onChangeText("6");
  });
  await emitPage(4, 8, true);
  expect(view.root.findByProps({ accessibilityLabel: "页码输入" }).props.value).toBe("6");
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "跳转" }).props.onPress();
  });
  expect(mocks.goToPage).toHaveBeenCalledWith(6, 0);

  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "设置" }).props.onPress();
  });
  const spanTexts = view.root.findAllByType("span").map((node) =>
    Array.isArray(node.props.children) ? node.props.children.join("") : String(node.props.children ?? ""),
  );
  expect(spanTexts).toContain("清晰度");
  expect(spanTexts).toContain("标准");
  expect(spanTexts).toContain("高清");
  expect(spanTexts).toContain("超清");
  expect(spanTexts.some((txt) => /1\s*标准|2\s*高清|3\s*超清|清晰度\s*\(/.test(txt))).toBe(false);
  // People's Daily defaults directly to 超清 (3) and persists manual clarity changes.
  expect(pdfView().props.quality).toBe(3);

  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "高清" }).props.onPress();
  });
  expect(pdfView().props.quality).toBe(2);
  expect(mocks.state.setPdfClarity).toHaveBeenCalledWith(2);

  // Close settings and verify custom JOJO date picker modal opens on toolbar date button press.
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "关闭设置" }).props.onPress();
  });
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "选择日期：2026-09-06" }).props.onPress();
  });
  const directDateInput = view.root.findByProps({ accessibilityLabel: "直接输入报刊日期" });
  await act(async () => {
    directDateInput.props.onChangeText("2026-09-05");
  });
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "跳转到输入日期" }).props.onPress();
    await Promise.resolve();
  });
  expect(pdfView().props.url).toContain("20260905");
});

it("renders group-issue magazine picker label cleanly without undefined when manifest item lacks groupLabel/issueLabel", async () => {
  mocks.loadMobileArchivePdf.mockResolvedValueOnce({
    url: "https://blacknews.jojokanbao.cn/content/newspapers/hq/items/1964/196419/assets/issue.pdf.jox",
    objectKey: "content/newspapers/hq/items/1964/196419/assets/issue.pdf.jox",
    datasetTitle: "红旗",
    item: {
      itemId: "hq-196419",
      itemKey: "196419",
      type: "magazine",
      order: 19,
      title: "1964年第19期",
      manifestObject: "content/newspapers/hq/items/1964/196419/manifest.jox",
    },
  });
  mocks.loadMobileArchiveIssueOptions.mockResolvedValueOnce({
    years: ["1964"],
    yearSeqMap: { "1964": [19] },
    groups: [
      {
        groupLabel: "1964年",
        items: [{ itemKey: "196419", groupLabel: "1964年", issueLabel: "第19期" }],
      },
      {
        groupLabel: "1965年",
        items: [{ itemKey: "196501", groupLabel: "1965年", issueLabel: "第1期" }],
      },
    ],
    pdfCalendar: null,
    datasetType: "magazine",
    datasetTitle: "红旗",
    pickerKind: "group-issue",
  });

  await renderReader({ publication: "hq", issueId: "196419" });
  expect(view.root.findByProps({ accessibilityLabel: "选择期次：1964年 · 第19期" })).toBeTruthy();
  const allTexts = view.root.findAllByType("span").map((n) => JSON.stringify(n.props.children));
  expect(allTexts.some((txt) => txt.includes("undefined"))).toBe(false);
});

it("records reading history on ready messages from text-only periodical readers", async () => {
  mocks.loadMobileArchivePdf.mockResolvedValueOnce({
    url: "",
    objectKey: "",
    mode: "web",
    datasetTitle: "求是",
  });
  mocks.loadMobileArchiveIssueOptions.mockResolvedValueOnce({
    years: [],
    yearSeqMap: {},
    groups: [],
    pdfCalendar: null,
    datasetType: "magazine",
    datasetTitle: "求是",
    pickerKind: "group-issue",
  });

  await renderReader({ publication: "qiushi", issueId: "2025-01", publicationTitle: "求是" });
  await act(async () =>
    webview().props.onMessage({
      nativeEvent: {
        data: JSON.stringify({ type: "ready", url: "https://reader.jojokanbao.cn/archive/qiushi/2025-01" }),
      },
    }),
  );
  await act(async () => {
    vi.advanceTimersByTime(650);
  });
  expect(mocks.state.rememberIssue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      publication: "qiushi",
      issueId: "2025-01",
      title: "求是",
      subtitle: "2025 年第 1 期",
    }),
  );
});

it("shows 原版 / 文本 header mode tabs when an issue provides both PDF and text articles, and switches into PeriodicalTextReaderView", async () => {
  mocks.state.textScale = 1;
  const manifest = {
    formatVersion: "jojo-item-manifest/1" as const,
    datasetId: "rmrb",
    itemId: "rmrb:1970-06-04",
    type: "newspaper" as const,
    title: "人民日报 1970-06-04",
    assets: [
      {
        id: "asset:pdf",
        type: "pdf" as const,
        role: "issue-pdf",
        mediaType: "application/pdf",
        object: "assets/newspaper.pdf.jox",
      },
    ],
    content: {
      pages: [{ number: 1, label: "第 1 版" }, { number: 2, label: "第 2 版" }],
      articles: [
        {
          id: "art-1",
          order: 1,
          page: 1,
          pageLabel: "第 1 版",
          title: "大破“企业定型论” 促进生产大发展",
          status: "available" as const,
          object: "articles/art-1.jox",
        },
        {
          id: "art-2",
          order: 2,
          page: 1,
          pageLabel: "第 1 版",
          title: "工业必须大力支援农业",
          authors: ["写作小组"],
          status: "available" as const,
          object: "articles/art-2.jox",
        },
      ],
    },
  };

  mocks.loadMobileArchivePdf.mockResolvedValueOnce({
    url: "https://blacknews.jojokanbao.cn/content/newspapers/rmrb/items/1970/06/1970-06-04/assets/newspaper.pdf.jox",
    objectKey: "content/newspapers/rmrb/items/1970/06/1970-06-04/assets/newspaper.pdf.jox",
    mode: "pdf",
    datasetTitle: "人民日报",
    manifest,
    manifestObject: "content/newspapers/rmrb/items/1970/06/1970-06-04/manifest.jox",
    modes: {
      pdf: true,
      text: true,
      ebook: false,
      availableModes: ["pdf", "text"],
      defaultMode: "pdf",
    },
  });

  mocks.loadMobileArchiveArticle.mockImplementation(async (_manifestObj: string, _m: unknown, articleId: string) => ({
    descriptor: manifest.content.articles.find((a) => a.id === articleId)!,
    fragment: {
      formatVersion: "jojo-fragment/1",
      datasetId: "rmrb",
      itemId: "rmrb:1970-06-04",
      fragmentId: articleId,
      type: "article",
      title: articleId === "art-2" ? "工业必须大力支援农业" : "大破“企业定型论” 促进生产大发展",
      body: { format: "html", value: `<p>${articleId} 正文内容段落。</p>` },
      annotations: [],
    },
    assetUrls: {},
  }));

  await renderReader({ publication: "rmrb", issueId: "19700604" });

  // Both 原版 and 文本 mode tabs render in the header, defaulting to 原版 (PDF).
  const pdfModeTab = view.root.findByProps({ accessibilityLabel: "原版" });
  const textModeTab = view.root.findByProps({ accessibilityLabel: "文本" });
  expect(pdfModeTab.props.accessibilityState.selected).toBe(true);
  expect(textModeTab.props.accessibilityState.selected).toBe(false);
  expect(pdfView().props.url).toContain("1970-06-04/assets/newspaper.pdf.jox");

  // Switch to 文本 mode.
  await act(async () => {
    textModeTab.props.onPress();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(view.root.findByProps({ accessibilityLabel: "文本" }).props.accessibilityState.selected).toBe(true);
  expect(view.root.findAllByProps({ testID: "jojo-pdf-view" })).toHaveLength(0);
  expect(view.root.findByProps({ testID: "periodical-text-reader" })).toBeTruthy();

  const textWebView = view.root.findByProps({ testID: "periodical-text-webview" });
  expect((textWebView.props.source as { html: string }).html).toContain("art-1 正文内容段落。");

  // Open 本期篇目 sheet and switch to second article.
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "本期篇目" }).props.onPress();
  });
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "工业必须大力支援农业" }).props.onPress();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });

  const updatedWebView = view.root.findByProps({ testID: "periodical-text-webview" });
  expect((updatedWebView.props.source as { html: string }).html).toContain("art-2 正文内容段落。");
  expect((updatedWebView.props.source as { html: string }).html).toContain("写作小组");

  // Open settings in text mode and verify font scale selector updates store.
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "设置" }).props.onPress();
  });
  await act(async () => {
    view.root.findByProps({ accessibilityLabel: "字号：舒适" }).props.onPress();
  });
  expect(mocks.state.setTextScale).toHaveBeenCalledWith(1.12);
});
