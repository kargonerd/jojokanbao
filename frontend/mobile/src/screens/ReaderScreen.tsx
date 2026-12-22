import Ionicons from "@expo/vector-icons/Ionicons";
import { createReadingAttempt } from "@jojo/analytics";
import {
  ARCHIVE_CDN_ORIGIN,
  ARCHIVE_EARLIEST_ISSUE_ID,
  ARCHIVE_WEB_ORIGIN,
  archiveWebIssueUrl,
  formatArchiveIssueLabel,
  formatArchiveMagazineSeq,
  getLatestRmrbAvailableDate,
  toSearchApiDate,
  withSearchLocation,
  type ArchivePdfSource,
  type JojoItemReadingMode,
} from "@jojo/content";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
   BackHandler,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutRectangle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import {
  JojoPdfView,
  exportArchivePdfToCacheAsync,
  type JojoPdfSearchResultEvent,
  type JojoPdfSelectionEvent,
  type JojoPdfViewHandle,
  type NativePdfOutlineNode,
} from "../../modules/jojo-pdf/src";
import { NewspaperDatePickerModal } from "../components/NewspaperDatePickerModal";
import { PeriodicalTextReaderView, type PeriodicalTextReaderHandle } from "../components/PeriodicalTextReaderView";
import { ReaderEnvironment } from "../components/ReaderEnvironment";
import { ReaderSelectionToolbar } from "../components/ReaderSelectionToolbar";
import { ReaderSlider } from "../components/ReaderSlider";
import { IS_EINK_RELEASE } from "../config/appVariant";
import {
  buildMobileNewspaperDateShortcuts,
  filterMobilePageOutline,
  isMobileAccessRestrictedError,
  isMobileNewspaperDateAvailable,
  loadMobileArchiveIssueOptions,
  loadMobileArchivePdf,
  resolveMobilePickerKind,
  resolveMobilePublicationTitle,
  stepAdjacentNewspaperIssue,
  validateMobileArchiveIssue,
  type MobileArchiveIssueOptions,
  type MobileArchivePdfResolution,
  type MobileOutlineItem,
} from "../lib/archivePdf";
import { impactHaptic, selectionHaptic } from "../lib/haptics";
import { PdfDownloadAssembler, parsePdfDownloadMessage, saveExportedPdfFile } from "../lib/pdfDownloadReceive";
import { parseArchiveReaderUrl, readerAppearanceScript, readerBootstrapScript } from "../lib/readerBridge";
import type { RootStackParamList } from "../navigation/types";
import { useReadingProgress } from "../reading/useReadingProgress";
import { useMobileStore } from "../store/mobileStore";
import { mobileTheme } from "../theme/tokens";

type ReaderScreenProps = NativeStackScreenProps<RootStackParamList, "Reader">;
type WebFallbackMessage =
  | { type: "page"; current: number; total: number; url?: string }
  | { type: "ready" | "url"; url?: string };

const configuredReaderOrigin = process.env.EXPO_PUBLIC_READER_BASE?.trim() || ARCHIVE_WEB_ORIGIN;
const DEFAULT_ZOOM = 1.75;
const DEFAULT_CLARITY = 2;
const RMRB_DEFAULT_CLARITY = 3;

function resolveInitialClarity(publication: string, savedClarity: 1 | 2 | 3 | null | undefined): 1 | 2 | 3 {
  if (savedClarity === 1 || savedClarity === 2 || savedClarity === 3) return savedClarity;
  return publication === "rmrb" ? RMRB_DEFAULT_CLARITY : DEFAULT_CLARITY;
}

const CLARITY_OPTIONS = [
  { value: 1, label: "标准" },
  { value: 2, label: "高清" },
  { value: 3, label: "超清" },
] as const;

const TEXT_SCALE_OPTIONS = [
  { value: 0.9, label: "紧凑" },
  { value: 1, label: "标准" },
  { value: 1.12, label: "舒适" },
] as const;

const READING_MODE_LABELS: Record<JojoItemReadingMode, string> = {
  pdf: "原版",
  text: "文本",
  ebook: "电子书",
};

function safeHost(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

function OutlineTreeRow({
  item,
  depth,
  defaultOpen,
  onSelect,
}: {
  item: MobileOutlineItem;
  depth: number;
  defaultOpen?: boolean;
  onSelect: (item: MobileOutlineItem) => void;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const hasChildren = item.items.length > 0;
  const isEdition = depth === 0;
  const theme = mobileTheme;

  return (
    <View>
      <View
        style={[
          styles.outlineRow,
          {
            paddingLeft: 10 + depth * 14,
            borderBottomColor: theme.rule,
            backgroundColor: isEdition ? "rgba(139,26,26,0.05)" : theme.paper,
          },
        ]}
      >
        {hasChildren ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${open ? "收起" : "展开"}${item.title}`}
            onPress={() => setOpen((prev) => !prev)}
            style={styles.outlineToggle}
          >
            <Text style={[styles.outlineToggleText, { color: theme.muted }]}>{open ? "▾" : "▸"}</Text>
          </Pressable>
        ) : (
          <View style={styles.outlineToggle} />
        )}
        {item.page > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.title}
            onPress={() => onSelect(item)}
            style={styles.outlineTitleBtn}
          >
            <Text
              style={[
                styles.outlineTitle,
                {
                  color: isEdition ? theme.red : theme.ink,
                  fontFamily: isEdition ? theme.serif : theme.sans,
                  fontWeight: isEdition ? "900" : "600",
                },
              ]}
            >
              {item.title}
            </Text>
          </Pressable>
        ) : (
          <View style={styles.outlineTitleBtn}>
            <Text
              style={[
                styles.outlineTitle,
                {
                  color: isEdition ? theme.red : theme.muted,
                  fontFamily: isEdition ? theme.serif : theme.sans,
                  fontWeight: isEdition ? "900" : "600",
                },
              ]}
            >
              {item.title}
            </Text>
          </View>
        )}
      </View>
      {hasChildren && open
        ? item.items.map((child, idx) => (
            <OutlineTreeRow
              key={`${depth + 1}-${idx}-${child.title}`}
              item={child}
              depth={depth + 1}
              onSelect={onSelect}
            />
          ))
        : null}
    </View>
  );
}

export function ReaderScreen({ route, navigation }: ReaderScreenProps) {
  const pdfRef = useRef<JojoPdfViewHandle>(null);
  const textReaderRef = useRef<PeriodicalTextReaderHandle>(null);
  const webViewRef = useRef<WebView>(null);
  const pdfDownloadAssembler = useRef(new PdfDownloadAssembler());
  const allowedHosts = useMemo(
    () => new Set([safeHost(configuredReaderOrigin), safeHost(ARCHIVE_CDN_ORIGIN)]),
    [],
  );

  const hapticsEnabled = useMobileStore((state) => state.hapticsEnabled);
  const textScale = useMobileStore((state) => state.textScale);
  const setTextScale = useMobileStore((state) => state.setTextScale);
  const savedPdfClarity = useMobileStore((state) => state.pdfClarity);
  const setSavedPdfClarity = useMobileStore((state) => state.setPdfClarity);
  const rememberIssue = useMobileStore((state) => state.rememberIssue);
  const readingProgress = useReadingProgress(rememberIssue);
  const theme = mobileTheme;

  const [publication, setPublication] = useState<string>(route.params.publication);
  const [issueId, setIssueId] = useState<string>(route.params.issueId);
  const [switchedManually, setSwitchedManually] = useState(false);

  const searchQuery = switchedManually ? "" : (route.params.searchQuery || "").trim().slice(0, 200);
  const searchQuote = switchedManually ? "" : (route.params.searchQuote || "").trim();
  const searchTitle = switchedManually
    ? undefined
    : route.params.searchTitle !== undefined
      ? route.params.searchTitle.trim()
      : searchQuery
        ? searchQuote
        : undefined;
  const searchText = searchTitle ?? searchQuote;
  const searchActive = Boolean(searchText);

  const issueEntryKey = `${publication}:${issueId}:${switchedManually ? "manual" : `${route.params.page ?? ""}|${searchText ?? ""}`}`;
  const initialPageSnapshotRef = useRef<{ key: string; page: number } | null>(null);
  if (initialPageSnapshotRef.current?.key !== issueEntryKey) {
    const routePage = !switchedManually && route.params.page && route.params.page >= 1
      ? Math.floor(route.params.page)
      : undefined;
    const savedPage = useMobileStore
      .getState()
      .recentIssues.find((item) => item.publication === publication && item.issueId === issueId)?.currentPage;
    initialPageSnapshotRef.current = {
      key: issueEntryKey,
      page: routePage ?? (savedPage && savedPage >= 1 ? savedPage : 1),
    };
  }
  const initialTargetPage = initialPageSnapshotRef.current.page;

  const [currentPage, setCurrentPage] = useState(initialTargetPage);
  const [totalPages, setTotalPages] = useState(0);
  const [showBackTop, setShowBackTop] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [clarity, setClarity] = useState<1 | 2 | 3>(() => resolveInitialClarity(route.params.publication, savedPdfClarity));

  useEffect(() => {
    setClarity(resolveInitialClarity(publication, savedPdfClarity));
  }, [publication, savedPdfClarity]);

  const [resolvedSource, setResolvedSource] = useState<MobileArchivePdfResolution | null>(null);
  const [sourceLoading, setSourceLoading] = useState(true);
  const [pdfReady, setPdfReady] = useState(false);
  const [webFallbackLoading, setWebFallbackLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const [issueOptions, setIssueOptions] = useState<MobileArchiveIssueOptions | null>(null);
  const [rawOutline, setRawOutline] = useState<NativePdfOutlineNode[]>([]);
  const [searchResult, setSearchResult] = useState<JojoPdfSearchResultEvent | null>(null);
  const [highlight, setHighlight] = useState<{ page: number; title: string; token: number } | null>(null);
  const highlightTokenRef = useRef(0);
  const [readerFrame, setReaderFrame] = useState<LayoutRectangle>({ x: 0, y: 0, width: 0, height: 0 });
  const [selection, setSelection] = useState<JojoPdfSelectionEvent | null>(null);
  const [readerNotice, setReaderNotice] = useState("");

  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [yearSheetOpen, setYearSheetOpen] = useState(false);
  const [seqSheetOpen, setSeqSheetOpen] = useState(false);
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [selectedGroupLabel, setSelectedGroupLabel] = useState("");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [textTocOpen, setTextTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preferredMode, setPreferredMode] = useState<JojoItemReadingMode | null>(route.params.mode ?? null);
  const [activeTextMeta, setActiveTextMeta] = useState<{
    id: string;
    title: string;
    pageLabel: string;
    index: number;
    total: number;
  } | null>(null);
  const [jumpInput, setJumpInput] = useState(String(initialTargetPage));
  const jumpInputFocusedRef = useRef(false);

  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);

  const pdfSource: ArchivePdfSource | null =
    resolvedSource && resolvedSource.mode !== "web" && resolvedSource.url
      ? { url: resolvedSource.url, objectKey: resolvedSource.objectKey }
      : null;

  const availableModes = useMemo<JojoItemReadingMode[]>(() => {
    if (resolvedSource?.modes?.availableModes?.length) {
      return resolvedSource.modes.availableModes;
    }
    if (resolvedSource?.mode === "text") return ["text"];
    if (pdfSource) return ["pdf"];
    return [];
  }, [pdfSource, resolvedSource]);

  const defaultMode: JojoItemReadingMode = useMemo(() => {
    if (resolvedSource?.modes?.defaultMode && availableModes.includes(resolvedSource.modes.defaultMode)) {
      return resolvedSource.modes.defaultMode;
    }
    return availableModes[0] ?? "pdf";
  }, [availableModes, resolvedSource?.modes?.defaultMode]);

  const activeMode: JojoItemReadingMode = useMemo(() => {
    if (preferredMode && availableModes.includes(preferredMode)) return preferredMode;
    return defaultMode;
  }, [availableModes, defaultMode, preferredMode]);

  const isWebFallback = resolvedSource?.mode === "web" || (activeMode === "ebook" && Boolean(resolvedSource));
  const isTextMode = !isWebFallback && activeMode === "text" && Boolean(resolvedSource?.manifest);
  const isPdfMode = !isWebFallback && !isTextMode;

  const publicationTitle = resolveMobilePublicationTitle(
    publication,
    publication === route.params.publication ? route.params.publicationTitle : undefined,
    resolvedSource?.datasetTitle ?? issueOptions?.datasetTitle,
  );
  const pickerKind = resolveMobilePickerKind(publication, issueOptions);
  const hasClarityControl = issueOptions?.resolutionControl ?? (publication === "rmrb");

  const issueGroups = issueOptions?.groups ?? [];
  const currentGroupItem = useMemo(
    () => issueGroups.flatMap((group) => group.items).find((item) => item.itemKey === issueId),
    [issueGroups, issueId],
  );
  const formattedIssueSubtitle = useMemo(
    () => formatArchiveIssueLabel(issueId, currentGroupItem ?? resolvedSource?.item),
    [currentGroupItem, issueId, resolvedSource?.item],
  );

  const readingAttempt = useRef({
    key: `${publication}:${issueId}`,
    attempt: createReadingAttempt("periodical", `${publication}:${issueId}`),
  });

  function attemptFor(pubName: string, id: string) {
    const key = `${pubName}:${id}`;
    if (readingAttempt.current.key !== key) {
      readingAttempt.current = { key, attempt: createReadingAttempt("periodical", key) };
    }
    return readingAttempt.current.attempt;
  }

  useEffect(() => () => pdfDownloadAssembler.current.dispose(), []);

  useEffect(() => {
    if (isWebFallback) {
      webViewRef.current?.injectJavaScript(readerAppearanceScript({ eInkRelease: IS_EINK_RELEASE, textScale }));
    }
  }, [isWebFallback, textScale]);

  // Sync if navigation pushes updated route params into the same mounted screen.
  useEffect(() => {
    setPublication(route.params.publication);
    setIssueId(route.params.issueId);
    if (route.params.mode) setPreferredMode(route.params.mode);
    setSwitchedManually(false);
  }, [
    route.params.publication,
    route.params.issueId,
    route.params.mode,
    route.params.articleId,
    route.params.page,
    route.params.searchQuery,
    route.params.searchTitle,
    route.params.searchQuote,
  ]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        navigation.goBack();
        return true;
      });
      return () => subscription.remove();
    }, [navigation]),
  );

  // Load publication calendar / magazine issue index.
  useEffect(() => {
    const controller = new AbortController();
    setIssueOptions(null);
    void loadMobileArchiveIssueOptions(publication, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setIssueOptions(loaded);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [publication]);

  const routeError = useMemo(
    () => validateMobileArchiveIssue(publication, issueId, issueOptions),
    [issueId, issueOptions, publication],
  );

  // Resolve Jox PDF asset URL (or text/ebook Web fallback) from Delivery manifest.
  useEffect(() => {
    setResolvedSource(null);
    setPdfReady(false);
    setWebFallbackLoading(true);
    setTotalPages(0);
    setRawOutline([]);
    setSearchResult(null);
    setHighlight(null);
    setSelection(null);
    setActiveTextMeta(null);
    setTextTocOpen(false);
    setReaderNotice("");
    setZoom(1);
    setShowBackTop(false);
    setCurrentPage(initialTargetPage);
    setJumpInput(String(initialTargetPage));

    if (routeError) {
      setSourceLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setSourceLoading(true);
    setError(null);
    attemptFor(publication, issueId);

    void loadMobileArchivePdf(publication, issueId, controller.signal)
      .then((source) => {
        if (controller.signal.aborted) return;
        setResolvedSource(source);
        setSourceLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        setSourceLoading(false);
        attemptFor(publication, issueId).failed();
      });

    return () => controller.abort();
  }, [issueId, publication, retryToken, routeError]);

  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => setHighlight(null), 10_000);
    return () => clearTimeout(timer);
  }, [highlight]);

  useEffect(() => {
    if (!readerNotice) return;
    const timer = setTimeout(() => setReaderNotice(""), 2_200);
    return () => clearTimeout(timer);
  }, [readerNotice]);

  const outlineItems = useMemo(
    () => filterMobilePageOutline(publication, issueId, rawOutline),
    [issueId, publication, rawOutline],
  );

  const shareWebUrl = useMemo(() => {
    const base = archiveWebIssueUrl(
      publication,
      issueId,
      isPdfMode && pdfSource ? currentPage : undefined,
      configuredReaderOrigin,
    );
    if (isTextMode || activeMode === "ebook") {
      try {
        const parsed = new URL(base);
        if (activeMode !== defaultMode) parsed.searchParams.set("mode", activeMode);
        if (isTextMode && activeTextMeta?.id) parsed.searchParams.set("article", activeTextMeta.id);
        return parsed.toString();
      } catch {
        return base;
      }
    }
    if (!searchActive) return base;
    return withSearchLocation(base, {
      query: searchQuery,
      title: route.params.searchTitle,
      quote: route.params.searchQuote,
      page: route.params.page,
    });
  }, [
    activeMode,
    activeTextMeta?.id,
    currentPage,
    defaultMode,
    isPdfMode,
    isTextMode,
    issueId,
    pdfSource,
    publication,
    route.params.page,
    route.params.searchQuote,
    route.params.searchTitle,
    searchActive,
    searchQuery,
  ]);

  const activeCalendar = useMemo(
    () => (isTextMode
      ? (issueOptions?.textCalendar ?? issueOptions?.pdfCalendar ?? null)
      : (issueOptions?.pdfCalendar ?? issueOptions?.textCalendar ?? null)),
    [isTextMode, issueOptions?.pdfCalendar, issueOptions?.textCalendar],
  );

  const newspaperShortcuts = useMemo(
    () => (pickerKind === "date"
      ? buildMobileNewspaperDateShortcuts(publication, activeCalendar)
      : []),
    [activeCalendar, pickerKind, publication],
  );

  function switchReadingMode(nextMode: JojoItemReadingMode) {
    if (nextMode === activeMode) return;
    void selectionHaptic(hapticsEnabled);
    setSelection(null);
    void pdfRef.current?.clearSelection();
    textReaderRef.current?.clearSelection();
    setOutlineOpen(false);
    setTextTocOpen(false);
    setSettingsOpen(false);
    setPreferredMode(nextMode);
  }

  function switchIssue(nextIssueId: string) {
    if (!nextIssueId || nextIssueId === issueId) return;
    void selectionHaptic(hapticsEnabled);
    setDatePickerOpen(false);
    setYearSheetOpen(false);
    setSeqSheetOpen(false);
    setGroupSheetOpen(false);
    setOutlineOpen(false);
    setTextTocOpen(false);
    setSettingsOpen(false);
    setSwitchedManually(true);
    setIssueId(nextIssueId);
  }

  function handleStepDay(delta: -1 | 1) {
    const next = stepAdjacentNewspaperIssue(publication, issueId, delta, activeCalendar);
    if (!next) {
      Alert.alert("已到边界", delta < 0 ? "没有更早的可用期刊。" : "已是最新可用期刊。");
      return;
    }
    switchIssue(next);
  }

  function handlePageReport(page: number, numPages: number, backTop: boolean) {
    const safePage = Math.max(1, Math.trunc(page));
    setCurrentPage(safePage);
    if (!jumpInputFocusedRef.current) {
      setJumpInput(String(safePage));
    }
    setShowBackTop(backTop);
    if (numPages > 0) {
      setTotalPages(numPages);
      setPdfReady(true);
      attemptFor(publication, issueId).loaded();
      readingProgress.schedule({
        publication,
        issueId,
        title: publicationTitle,
        subtitle: formattedIssueSubtitle,
        currentPage: safePage,
        totalPages: numPages,
      });
    }
  }

  function handleWebFallbackMessage(event: WebViewMessageEvent) {
    try {
      const pdfMessage = parsePdfDownloadMessage(event.nativeEvent.data);
      if (pdfMessage) {
        pdfDownloadAssembler.current.handle(pdfMessage);
        return;
      }
      const message = JSON.parse(event.nativeEvent.data) as WebFallbackMessage;
      const parsed = message.url ? parseArchiveReaderUrl(message.url) : null;
      const activePub = parsed?.publication ?? publication;
      const activeIssue = parsed?.issueId ?? issueId;
      const activeTitle = resolveMobilePublicationTitle(
        activePub,
        activePub === route.params.publication ? route.params.publicationTitle : undefined,
        activePub === publication ? (resolvedSource?.datasetTitle ?? issueOptions?.datasetTitle) : undefined,
      );
      if (parsed && (parsed.publication !== publication || parsed.issueId !== issueId)) {
        setSwitchedManually(true);
        setPublication(parsed.publication);
        setIssueId(parsed.issueId);
      }
      if (message.type === "ready") {
        setWebFallbackLoading(false);
        attemptFor(activePub, activeIssue).loaded();
        if (activeIssue) {
          readingProgress.schedule({
            publication: activePub,
            issueId: activeIssue,
            title: activeTitle,
            subtitle: formatArchiveIssueLabel(activeIssue),
            currentPage: 1,
            totalPages: 0,
          });
        }
      } else if (message.type === "page") {
        setWebFallbackLoading(false);
        const current = Math.max(1, message.current);
        setCurrentPage(current);
        if (message.total > 0) {
          setTotalPages(message.total);
          attemptFor(activePub, activeIssue).loaded();
          readingProgress.schedule({
            publication: activePub,
            issueId: activeIssue,
            title: activeTitle,
            subtitle: formatArchiveIssueLabel(activeIssue),
            currentPage: current,
            totalPages: message.total,
          });
        }
      }
    } catch {
      // Ignore third-party WebView scripts.
    }
  }

  function handleOutlineSelect(item: MobileOutlineItem) {
    if (item.page < 1) return;
    void selectionHaptic(hapticsEnabled);
    setOutlineOpen(false);
    highlightTokenRef.current += 1;
    setHighlight({
      page: item.page,
      title: item.title,
      token: highlightTokenRef.current,
    });
    handlePageReport(item.page, totalPages, item.page > 1);
    void pdfRef.current?.goToPage(item.page, 0);
  }

  function handleJumpSubmit() {
    const target = Number.parseInt(jumpInput, 10);
    if (!Number.isFinite(target) || target < 1 || (totalPages > 0 && target > totalPages)) return;
    void selectionHaptic(hapticsEnabled);
    setSettingsOpen(false);
    handlePageReport(target, totalPages, target > 1);
    void pdfRef.current?.goToPage(target, 0);
  }

  function handleToggleZoom() {
    void selectionHaptic(hapticsEnabled);
    const nextZoom = zoom > 1.05 ? 1 : DEFAULT_ZOOM;
    setZoom(nextZoom);
    void pdfRef.current?.setZoom(nextZoom);
  }

  async function handleDownloadPdf() {
    if (!pdfSource?.url || downloading) return;
    void impactHaptic(hapticsEnabled);
    setDownloading(true);
    setDownloadProgress(0);
    const filename = `${publication}-${issueId}.pdf`;
    try {
      const exported = await exportArchivePdfToCacheAsync({
        url: pdfSource.url,
        joxObjectKey: pdfSource.objectKey,
        filename,
        onProgress: (loaded, total) => {
          setDownloadProgress(Math.min(100, Math.round((loaded / total) * 100)));
        },
      });
      await saveExportedPdfFile(exported.uri, filename);
    } catch (downloadErr) {
      const message = downloadErr instanceof Error ? downloadErr.message : String(downloadErr);
      Alert.alert("保存 PDF 失败", message);
    } finally {
      setDownloading(false);
      setDownloadProgress(null);
    }
  }

  async function shareIssue() {
    void impactHaptic(hapticsEnabled);
    await Share.share({
      title: `${publicationTitle} · ${formattedIssueSubtitle}`,
      message: `${publicationTitle} · ${formattedIssueSubtitle}\n${shareWebUrl}`,
      url: shareWebUrl,
    });
  }

  const handleTextArticleChanged = useCallback((info: {
    article: { id: string; title: string; page?: number };
    index: number;
    total: number;
    pageLabel: string;
  }) => {
    setActiveTextMeta({
      id: info.article.id,
      title: info.article.title,
      pageLabel: info.pageLabel,
      index: info.index,
      total: info.total,
    });
    attemptFor(publication, issueId).loaded();
    const totalIssuePages = resolvedSource?.manifest?.content?.pages?.length ?? 0;
    const reportedPage = Math.max(1, info.article.page ?? (info.index + 1));
    readingProgress.schedule({
      publication,
      issueId,
      title: publicationTitle,
      subtitle: formattedIssueSubtitle,
      currentPage: reportedPage,
      totalPages: totalIssuePages,
    });
  }, [formattedIssueSubtitle, issueId, publication, publicationTitle, readingProgress, resolvedSource?.manifest?.content?.pages?.length]);

  function clearActiveSelection() {
    setSelection(null);
    void pdfRef.current?.clearSelection();
    textReaderRef.current?.clearSelection();
  }

  function handleCopySelection() {
    if (!selection?.text) return;
    void selectionHaptic(hapticsEnabled);
    void Clipboard.setStringAsync(selection.text);
    clearActiveSelection();
    setReaderNotice("已复制选中文字");
  }

  function handleReportSelection() {
    if (!selection?.text) return;
    void selectionHaptic(hapticsEnabled);
    const quote = selection.text;
    const page = selection.page;
    const section = isTextMode && activeTextMeta
      ? `${activeTextMeta.pageLabel ? `${activeTextMeta.pageLabel} · ` : ""}${activeTextMeta.title}`
      : `第 ${page} 页`;
    clearActiveSelection();
    navigation.navigate("Feedback", {
      screen: "报刊阅读",
      correction: {
        quote,
        contentType: "periodical",
        contentId: `${publication}:${issueId}`,
        contentTitle: `${publicationTitle} · ${formattedIssueSubtitle}`,
        section,
      },
    });
  }

  const magazineYear = issueId.slice(0, 4);
  const magazineSeq = Number(issueId.slice(4, 6)) || 1;
  const magazineSeqList = issueOptions?.yearSeqMap[magazineYear] ?? [];
  const activeGroupLabel = issueGroups.some((group) => group.groupLabel === selectedGroupLabel)
    ? selectedGroupLabel
    : (currentGroupItem?.groupLabel ?? issueGroups[0]?.groupLabel ?? "");
  const activeGroupItems = issueGroups.find((group) => group.groupLabel === activeGroupLabel)?.items ?? [];
  const groupButtonLabel = currentGroupItem
    ? (issueGroups.length > 1 && currentGroupItem.groupLabel && currentGroupItem.issueLabel
        ? `${currentGroupItem.groupLabel} · ${currentGroupItem.issueLabel}`
        : (currentGroupItem.issueLabel || formattedIssueSubtitle))
    : formattedIssueSubtitle;

  const restricted = isMobileAccessRestrictedError(error);
  const showLoadingOverlay =
    !routeError
    && !error
    && (sourceLoading || (isPdfMode && Boolean(pdfSource) && !pdfReady) || (isWebFallback && webFallbackLoading));
  const minCalendarDateStr = (activeCalendar?.startDate ?? issueOptions?.pdfCalendar?.startDate ?? issueOptions?.textCalendar?.startDate)?.replaceAll("-", "")
    || (publication === "rmrb" ? ARCHIVE_EARLIEST_ISSUE_ID : undefined);
  const maxCalendarDateStr = (activeCalendar?.endDate ?? issueOptions?.pdfCalendar?.endDate ?? issueOptions?.textCalendar?.endDate)?.replaceAll("-", "")
    || (publication === "rmrb" ? getLatestRmrbAvailableDate() : undefined);

  const headerSubtitleMeta = isTextMode && activeTextMeta
    ? `${formattedIssueSubtitle} · 第 ${activeTextMeta.index + 1}/${activeTextMeta.total} 篇`
    : `${formattedIssueSubtitle}${isPdfMode && totalPages ? ` · ${currentPage}/${totalPages}` : ""}`;

  return (
    <SafeAreaView edges={["top", "bottom"]} style={[styles.safe, { backgroundColor: theme.paper }]}>
      <ReaderEnvironment />
      <View style={[styles.header, { borderBottomColor: theme.rule, backgroundColor: theme.paper }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={10}
          onPress={() => navigation.goBack()}
          style={styles.iconButton}
        >
          <Ionicons name="chevron-back" size={24} color={theme.ink} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={[styles.headerTitle, { color: theme.ink, fontFamily: theme.serif }]} numberOfLines={1}>
            {publicationTitle}
          </Text>
          <Text style={[styles.headerMeta, { color: theme.muted, fontFamily: theme.sans }]} numberOfLines={1}>
            {headerSubtitleMeta}
          </Text>
        </View>
        {availableModes.length > 1 ? (
          <View style={styles.modeTabs} accessibilityLabel="阅读模式">
            {availableModes.map((mode, index) => {
              const active = activeMode === mode;
              return (
                <Fragment key={mode}>
                  {index > 0 ? <View style={[styles.modeDivider, { backgroundColor: theme.rule }]} /> : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={READING_MODE_LABELS[mode]}
                    accessibilityState={{ selected: active }}
                    hitSlop={6}
                    onPress={() => switchReadingMode(mode)}
                    style={[
                      styles.modeTabButton,
                      { borderBottomColor: active ? theme.red : "transparent" },
                    ]}
                  >
                    <Text
                      style={[
                        styles.modeTabText,
                        {
                          color: active ? theme.red : theme.muted,
                          fontFamily: theme.serif,
                          fontWeight: active ? "900" : "700",
                        },
                      ]}
                    >
                      {READING_MODE_LABELS[mode]}
                    </Text>
                  </Pressable>
                </Fragment>
              );
            })}
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="分享本期"
          hitSlop={8}
          onPress={() => void shareIssue()}
          style={styles.iconButton}
        >
          <Ionicons name="share-outline" size={21} color={theme.ink} />
        </Pressable>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="在浏览器中打开"
          hitSlop={8}
          onPress={() => void Linking.openURL(shareWebUrl)}
          style={styles.iconButton}
        >
          <Ionicons name="open-outline" size={20} color={theme.ink} />
        </Pressable>
      </View>

      {/* Native Periodical Controls Toolbar (hidden when embedded WebView handles its own toolbar) */}
      {!isWebFallback ? (
        <View style={[styles.toolbar, { borderBottomColor: theme.rule, backgroundColor: theme.paper }]}>
          {pickerKind === "group-issue" ? (
            <View style={styles.issuePickers}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`选择期次：${groupButtonLabel}`}
                onPress={() => {
                  setSelectedGroupLabel(currentGroupItem?.groupLabel ?? issueGroups[0]?.groupLabel ?? "");
                  setGroupSheetOpen(true);
                }}
                style={[styles.pickerButton, { borderColor: theme.rule, backgroundColor: theme.paperSoft }]}
              >
                <Text style={[styles.pickerButtonText, { color: theme.ink, fontFamily: theme.sans }]} numberOfLines={1}>
                  {groupButtonLabel}
                </Text>
                <Ionicons name="chevron-down" size={12} color={theme.muted} />
              </Pressable>
            </View>
          ) : pickerKind === "year-seq" ? (
            <View style={styles.issuePickers}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`选择年份：${magazineYear}年`}
                onPress={() => setYearSheetOpen(true)}
                style={[styles.pickerButton, { borderColor: theme.rule, backgroundColor: theme.paperSoft }]}
              >
                <Text style={[styles.pickerButtonText, { color: theme.ink, fontFamily: theme.sans }]}>
                  {magazineYear}年
                </Text>
                <Ionicons name="chevron-down" size={12} color={theme.muted} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`选择期数：${formatArchiveMagazineSeq(magazineSeq)}`}
                onPress={() => setSeqSheetOpen(true)}
                style={[styles.pickerButton, { borderColor: theme.rule, backgroundColor: theme.paperSoft }]}
              >
                <Text style={[styles.pickerButtonText, { color: theme.ink, fontFamily: theme.sans }]}>
                  {formatArchiveMagazineSeq(magazineSeq)}
                </Text>
                <Ionicons name="chevron-down" size={12} color={theme.muted} />
              </Pressable>
            </View>
          ) : (
            <View style={styles.issuePickers}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="前一期"
                hitSlop={6}
                onPress={() => handleStepDay(-1)}
                style={[styles.stepButton, { borderColor: theme.eInk ? theme.rule : "transparent" }]}
              >
                <Ionicons name="chevron-back" size={16} color={theme.ink} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`选择日期：${toSearchApiDate(issueId)}`}
                onPress={() => setDatePickerOpen((prev) => !prev)}
                style={[styles.pickerButton, { borderColor: theme.rule, backgroundColor: theme.paperSoft }]}
              >
                <Text style={[styles.pickerButtonText, { color: theme.ink, fontFamily: theme.sans }]}>
                  {toSearchApiDate(issueId)}
                </Text>
                <Ionicons name="calendar-outline" size={13} color={theme.red} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="后一期"
                hitSlop={6}
                onPress={() => handleStepDay(1)}
                style={[styles.stepButton, { borderColor: theme.eInk ? theme.rule : "transparent" }]}
              >
                <Ionicons name="chevron-forward" size={16} color={theme.ink} />
              </Pressable>
            </View>
          )}

          <View style={styles.toolbarActions}>
            {isTextMode ? (
              <>
                {(resolvedSource?.manifest?.content?.articles?.length ?? 0) > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="本期篇目"
                    hitSlop={4}
                    onPress={() => setTextTocOpen((prev) => !prev)}
                    style={[
                      styles.toolChip,
                      {
                        borderColor: textTocOpen ? theme.red : (theme.eInk ? theme.rule : "transparent"),
                        backgroundColor: textTocOpen ? theme.red : "transparent",
                      },
                    ]}
                  >
                    <Ionicons name="list-outline" size={17} color={textTocOpen ? theme.inverse : theme.ink} />
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="设置"
                  hitSlop={4}
                  onPress={() => setSettingsOpen(true)}
                  style={[
                    styles.toolChip,
                    {
                      borderColor: settingsOpen ? theme.red : (theme.eInk ? theme.rule : "transparent"),
                      backgroundColor: settingsOpen ? theme.red : "transparent",
                    },
                  ]}
                >
                  <Ionicons name="settings-outline" size={16} color={settingsOpen ? theme.inverse : theme.ink} />
                </Pressable>
              </>
            ) : isPdfMode && pdfSource ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={zoom > 1.05 ? "还原页面缩放" : "开启页面放大"}
                  hitSlop={4}
                  onPress={handleToggleZoom}
                  style={[
                    styles.toolChip,
                    {
                      borderColor: zoom > 1.05 ? theme.red : (theme.eInk ? theme.rule : "transparent"),
                      backgroundColor: zoom > 1.05 ? theme.red : "transparent",
                    },
                  ]}
                >
                  <Ionicons name="search-outline" size={16} color={zoom > 1.05 ? theme.inverse : theme.ink} />
                </Pressable>

                {outlineItems.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="目录"
                    hitSlop={4}
                    onPress={() => setOutlineOpen(true)}
                    style={[
                      styles.toolChip,
                      {
                        borderColor: outlineOpen ? theme.red : (theme.eInk ? theme.rule : "transparent"),
                        backgroundColor: outlineOpen ? theme.red : "transparent",
                      },
                    ]}
                  >
                    <Ionicons name="list-outline" size={17} color={outlineOpen ? theme.inverse : theme.ink} />
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    downloading
                      ? downloadProgress !== null
                        ? `下载中 ${downloadProgress}%`
                        : "下载中"
                      : "下载 PDF"
                  }
                  disabled={downloading}
                  hitSlop={4}
                  onPress={() => void handleDownloadPdf()}
                  style={[
                    styles.toolChip,
                    {
                      borderColor: theme.eInk ? theme.rule : "transparent",
                      opacity: downloading ? 0.65 : 1,
                    },
                  ]}
                >
                  {downloading && downloadProgress !== null ? (
                    <Text style={[styles.progressLabel, { color: theme.red, fontFamily: theme.sans }]}>
                      {downloadProgress}%
                    </Text>
                  ) : (
                    <Ionicons name="download-outline" size={17} color={theme.red} />
                  )}
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="设置"
                  hitSlop={4}
                  onPress={() => {
                    jumpInputFocusedRef.current = false;
                    setJumpInput(String(currentPage));
                    setSettingsOpen(true);
                  }}
                  style={[
                    styles.toolChip,
                    {
                      borderColor: settingsOpen ? theme.red : (theme.eInk ? theme.rule : "transparent"),
                      backgroundColor: settingsOpen ? theme.red : "transparent",
                    },
                  ]}
                >
                  <Ionicons name="settings-outline" size={16} color={settingsOpen ? theme.inverse : theme.ink} />
                </Pressable>
              </>
            ) : null}
          </View>
        </View>
      ) : null}

      <NewspaperDatePickerModal
        visible={datePickerOpen && pickerKind === "date" && !isWebFallback}
        title={`${publicationTitle} · 选择日期`}
        value={issueId}
        onSelectDate={(picked) => switchIssue(picked)}
        onClose={() => setDatePickerOpen(false)}
        disabledDate={(dateStr) => !isMobileNewspaperDateAvailable(
          publication,
          dateStr,
          activeCalendar,
        )}
        minDate={minCalendarDateStr}
        maxDate={maxCalendarDateStr}
        shortcuts={newspaperShortcuts}
        unavailableLabel="暂无该期"
        hapticsEnabled={hapticsEnabled}
        theme={theme}
      />

      <View
        style={styles.viewerShell}
        onLayout={(event) => setReaderFrame(event.nativeEvent.layout)}
      >
        {routeError ? (
          <View style={[styles.error, { backgroundColor: theme.paper }]}>
            <Ionicons name="alert-circle-outline" size={34} color={theme.red} />
            <Text style={[styles.errorTitle, { color: theme.ink, fontFamily: theme.serif }]}>阅读链接无效</Text>
            <Text style={[styles.errorBody, { color: theme.muted, fontFamily: theme.sans }]}>{routeError}</Text>
          </View>
        ) : error ? (
          <View style={[styles.error, { backgroundColor: theme.paper }]}>
            <Ionicons name={restricted ? "cloud-offline-outline" : "document-text-outline"} size={34} color={theme.red} />
            <Text style={[styles.errorTitle, { color: theme.ink, fontFamily: theme.serif }]}>
              {restricted ? "访问已被限制" : "没有当天文档或数据缺失"}
            </Text>
            <Text style={[styles.errorBody, { color: theme.muted, fontFamily: theme.sans }]}>
              {restricted ? "检测到当前网络存在异常访问行为，已限制访问" : error}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新加载"
              onPress={() => setRetryToken((prev) => prev + 1)}
              style={[styles.retry, { borderColor: theme.red }]}
            >
              <Text style={[styles.retryText, { color: theme.red, fontFamily: theme.sans }]}>重新加载</Text>
            </Pressable>
          </View>
        ) : isWebFallback ? (
          <WebView
            ref={webViewRef}
            testID="pdf-webview"
            source={{ uri: shareWebUrl }}
            originWhitelist={["https://*", "http://*"]}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled={false}
            setSupportMultipleWindows={false}
            overScrollMode={IS_EINK_RELEASE ? "never" : "always"}
            contentInsetAdjustmentBehavior="never"
            applicationNameForUserAgent="JOJOKanbaoMobile/1.0"
            injectedJavaScriptBeforeContentLoaded={readerBootstrapScript({
              eInkRelease: IS_EINK_RELEASE,
              textScale,
            })}
            onShouldStartLoadWithRequest={(request) => {
              if (request.url === "about:blank") return true;
              if (allowedHosts.has(safeHost(request.url))) return true;
              void Linking.openURL(request.url);
              return false;
            }}
            onLoadStart={() => setWebFallbackLoading(true)}
            onLoadEnd={() => {
              setWebFallbackLoading(false);
              webViewRef.current?.injectJavaScript(readerAppearanceScript({ eInkRelease: IS_EINK_RELEASE, textScale }));
            }}
            onMessage={handleWebFallbackMessage}
            onError={() => {
              setWebFallbackLoading(false);
              setError("无法加载报刊内容");
              attemptFor(publication, issueId).failed();
            }}
            onHttpError={() => {
              setWebFallbackLoading(false);
              setError("无法加载报刊内容");
              attemptFor(publication, issueId).failed();
            }}
            style={[styles.pdfView, { backgroundColor: theme.paper }]}
          />
        ) : isTextMode ? (
          <PeriodicalTextReaderView
            ref={textReaderRef}
            publicationLabel={publicationTitle}
            issueLabel={formattedIssueSubtitle}
            manifest={resolvedSource?.manifest ?? null}
            manifestObject={resolvedSource?.manifestObject ?? ""}
            textScale={textScale}
            eInk={IS_EINK_RELEASE}
            hapticsEnabled={hapticsEnabled}
            theme={theme}
            tocOpen={textTocOpen}
            onTocOpenChange={setTextTocOpen}
            selectedArticleId={route.params.articleId}
            onArticleChanged={handleTextArticleChanged}
            onSelectionChanged={(payload) => {
              if (payload.text?.trim()) {
                setSelection(payload);
              } else {
                setSelection(null);
              }
            }}
            onSelectionDismissed={() => setSelection(null)}
          />
        ) : isPdfMode && pdfSource ? (
          <JojoPdfView
            ref={pdfRef}
            testID="jojo-pdf-view"
            url={pdfSource.url}
            joxObjectKey={pdfSource.objectKey}
            initialPage={initialTargetPage}
            quality={hasClarityControl ? clarity : DEFAULT_CLARITY}
            zoom={zoom}
            eInkMode={IS_EINK_RELEASE}
            searchQuery={searchActive ? searchQuery : ""}
            searchQuote={searchActive ? searchText : undefined}
            searchPage={searchActive ? initialTargetPage : 0}
            highlightTitle={!searchActive ? highlight?.title : undefined}
            highlightPage={!searchActive ? (highlight?.page ?? 0) : 0}
            highlightToken={!searchActive ? (highlight?.token ?? 0) : 0}
            onDocumentLoaded={(event) => {
              const { numPages, outline } = event.nativeEvent;
              setRawOutline(outline ?? []);
              if (numPages > 0) {
                const clamped = Math.min(Math.max(1, initialTargetPage), numPages);
                handlePageReport(clamped, numPages, clamped > 1);
              }
            }}
            onDocumentError={(event) => {
              const msg = event.nativeEvent.message || "PDF 加载失败";
              setError(msg);
              attemptFor(publication, issueId).failed();
            }}
            onPageChanged={(event) => {
              const { page, numPages, showBackTop: backTop } = event.nativeEvent;
              handlePageReport(page, numPages, backTop);
            }}
            onZoomChanged={(event) => {
              const nextZoom = event.nativeEvent.zoom;
              if (Number.isFinite(nextZoom) && nextZoom >= 1) {
                setZoom(nextZoom);
              }
            }}
            onSearchResult={(event) => {
              setSearchResult(event.nativeEvent);
            }}
            onSelectionChanged={(event) => {
              const payload = event.nativeEvent;
              if (payload.text?.trim()) {
                setSelection(payload);
              } else {
                setSelection(null);
              }
            }}
            onSelectionDismissed={() => {
              setSelection(null);
            }}
            style={styles.pdfView}
          />
        ) : null}

        {isPdfMode && pdfSource && searchActive && !searchResult && !routeError && !error ? (
          <View
            pointerEvents="none"
            accessibilityRole="text"
            accessibilityLabel="正在定位"
            style={[styles.locatingBadge, { borderColor: theme.rule, backgroundColor: theme.paper }]}
          >
            <View style={[styles.locatingDot, { backgroundColor: theme.red }]} />
            <Text style={[styles.locatingText, { color: theme.muted, fontFamily: theme.sans }]}>正在定位…</Text>
          </View>
        ) : null}

        {isPdfMode && pdfSource && showBackTop && !showLoadingOverlay ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="回到顶部"
            onPress={() => {
              void selectionHaptic(hapticsEnabled);
              void pdfRef.current?.scrollToTop();
            }}
            style={[
              styles.backTopButton,
              { borderColor: theme.rule, backgroundColor: theme.paper },
              !theme.eInk && styles.floatingShadow,
            ]}
          >
            <Ionicons name="arrow-up" size={18} color={theme.red} />
          </Pressable>
        ) : null}

        {showLoadingOverlay ? (
          <View pointerEvents="none" style={[styles.loading, { backgroundColor: theme.paper }]}>
            {IS_EINK_RELEASE ? null : <ActivityIndicator color={theme.red} />}
            <Text style={[styles.loadingText, { color: theme.muted, fontFamily: theme.sans }]}>
              {sourceLoading
                ? "正在加载报刊内容"
                : isWebFallback
                  ? "正在加载报刊内容"
                  : `正在加载第 ${initialTargetPage} 页`}
            </Text>
          </View>
        ) : null}
      </View>

      {selection && !datePickerOpen && !outlineOpen && !textTocOpen && !settingsOpen && !yearSheetOpen && !seqSheetOpen && !groupSheetOpen ? (
        <ReaderSelectionToolbar
          selection={selection}
          frame={readerFrame}
          theme={theme}
          eInk={IS_EINK_RELEASE}
          onCopy={handleCopySelection}
          onReport={handleReportSelection}
        />
      ) : null}

      {readerNotice ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setReaderNotice("")}
          style={[styles.readerNotice, { borderColor: theme.red, backgroundColor: theme.paper }]}
        >
          <Text style={[styles.readerNoticeText, { color: theme.red, fontFamily: theme.sans }]}>
            {readerNotice}
          </Text>
        </Pressable>
      ) : null}

      {/* Outline Drawer */}
      <Modal
        visible={outlineOpen}
        transparent
        animationType={IS_EINK_RELEASE ? "none" : "fade"}
        onRequestClose={() => setOutlineOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭目录"
            onPress={() => setOutlineOpen(false)}
            style={styles.modalBackdrop}
          />
          <SafeAreaView edges={["bottom"]} style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.rule }]}>
            <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
              <Text style={[styles.sheetTitle, { color: theme.red, fontFamily: theme.serif }]}>PDF 目录</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={() => setOutlineOpen(false)}>
                <Ionicons name="close" size={22} color={theme.ink} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetScroll}>
              {outlineItems.map((item, index) => (
                <OutlineTreeRow
                  key={`${index}-${item.title}`}
                  item={item}
                  depth={0}
                  defaultOpen={index === 0}
                  onSelect={handleOutlineSelect}
                />
              ))}
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>

      {/* Settings Drawer */}
      <Modal
        visible={settingsOpen}
        transparent
        animationType={IS_EINK_RELEASE ? "none" : "fade"}
        onRequestClose={() => setSettingsOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭设置"
            onPress={() => setSettingsOpen(false)}
            style={styles.modalBackdrop}
          />
          <SafeAreaView edges={["bottom"]} style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.rule }]}>
            <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
              <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>阅读设置</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={() => setSettingsOpen(false)}>
                <Ionicons name="close" size={22} color={theme.ink} />
              </Pressable>
            </View>
            <View style={styles.settingsBody}>
              {isTextMode ? (
                <View>
                  <Text style={[styles.settingLabel, { color: theme.muted, fontFamily: theme.sans }]}>
                    正文字号
                  </Text>
                  <View style={styles.segmentedRow}>
                    {TEXT_SCALE_OPTIONS.map((opt) => {
                      const active = textScale === opt.value;
                      return (
                        <Pressable
                          key={opt.value}
                          accessibilityRole="button"
                          accessibilityLabel={`字号：${opt.label}`}
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            void selectionHaptic(hapticsEnabled);
                            setTextScale?.(opt.value);
                          }}
                          style={[
                            styles.segmentButton,
                            {
                              borderColor: active ? theme.red : theme.rule,
                              backgroundColor: active ? theme.red : theme.paperSoft,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.segmentText,
                              { color: active ? theme.inverse : theme.ink, fontFamily: theme.sans },
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : (
                <>
                  <Text style={[styles.settingLabel, { color: theme.muted, fontFamily: theme.sans }]}>
                    页面跳转{totalPages > 0 ? `（${currentPage} / ${totalPages}）` : ""}
                  </Text>
              <View style={styles.jumpRow}>
                <TextInput
                  value={jumpInput}
                  onChangeText={setJumpInput}
                  onFocus={() => {
                    jumpInputFocusedRef.current = true;
                  }}
                  onBlur={() => {
                    jumpInputFocusedRef.current = false;
                  }}
                  keyboardType="number-pad"
                  returnKeyType="go"
                  selectTextOnFocus
                  onSubmitEditing={handleJumpSubmit}
                  accessibilityLabel="页码输入"
                  style={[styles.jumpInput, { borderColor: theme.rule, color: theme.ink, backgroundColor: theme.paperSoft, fontFamily: theme.sans }]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="跳转"
                  onPress={handleJumpSubmit}
                  style={[styles.jumpButton, { backgroundColor: theme.red, borderColor: theme.red }]}
                >
                  <Text style={[styles.jumpButtonText, { color: theme.inverse, fontFamily: theme.sans }]}>跳转</Text>
                </Pressable>
              </View>
              {totalPages > 1 ? (
                <ReaderSlider
                  label="滑动跳转页码"
                  value={currentPage}
                  minimumValue={1}
                  maximumValue={totalPages}
                  color={theme.red}
                  trackColor={theme.rule}
                  onSlidingComplete={(next) => {
                    const target = Math.round(next);
                    handlePageReport(target, totalPages, target > 1);
                    void pdfRef.current?.goToPage(target, 0);
                  }}
                />
              ) : null}

              {hasClarityControl ? (
                <View style={styles.settingBlock}>
                  <Text style={[styles.settingLabel, { color: theme.muted, fontFamily: theme.sans }]}>
                    清晰度
                  </Text>
                  <View style={styles.segmentedRow}>
                    {CLARITY_OPTIONS.map((opt) => {
                      const active = clarity === opt.value;
                      return (
                        <Pressable
                          key={opt.value}
                          accessibilityRole="button"
                          accessibilityLabel={opt.label}
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            void selectionHaptic(hapticsEnabled);
                            setClarity(opt.value);
                            setSavedPdfClarity?.(opt.value);
                          }}
                          style={[
                            styles.segmentButton,
                            {
                              borderColor: active ? theme.red : theme.rule,
                              backgroundColor: active ? theme.red : theme.paperSoft,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.segmentText,
                              { color: active ? theme.inverse : theme.ink, fontFamily: theme.sans },
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.settingBlock}>
                <View style={styles.zoomLabelRow}>
                  <Text style={[styles.settingLabel, { color: theme.muted, fontFamily: theme.sans }]}>
                    页面缩放 ({Math.round(zoom * 100)}%)
                  </Text>
                  {zoom > 1.02 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="重置缩放"
                      onPress={() => {
                        setZoom(1);
                        void pdfRef.current?.setZoom(1);
                      }}
                    >
                      <Text style={[styles.resetZoomText, { color: theme.red, fontFamily: theme.sans }]}>重置 100%</Text>
                    </Pressable>
                  ) : null}
                </View>
                <ReaderSlider
                  label="页面缩放"
                  value={zoom}
                  minimumValue={1}
                  maximumValue={3}
                  color={theme.red}
                  trackColor={theme.rule}
                  onSlidingComplete={(next) => {
                    const snapped = Math.round(next * 4) / 4;
                    setZoom(snapped);
                    void pdfRef.current?.setZoom(snapped);
                  }}
                />
              </View>

              {IS_EINK_RELEASE ? (
                <Text style={[styles.einkHint, { color: theme.muted, fontFamily: theme.sans }]}>
                  墨水屏模式：未放大时轻触页面左右边缘可无残影整页翻页。
                </Text>
              ) : null}
                </>
              )}
            </View>
          </SafeAreaView>
        </View>
      </Modal>

      {/* Magazine Year Picker Sheet */}
      <Modal
        visible={yearSheetOpen}
        transparent
        animationType={IS_EINK_RELEASE ? "none" : "fade"}
        onRequestClose={() => setYearSheetOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable onPress={() => setYearSheetOpen(false)} style={styles.modalBackdrop} />
          <SafeAreaView edges={["bottom"]} style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.rule }]}>
            <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
              <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>选择年份</Text>
              <Pressable onPress={() => setYearSheetOpen(false)}>
                <Ionicons name="close" size={22} color={theme.ink} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetScroll}>
              {(issueOptions?.years ?? []).map((year) => {
                const selected = year === magazineYear;
                return (
                  <Pressable
                    key={year}
                    accessibilityRole="button"
                    accessibilityLabel={`${year}年`}
                    accessibilityState={{ selected }}
                    onPress={() => {
                      const firstSeq = issueOptions?.yearSeqMap[year]?.[0];
                      if (firstSeq) switchIssue(`${year}${String(firstSeq).padStart(2, "0")}`);
                    }}
                    style={[styles.pickerOption, { borderBottomColor: theme.rule }]}
                  >
                    <Text style={[styles.pickerOptionText, { color: selected ? theme.red : theme.ink, fontFamily: theme.serif }]}>
                      {year} 年
                    </Text>
                    {selected ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>

      {/* Magazine Issue Picker Sheet */}
      <Modal
        visible={seqSheetOpen}
        transparent
        animationType={IS_EINK_RELEASE ? "none" : "fade"}
        onRequestClose={() => setSeqSheetOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable onPress={() => setSeqSheetOpen(false)} style={styles.modalBackdrop} />
          <SafeAreaView edges={["bottom"]} style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.rule }]}>
            <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
              <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>{magazineYear} 年期数</Text>
              <Pressable onPress={() => setSeqSheetOpen(false)}>
                <Ionicons name="close" size={22} color={theme.ink} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetScroll}>
              {magazineSeqList.map((seq) => {
                const selected = seq === magazineSeq;
                const label = formatArchiveMagazineSeq(seq);
                return (
                  <Pressable
                    key={seq}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ selected }}
                    onPress={() => switchIssue(`${magazineYear}${String(seq).padStart(2, "0")}`)}
                    style={[styles.pickerOption, { borderBottomColor: theme.rule }]}
                  >
                    <Text style={[styles.pickerOptionText, { color: selected ? theme.red : theme.ink, fontFamily: theme.serif }]}>
                      {label}
                    </Text>
                    {selected ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>

      {/* Group / Issue Picker Sheet for dynamic periodicals */}
      <Modal
        visible={groupSheetOpen}
        transparent
        animationType={IS_EINK_RELEASE ? "none" : "fade"}
        onRequestClose={() => setGroupSheetOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable onPress={() => setGroupSheetOpen(false)} style={styles.modalBackdrop} />
          <SafeAreaView edges={["bottom"]} style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.rule }]}>
            <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
              <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>选择期次</Text>
              <Pressable onPress={() => setGroupSheetOpen(false)}>
                <Ionicons name="close" size={22} color={theme.ink} />
              </Pressable>
            </View>
            <View style={styles.groupColumns}>
              {issueGroups.length > 1 ? (
                <ScrollView style={[styles.groupSidebar, { borderRightColor: theme.rule }]}>
                  {issueGroups.map((group) => {
                    const active = group.groupLabel === activeGroupLabel;
                    return (
                      <Pressable
                        key={group.groupLabel}
                        accessibilityRole="button"
                        accessibilityLabel={group.groupLabel}
                        accessibilityState={{ selected: active }}
                        onPress={() => setSelectedGroupLabel(group.groupLabel)}
                        style={[
                          styles.groupTab,
                          { backgroundColor: active ? theme.red : theme.paper, borderBottomColor: theme.rule },
                        ]}
                      >
                        <Text
                          style={[
                            styles.groupTabText,
                            { color: active ? theme.inverse : theme.ink, fontFamily: theme.sans },
                          ]}
                          numberOfLines={1}
                        >
                          {group.groupLabel}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              ) : null}
              <ScrollView style={styles.groupList} contentContainerStyle={styles.sheetScroll}>
                {activeGroupItems.map((item) => {
                  const selected = item.itemKey === issueId;
                  return (
                    <Pressable
                      key={item.itemKey}
                      accessibilityRole="button"
                      accessibilityLabel={item.issueLabel}
                      accessibilityState={{ selected }}
                      onPress={() => switchIssue(item.itemKey)}
                      style={[styles.pickerOption, { borderBottomColor: theme.rule }]}
                    >
                      <Text style={[styles.pickerOptionText, { color: selected ? theme.red : theme.ink, fontFamily: theme.serif }]}>
                        {item.issueLabel}
                      </Text>
                      {selected ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { height: 56, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", paddingHorizontal: 6 },
  iconButton: { width: 40, height: 46, alignItems: "center", justifyContent: "center" },
  headerCopy: { flex: 1, minWidth: 0, paddingHorizontal: 3 },
  headerTitle: { fontSize: 15, fontWeight: "900" },
  headerMeta: { marginTop: 2, fontSize: 10, fontWeight: "600" },
  modeTabs: { flexDirection: "row", alignItems: "center", marginRight: 4 },
  modeDivider: { width: 1, height: 12, marginHorizontal: 7 },
  modeTabButton: { height: 28, paddingHorizontal: 2, justifyContent: "center", borderBottomWidth: 2 },
  modeTabText: { fontSize: 13, letterSpacing: 0.5 },
  toolbar: { height: 44, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 10, gap: 8 },
  issuePickers: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  stepButton: { width: 30, height: 30, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pickerButton: { height: 30, borderWidth: 1, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 5, maxWidth: 210 },
  pickerButtonText: { fontSize: 12, fontWeight: "800" },
  toolbarActions: { flexDirection: "row", alignItems: "center", gap: 2 },
  toolChip: { minWidth: 34, height: 32, borderWidth: 1, paddingHorizontal: 7, alignItems: "center", justifyContent: "center" },
  progressLabel: { fontSize: 10, fontWeight: "900" },
  viewerShell: { flex: 1 },
  pdfView: { flex: 1 },
  loading: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 12 },
  loadingText: { fontSize: 11, fontWeight: "700" },
  locatingBadge: { position: "absolute", right: 12, top: 12, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 6 },
  locatingDot: { width: 6, height: 6 },
  locatingText: { fontSize: 11, fontWeight: "700" },
  backTopButton: { position: "absolute", right: 16, bottom: 20, width: 40, height: 40, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  floatingShadow: { shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 6, elevation: 2 },
  readerNotice: { position: "absolute", bottom: 28, alignSelf: "center", borderWidth: 1, paddingHorizontal: 14, paddingVertical: 8 },
  readerNoticeText: { fontSize: 11, fontWeight: "800" },
  error: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  errorTitle: { marginTop: 15, fontSize: 20, fontWeight: "900" },
  errorBody: { marginTop: 8, textAlign: "center", fontSize: 13, lineHeight: 20 },
  retry: { marginTop: 20, borderWidth: 1, paddingHorizontal: 22, paddingVertical: 11 },
  retryText: { fontSize: 12, fontWeight: "900" },
  modalRoot: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.28)" },
  modalBackdrop: { ...StyleSheet.absoluteFillObject },
  sheet: { width: "100%", maxHeight: "78%", borderTopWidth: 1 },
  sheetHeader: { height: 50, borderBottomWidth: 1, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetTitle: { fontSize: 16, fontWeight: "900" },
  sheetScroll: { paddingBottom: 20 },
  outlineRow: { minHeight: 42, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center" },
  outlineToggle: { width: 28, height: 42, alignItems: "center", justifyContent: "center" },
  outlineToggleText: { fontSize: 12, fontWeight: "800" },
  outlineTitleBtn: { flex: 1, paddingVertical: 10, paddingRight: 14 },
  outlineTitle: { fontSize: 13, lineHeight: 19 },
  settingsBody: { padding: 16, gap: 10 },
  settingBlock: { marginTop: 6 },
  settingLabel: { fontSize: 11, fontWeight: "900", marginBottom: 6 },
  jumpRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  jumpInput: {
    width: 88,
    height: 38,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 0,
    textAlign: "center",
    textAlignVertical: "center",
    includeFontPadding: false,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "700",
  },
  jumpButton: { height: 38, paddingHorizontal: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  jumpButtonText: { fontSize: 12, fontWeight: "900" },
  segmentedRow: { flexDirection: "row", gap: 8 },
  segmentButton: { flex: 1, height: 36, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  segmentText: { fontSize: 12, fontWeight: "800" },
  zoomLabelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  resetZoomText: { fontSize: 11, fontWeight: "800" },
  einkHint: { marginTop: 6, fontSize: 11, lineHeight: 17 },
  pickerOption: { minHeight: 46, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  pickerOptionText: { fontSize: 14, fontWeight: "800" },
  groupColumns: { flexDirection: "row", maxHeight: 380 },
  groupSidebar: { width: 118, borderRightWidth: StyleSheet.hairlineWidth },
  groupTab: { minHeight: 42, paddingHorizontal: 12, justifyContent: "center", borderBottomWidth: StyleSheet.hairlineWidth },
  groupTabText: { fontSize: 12, fontWeight: "800" },
  groupList: { flex: 1 },
});
