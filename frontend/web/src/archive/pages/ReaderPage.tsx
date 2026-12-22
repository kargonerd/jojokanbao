import { useParams, useNavigate, useSearchParams, useLocation } from "react-router-dom";
import { type CSSProperties, Suspense, lazy, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useAccountSessionStore } from "../../account/session";
import { useReadingAnalytics } from "../../analytics/useReadingAnalytics";
import { fetchPdfDownloadBytes, findPdfOutlineLocation, resolvePdfOutlineDestination, PdfViewer, usePdfDocument, type PdfOutlineHighlightTarget, type PdfOutlineItem, type PdfOutlineLocation, type PdfSearchResult } from "@jojo/pdf-viewer";
import {
  formatArchiveIssueLabel,
  isAdaptiveCalendarDateAvailable,
  isValidIssueKey,
  normalizeArchivePageOutlineTitle,
  type ArchiveIssueEntry,
  type JojoDatasetItemSummary,
  type JojoItemReadingMode,
} from "@jojo/content";
import { EmptyState, DatePicker, Toolbar, YearPicker } from "@jojo/ui";
import type { LoadedItem } from "../../rag/content";
import { archiveClient } from "../archiveClient";
import { isKnownPublicationName, resolvePublicationConfig } from "../publications";
import { archiveIssuePath } from "../../routes";
import { buildNewspaperDateShortcuts } from "../../library/libraryApi";
import { recentIssuePage, useRecentReadingStore } from "../../library/recentReadingStore";
import { ReadingLoadingState } from "../../reading/ReadingLoadingState";
import { ReadingModeSwitcher } from "../../reading/ReadingModeSwitcher";
import { ReaderSelfSelection } from "../../reading/ReaderSelfSelection";
import { useIsMobileHeaderViewport, useMobileHeaderModeStore } from "../../reading/mobileHeaderModeStore";
import { useArchivePdf } from "../useArchivePdf";
import { useArchiveIssueOptions, type ArchiveIssueGroup } from "../useArchiveIssueOptions";
import { useArchiveTextIssue } from "../useArchiveTextIssue";
import { PeriodicalTextReader } from "../components/PeriodicalTextReader";
import { isNativeReader, postPdfDownloadToNative } from "../pdfDownloadBridge";
import { ACCESS_RESTRICTED_COPY, isAccessRestrictedError } from "../readerErrors";
import { canSaveDesktopArchivePdf, resolveDesktopArchivePdfSource, saveDesktopArchivePdf } from "../../hostBridge";

const EbookItemReader = lazy(() =>
  import("../../rag/components/EbookItemReader").then((module) => ({ default: module.EbookItemReader })),
);

const PAGE_SCROLL_GAP = 16;
const READER_TOOLBAR_MAX_HEIGHT = 61;
const DEFAULT_ZOOM = 1.5;
const DEFAULT_RESOLUTION_RATE = 2;
const RMRB_DEFAULT_RESOLUTION_RATE = 3;
const PDF_CLARITY_STORAGE_KEY = "jojo.reader.pdfClarity";

function readSavedPdfClarity(): 1 | 2 | 3 | null {
  try {
    const raw = Number(window.localStorage.getItem(PDF_CLARITY_STORAGE_KEY));
    return raw === 1 || raw === 2 || raw === 3 ? raw : null;
  } catch {
    return null;
  }
}

function resolveDefaultResolutionRate(publicationName: string): 1 | 2 | 3 {
  return readSavedPdfClarity() ?? (publicationName === "rmrb" ? RMRB_DEFAULT_RESOLUTION_RATE : DEFAULT_RESOLUTION_RATE);
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const parsed = new Date(year, month - 1, day);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

function DownloadIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M8 2v8m0 0 3-3m-3 3L5 7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 13h10" strokeLinecap="round" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M8 2.5v8" strokeLinecap="round" />
      <path d="M4.8 5.7 8 2.5l3.2 3.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.5 8.5v4.2c0 .5.4.8.8.8h7.4c.5 0 .8-.4.8-.8V8.5" strokeLinecap="round" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z" clipRule="evenodd" />
    </svg>
  );
}

function MagnifierIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="6.75" cy="6.75" r="4.25" />
      <path d="m10 10 3.5 3.5M6.75 4.75v4M4.75 6.75h4" strokeLinecap="round" />
    </svg>
  );
}

function OutlineIcon() {
  return (
    <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M5.5 3h8M5.5 8h8M5.5 13h8" strokeLinecap="round" />
      <circle cx="2.5" cy="3" r=".75" fill="currentColor" stroke="none" />
      <circle cx="2.5" cy="8" r=".75" fill="currentColor" stroke="none" />
      <circle cx="2.5" cy="13" r=".75" fill="currentColor" stroke="none" />
    </svg>
  );
}

function navigableOutlineItems(items: PdfOutlineItem[]): PdfOutlineItem[] {
  const result: PdfOutlineItem[] = [];
  for (const item of items) {
    const title = (item.title ?? "").trim();
    const children = navigableOutlineItems(item.items ?? []);
    if (title && (item.dest !== null || children.length > 0)) {
      result.push({ ...item, title, items: children });
    } else {
      result.push(...children);
    }
  }
  return result;
}

function pageOutlineItems(items: PdfOutlineItem[]): PdfOutlineItem[] {
  const result: PdfOutlineItem[] = [];
  for (const item of items) {
    const title = normalizeArchivePageOutlineTitle(item.title ?? "");
    const children = navigableOutlineItems(item.items ?? []);
    if (title) {
      if (item.dest !== null || children.length > 0) {
        result.push({ ...item, title, items: children });
      }
      continue;
    }
    result.push(...pageOutlineItems(item.items ?? []));
  }
  return result;
}

function OutlineItem({
  item,
  depth,
  defaultOpen,
  onSelect,
}: {
  item: PdfOutlineItem;
  depth: number;
  defaultOpen?: boolean;
  onSelect: (item: PdfOutlineItem) => void;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const hasChildren = item.items.length > 0;
  const isEdition = depth === 0;

  return (
    <div>
      <div
        className={`flex min-h-9 items-stretch border-b border-rule ${isEdition ? "bg-red/5" : "bg-paper"}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            className="w-7 shrink-0 border-0 bg-transparent text-xs text-muted hover:text-red"
            aria-label={`${open ? "收起" : "展开"}${item.title}`}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="w-7 shrink-0" aria-hidden="true" />
        )}
        {item.dest !== null ? (
          <button
            type="button"
            className={`min-w-0 flex-1 border-0 bg-transparent py-2 pr-3 text-left text-xs leading-5 transition-colors hover:text-red ${isEdition ? "font-bold text-red" : "text-ink"}`}
            onClick={() => onSelect(item)}
          >
            {item.title}
          </button>
        ) : (
          <span className={`min-w-0 flex-1 py-2 pr-3 text-xs leading-5 ${isEdition ? "font-bold text-red" : "text-muted"}`}>
            {item.title}
          </span>
        )}
      </div>
      {hasChildren && open
        ? item.items.map((child, index) => (
            <OutlineItem
              key={`${depth + 1}-${index}-${child.title}`}
              item={child}
              depth={depth + 1}
              onSelect={onSelect}
            />
          ))
        : null}
    </div>
  );
}

function OutlineItems({ items, onSelect }: { items: PdfOutlineItem[]; onSelect: (item: PdfOutlineItem) => void }) {
  return items.map((item, index) => (
    <OutlineItem
      key={`${index}-${item.title}`}
      item={item}
      depth={0}
      defaultOpen={index === 0}
      onSelect={onSelect}
    />
  ));
}

interface ReaderPageProps {
  type?: "newspaper" | "magazine";
  name?: string;
}

export function ReaderPage({ type: propType, name: propName }: ReaderPageProps = {}) {
  const { publication: paramPublication, id = "" } = useParams<{ publication?: string; id?: string }>();
  const name = propName || paramPublication || "";
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const routeLocation = useLocation();
  const searchQuery = (searchParams.get("query") || "").trim().slice(0, 200);
  const searchQuote = (searchParams.get("quote") || "").trim();
  // Older search links used quote for the title. Quote-only links are excerpts.
  const searchTitle = searchParams.has("title") ? searchParams.get("title")!.trim()
    : searchQuery ? searchQuote : undefined;
  const searchText = searchTitle ?? searchQuote;
  const [searchResult, setSearchResult] = useState<PdfSearchResult | null>(null);
  const searchActive = Boolean(searchText);
  const requestedSearchPage = Number(searchParams.get("searchPage"));
  const requestedArticleId = (searchParams.get("article") || "").trim();
  const rawRequestedMode = searchParams.get("mode");
  const requestedMode: JojoItemReadingMode | null =
    rawRequestedMode === "ebook" || rawRequestedMode === "pdf" || rawRequestedMode === "text"
      ? rawRequestedMode
      : null;

  // 期次/日历选项由 Delivery 数据层推导；加载中或失败时不拦截路由，
  // 深链阅读由数据层兜底校验。
  const issueOptions = useArchiveIssueOptions(name || null);
  const issueOptionsReady = !issueOptions.loading && !issueOptions.error;
  const config = useMemo(
    () => resolvePublicationConfig(name, issueOptions.datasetEntry ?? issueOptions.datasetIndex),
    [name, issueOptions.datasetEntry, issueOptions.datasetIndex],
  );
  const type: "newspaper" | "magazine" = propType ?? config.type;

  const issueGroups: ArchiveIssueGroup[] = issueOptions.groups ?? [];
  const hasGroupEntries = issueGroups.length > 0;
  const allLegacySixDigit = useMemo(
    () => issueGroups.every((group) => group.items.every((item) => /^\d{6}$/.test(item.itemKey))),
    [issueGroups],
  );
  const isCalendarPathNewspaper =
    type === "newspaper"
    && Boolean(issueOptions.datasetIndex?.itemPath?.includes("{YYYY-MM-DD}"))
    && config.issueScheme !== "group-issue";
  const useSemanticGroupPicker = Boolean(
    hasGroupEntries
      && config.issueScheme !== "calendar-date"
      && !isCalendarPathNewspaper
      && (
        type !== "magazine"
        || !allLegacySixDigit
        || config.issueScheme === "group-issue"
      ),
  );
  const hasCalendarPicker = Boolean(issueOptions.pdfCalendar || issueOptions.textCalendar);
  const pickerKind: "date" | "year-seq" | "group-issue" =
    useSemanticGroupPicker
      ? "group-issue"
      : type === "magazine"
        ? "year-seq"
        : "date";

  // Route params are the source of truth. Deriving these synchronously avoids
  // issuing a PDF request with stale state while switching publications.
  const rawId = id;
  const currentGroupItem: ArchiveIssueEntry | undefined = useMemo(
    () => issueGroups.flatMap((group) => group.items).find((item) => item.itemKey === rawId),
    [issueGroups, rawId],
  );
  const awaitingDynamicOptions = !propType && !isKnownPublicationName(name) && !issueOptionsReady;
  const candidateYear = rawId.slice(0, 4);
  const candidateSeq = Number(rawId.slice(4, 6));
  const routeError = !name
    ? "链接中的报刊名称缺失。"
    : awaitingDynamicOptions
      ? (!isValidIssueKey(rawId) ? "链接中的日期或期数格式不正确。" : null)
      : pickerKind === "group-issue"
        ? (!isValidIssueKey(rawId)
          ? "链接中的期号格式不正确。"
          : issueOptionsReady && !currentGroupItem
            ? "该报刊没有对应的期次。"
            : null)
        : pickerKind === "year-seq"
          ? (!/^\d{6}$/.test(rawId)
            ? "链接中的日期或期数格式不正确。"
            : issueOptionsReady && !issueOptions.yearSeqMap?.[candidateYear]?.includes(candidateSeq)
              ? "该年份没有对应的杂志期数。"
              : null)
          : (!/^\d{8}$/.test(rawId)
            ? "链接中的日期或期数格式不正确。"
            : !isCalendarDate(rawId)
              ? "链接中的日期不是有效日期。"
              : null);
  const routeId = routeError ? "" : rawId;
  const date = pickerKind === "year-seq" ? routeId.slice(0, 4) : routeId;
  const seq = pickerKind === "year-seq" ? Number(routeId.slice(4, 6)) || 1 : 1;

  // Reopening an issue without a page hash continues where the reader stopped.
  const savedIssuePage = useMemo(
    () => recentIssuePage(useRecentReadingStore.getState().items, name, routeId),
    [name, routeId],
  );

  // ─── State ───
  const [resolutionRate, setResolutionRate] = useState<number>(() => resolveDefaultResolutionRate(name));
  useEffect(() => {
    setResolutionRate(resolveDefaultResolutionRate(name));
  }, [name]);
  const [zoomEnabled, setZoomEnabled] = useState(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineState, setOutlineState] = useState<{ document: object; items: PdfOutlineItem[] } | null>(null);
  const [searchOutline, setSearchOutline] = useState<{ document: object; key: string; location: PdfOutlineLocation | null } | null>(null);
  const [outlineJump, setOutlineJump] = useState<{ page: number | null } | null>(null);
  const [outlineHighlight, setOutlineHighlight] = useState<PdfOutlineHighlightTarget | null>(null);
  const [renderedInitialPageKey, setRenderedInitialPageKey] = useState("");
  const [seqDropdownOpen, setSeqDropdownOpen] = useState(false);
  const [pickerGroup, setPickerGroup] = useState("");
  const [modeOverride, setModeOverride] = useState<{ issueKey: string; mode: JojoItemReadingMode } | null>(null);
  const [ebookStatus, setEbookStatus] = useState<{ key: string; ready: boolean; error: string }>({ key: "", ready: false, error: "" });
  const [selectedArticleId, setSelectedArticleId] = useState(requestedArticleId);
  const [isMobileViewport, setIsMobileViewport] = useState(() => (
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 767px)").matches
  ));
  const [textTocOpen, setTextTocOpen] = useState(() => !(
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 767px)").matches
  ));
  const currentUserId = useAccountSessionStore((state) => state.userId);
  const [jumpToPageNum, setJumpToPageNum] = useState(1);
  const [currentPage, setCurrentPage] = useState(() => Math.max(1, savedIssuePage ?? 1));
  const [showBackTop, setShowBackTop] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const rememberRecentReading = useRecentReadingStore((state) => state.remember);
  const containerRef = useRef<HTMLDivElement>(null);
  const pdfSelectionHostRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const seqDropdownRef = useRef<HTMLDivElement>(null);
  const seqDropdownPanelRef = useRef<HTMLDivElement>(null);
  const groupListboxRef = useRef<HTMLDivElement>(null);
  const seqListboxRef = useRef<HTMLDivElement>(null);
  const shareResetTimer = useRef<number | null>(null);
  const alignedInitialPageRef = useRef<string | null>(null);
  const renderedPagesRef = useRef(new Set<number>());
  const outlineHighlightTokenRef = useRef(0);

  const activeNewspaperCalendar = pickerKind === "date"
    ? (issueOptions.pdfCalendar ?? issueOptions.textCalendar ?? null)
    : null;
  const newspaperDateShortcuts = useMemo(
    () => buildNewspaperDateShortcuts(activeNewspaperCalendar),
    [activeNewspaperCalendar],
  );

  const calPdfAvailable = pickerKind === "date" && issueOptions.pdfCalendar && routeId
    ? isAdaptiveCalendarDateAvailable(issueOptions.pdfCalendar, routeId)
    : true;
  const calTextAvailable = pickerKind === "date" && issueOptions.textCalendar && routeId
    ? isAdaptiveCalendarDateAvailable(issueOptions.textCalendar, routeId)
    : false;
  const pdfKnownAbsent = Boolean(
    routeId && (
      (currentGroupItem?.availability && currentGroupItem.availability.pdf !== "available")
      || (hasCalendarPicker && !calPdfAvailable && calTextAvailable)
      || (issueOptions.datasetEntry?.capabilities?.pdf === false
        && (issueOptions.datasetEntry?.capabilities?.text || issueOptions.datasetEntry?.capabilities?.ebook))
    ),
  );
  const deferDynamicPdfLookup = awaitingDynamicOptions && !requestedMode;
  const archivePdf = useArchivePdf(name, (pdfKnownAbsent || deferDynamicPdfLookup) ? "" : routeId);
  const noPdfErrorFromServer = archivePdf.error === "该期报刊暂无 PDF";
  const issueReadingKey = `${name}:${routeId}`;
  const preferredMode = modeOverride?.issueKey === issueReadingKey ? modeOverride.mode : null;
  const textExpectedFromOptions = Boolean(
    currentGroupItem?.availability?.text === "available"
    || calTextAvailable
    || issueOptions.datasetEntry?.capabilities?.text,
  );
  const ebookExpectedFromOptions = Boolean(issueOptions.datasetEntry?.capabilities?.ebook);
  const shouldLoadIssueManifest = Boolean(
    name && routeId && !routeError && (
      preferredMode === "text"
      || preferredMode === "ebook"
      || requestedMode === "text"
      || requestedMode === "ebook"
      || textExpectedFromOptions
      || ebookExpectedFromOptions
      || noPdfErrorFromServer
      || pdfKnownAbsent
      || !isKnownPublicationName(name)
      || Boolean(issueOptions.datasetEntry)
    ),
  );
  const textIssue = useArchiveTextIssue(name, routeId, shouldLoadIssueManifest);
  const hasEbookMode = Boolean(
    textIssue.modes?.ebook
    || (textIssue.manifest?.content?.chapters?.length ?? 0) > 0,
  );
  const hasTextMode = textIssue.modes
    ? textIssue.modes.text
    : Boolean(
      textIssue.articles.some((article) => article.status === "available" && Boolean(article.object))
      || calTextAvailable,
    );
  const hasPdfMode = textIssue.modes
    ? textIssue.modes.pdf
    : !pdfKnownAbsent && !noPdfErrorFromServer;
  const availableModes = useMemo<JojoItemReadingMode[]>(() => {
    const modes: JojoItemReadingMode[] = [];
    if (hasEbookMode) modes.push("ebook");
    if (hasPdfMode) modes.push("pdf");
    if (hasTextMode) modes.push("text");
    return modes;
  }, [hasEbookMode, hasPdfMode, hasTextMode]);
  const defaultMode: JojoItemReadingMode = textIssue.modes?.defaultMode
    ?? (hasPdfMode ? "pdf" : hasEbookMode ? "ebook" : hasTextMode ? "text" : "pdf");
  const activeMode: JojoItemReadingMode = (() => {
    const wanted = preferredMode ?? requestedMode;
    if (wanted === "ebook" && (hasEbookMode || (shouldLoadIssueManifest && textIssue.loading))) return "ebook";
    if (wanted === "text" && (hasTextMode || (shouldLoadIssueManifest && textIssue.loading))) return "text";
    if (wanted === "pdf" && hasPdfMode) return "pdf";
    if (textIssue.modes?.defaultMode) return textIssue.modes.defaultMode;
    if (!hasPdfMode && (hasEbookMode || ebookExpectedFromOptions)) return "ebook";
    if (!hasPdfMode && (hasTextMode || textIssue.loading)) return "text";
    return "pdf";
  })();

  const ebookLoadedItem = useMemo<LoadedItem | null>(() => {
    if (!textIssue.manifest || !textIssue.entry || !textIssue.index) return null;
    const fallbackItem: JojoDatasetItemSummary = textIssue.item ?? {
      itemId: textIssue.manifest.itemId,
      itemKey: textIssue.issueKey,
      type: textIssue.manifest.type,
      order: 0,
      title: textIssue.manifest.title,
      manifestObject: textIssue.manifestObject,
    };
    return {
      entry: textIssue.entry,
      index: textIssue.index,
      item: fallbackItem,
      manifest: textIssue.manifest,
      manifestObject: textIssue.manifestObject,
      client: archiveClient,
      ...(currentUserId ? { ownerId: currentUserId } : {}),
    };
  }, [currentUserId, textIssue.entry, textIssue.index, textIssue.issueKey, textIssue.item, textIssue.manifest, textIssue.manifestObject]);

  const handleEbookStatusChange = useCallback((ready: boolean, statusError?: string) => {
    const nextError = statusError || "";
    setEbookStatus((current) => (
      current.key === issueReadingKey && current.ready === ready && current.error === nextError
        ? current
        : { key: issueReadingKey, ready, error: nextError }
    ));
  }, [issueReadingKey]);

  const pdfUrl = activeMode === "pdf" ? (archivePdf.source?.url ?? "") : "";
  const joxObjectKey = activeMode === "pdf" ? archivePdf.source?.objectKey : undefined;
  const resolvedPdfSource = useMemo(
    () => resolveDesktopArchivePdfSource(pdfUrl, joxObjectKey),
    [pdfUrl, joxObjectKey],
  );
  const { document: pdfDoc, loading: pdfLoading, error: pdfError, numPages } = usePdfDocument(resolvedPdfSource);
  const loading = activeMode === "pdf" ? (deferDynamicPdfLookup || archivePdf.loading || pdfLoading) : false;
  const resolvedPdfError = (hasTextMode || hasEbookMode || textIssue.loading) && noPdfErrorFromServer
    ? null
    : (archivePdf.error || pdfError);
  const error = activeMode === "text"
    ? textIssue.error
    : activeMode === "ebook"
      ? (textIssue.error || (ebookStatus.key === issueReadingKey ? ebookStatus.error || null : null))
      : resolvedPdfError;
  const downloadFilename = `${name}-${routeId}.pdf`;
  const outlineItems = outlineState?.document === pdfDoc ? outlineState.items : [];

  const switchReadingMode = (nextMode: JojoItemReadingMode) => {
    setModeOverride({ issueKey: issueReadingKey, mode: nextMode });
    setSettingsOpen(false);
    setOutlineOpen(false);
    const nextParams = new URLSearchParams(searchParams);
    if (nextMode === defaultMode) nextParams.delete("mode");
    else nextParams.set("mode", nextMode);
    setSearchParams(nextParams, { replace: true });
  };
  const switchReadingModeRef = useRef(switchReadingMode);
  switchReadingModeRef.current = switchReadingMode;
  const stableSwitchReadingMode = useCallback((nextMode: JojoItemReadingMode) => {
    switchReadingModeRef.current(nextMode);
  }, []);
  const isMobileHeader = useIsMobileHeaderViewport();
  const headerCount = useMobileHeaderModeStore((state) => state.headerCount);
  const setMobileHeaderModes = useMobileHeaderModeStore((state) => state.setModeSwitcher);
  const clearMobileHeaderModes = useMobileHeaderModeStore((state) => state.clearModeSwitcher);
  const liftedToMobileHeader = headerCount > 0 && isMobileHeader && availableModes.length > 1;

  useEffect(() => {
    if (!routeError && availableModes.length > 1) {
      setMobileHeaderModes(availableModes, activeMode, stableSwitchReadingMode);
    } else {
      clearMobileHeaderModes();
    }
  }, [activeMode, availableModes, clearMobileHeaderModes, routeError, setMobileHeaderModes, stableSwitchReadingMode]);

  useEffect(() => () => clearMobileHeaderModes(), [clearMobileHeaderModes]);

  useEffect(() => {
    setSelectedArticleId(requestedArticleId);
  }, [name, routeId, requestedArticleId]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 767px)");
    const handleChange = () => {
      const mobile = media.matches;
      setIsMobileViewport(mobile);
      setTextTocOpen(!mobile);
    };
    media.addEventListener?.("change", handleChange);
    return () => media.removeEventListener?.("change", handleChange);
  }, []);

  useEffect(() => {
    if (isMobileViewport) {
      setTextTocOpen(false);
    }
  }, [isMobileViewport, name, routeId]);

  const handleSelectTextArticle = useCallback((articleId: string) => {
    setSelectedArticleId(articleId);
    const nextParams = new URLSearchParams(searchParams);
    if (articleId) nextParams.set("article", articleId);
    else nextParams.delete("article");
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    setSearchResult(null);
  }, [pdfUrl, searchQuery, searchText, requestedSearchPage]);

  useEffect(() => {
    if (!routeId) return;
    const issueHref = archiveIssuePath(name, routeId);
    const modeQuery = activeMode !== defaultMode ? `?mode=${activeMode}` : "";
    const href = activeMode === "pdf"
      ? `${issueHref}${modeQuery}${currentPage > 1 ? `#page-${currentPage}` : ""}`
      : `${issueHref}${modeQuery}`;
    const issueTitle = formatArchiveIssueLabel(routeId, currentGroupItem);
    rememberRecentReading({
      id: `periodical:${name}:${routeId}`,
      kind: "periodical",
      publicationId: name,
      title: config.label,
      subtitle: `${issueTitle}${activeMode === "pdf" && currentPage > 1 ? ` · 第 ${currentPage} 页` : ""}`,
      href,
      progress: 0,
      totalPages: numPages,
    });
  }, [activeMode, config.label, currentGroupItem, currentPage, defaultMode, name, numPages, rememberRecentReading, routeId]);

  // ─── Hash navigation ───
  const getHashPageNum = useCallback((): number => {
    const m = /^#page-(\d+)$/i.exec(window.location.hash);
    return m?.[1] ? parseInt(m[1], 10) : 0;
  }, []);

  const goToPage = useCallback((pageNum: number, pageOffsetRatio = 0) => {
    const scrollContainer = containerRef.current;
    const page = document.querySelector<HTMLElement>(`#page-${pageNum}`);
    if (!scrollContainer || !page) return;

    const toolbar = scrollContainer.querySelector<HTMLElement>("[data-reader-controls]");
    const containerTop = scrollContainer.getBoundingClientRect().top;
    const pageRect = page.getBoundingClientRect();
    const pageTop = pageRect.top;
    const toolbarHeight = toolbar?.getBoundingClientRect().height ?? 0;
    const normalizedOffset = Math.min(Math.max(pageOffsetRatio, 0), 1);
    const pageOffset = normalizedOffset > 0 ? (pageRect.height || 0) * normalizedOffset : 0;
    const top = scrollContainer.scrollTop + pageTop - containerTop + pageOffset - toolbarHeight - PAGE_SCROLL_GAP;
    scrollContainer.scrollTo({ top: Math.max(0, top) });
  }, []);

  useEffect(() => {
    setOutlineOpen(false);
    setOutlineState(null);
    if (!pdfDoc || !config.pageOutlineAvailable?.(routeId)) return;

    let disposed = false;
    void pdfDoc.getOutline()
      .then((items) => {
        if (disposed) return;
        const nextItems = pageOutlineItems((items ?? []) as PdfOutlineItem[]);
        setOutlineState({ document: pdfDoc, items: nextItems });
      })
      .catch(() => { if (!disposed) setOutlineState({ document: pdfDoc, items: [] }); });

    return () => {
      disposed = true;
    };
  }, [config, pdfDoc, routeId]);

  const replacePageHash = useCallback((pageNum: number) => {
    const nextHash = `#page-${pageNum}`;
    if (window.location.hash === nextHash) return;

    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}${nextHash}`,
    );
  }, []);

  useEffect(() => {
    const handler = () => {
      const pageNum = getHashPageNum();
      if (pageNum >= 1 && pageNum <= numPages) {
        setCurrentPage(pageNum);
        setJumpToPageNum(pageNum);
        goToPage(pageNum);
      }
    };
    window.addEventListener("hashchange", handler);
    return () => window.removeEventListener("hashchange", handler);
  }, [getHashPageNum, goToPage, numPages]);

  // Search links keep their target edition even if reading changed the visible-page hash.
  const hashPage = useMemo(
    () => (typeof window !== "undefined" ? getHashPageNum() : 0),
    [getHashPageNum, routeId, routeLocation.key],
  );
  // An explicit hash always wins; the saved page only fills a link without one.
  const hashInitialPage = hashPage >= 1
    ? (numPages === 0 || hashPage <= numPages ? hashPage : 1)
    : savedIssuePage && savedIssuePage >= 1 && (numPages === 0 || savedIssuePage <= numPages)
      ? savedIssuePage : 1;
  const searchPage = Number.isSafeInteger(requestedSearchPage) && requestedSearchPage > 0
    && (numPages === 0 || requestedSearchPage <= numPages) ? requestedSearchPage : hashInitialPage;
  const initialPage = searchActive ? searchPage : hashInitialPage;
  const outlineSearchKey = JSON.stringify([pdfUrl, searchTitle, searchPage]);
  const checkSearchOutline = Boolean(searchTitle && config.pageOutlineAvailable?.(routeId));
  const outlineSearchReady = !checkSearchOutline
    || (searchOutline?.document === pdfDoc && searchOutline.key === outlineSearchKey);
  const outlinePosition = checkSearchOutline && outlineSearchReady ? searchOutline?.location?.position : undefined;

  useEffect(() => {
    if (!pdfDoc || !checkSearchOutline || outlineState?.document !== pdfDoc) return;
    let disposed = false;
    void findPdfOutlineLocation(pdfDoc, outlineState.items, searchTitle!, searchPage).then((location) => {
      if (!disposed) setSearchOutline({ document: pdfDoc, key: outlineSearchKey, location });
    });
    return () => { disposed = true; };
  }, [pdfDoc, checkSearchOutline, outlineState, searchTitle, searchPage, outlineSearchKey]);
  const initialPageKey = pdfUrl ? `${pdfUrl}#${initialPage}` : "";
  const waitingForInitialPage = activeMode === "pdf" && Boolean(pdfDoc && renderedInitialPageKey !== initialPageKey);
  const showInitialLoading = activeMode === "pdf" && (loading || waitingForInitialPage);
  const analyticsReady = activeMode === "pdf"
    ? Boolean(routeId && pdfDoc && !showInitialLoading)
    : activeMode === "ebook"
      ? Boolean(routeId && ebookLoadedItem && ebookStatus.key === issueReadingKey && ebookStatus.ready)
      : Boolean(routeId && textIssue.manifest && !textIssue.loading);
  useReadingAnalytics("periodical", `${name}:${routeId}`, analyticsReady, Boolean(error));
  const initialLoadingText = deferDynamicPdfLookup
    ? "正在加载报刊内容"
    : loading
      ? "正在加载 PDF 文档"
      : `正在加载第 ${initialPage} 页`;

  // Every page has a stable slot, so deep links can scroll before the canvas renders.
  useEffect(() => {
    if (!pdfDoc) return;
    alignedInitialPageRef.current = null;
    setCurrentPage(initialPage);
    setJumpToPageNum(initialPage);
    const frame = window.requestAnimationFrame(() => goToPage(initialPage));
    return () => window.cancelAnimationFrame(frame);
  }, [goToPage, initialPage, pdfDoc]);

  useEffect(() => {
    renderedPagesRef.current = new Set();
    setOutlineJump(null);
    setOutlineHighlight(null);
  }, [pdfDoc]);

  const handleInitialPageRendered = useCallback((pageNumber: number) => {
    renderedPagesRef.current.add(pageNumber);
    setOutlineJump((current) => (current?.page === pageNumber ? null : current));
    const alignmentKey = `${pdfUrl}#${initialPage}`;
    if (pageNumber !== initialPage) return;

    setRenderedInitialPageKey(alignmentKey);
    if (alignedInitialPageRef.current === alignmentKey) return;

    alignedInitialPageRef.current = alignmentKey;
    // The viewer positions an outline hit using its measured page geometry.
    if (!outlinePosition) window.requestAnimationFrame(() => goToPage(pageNumber));
  }, [goToPage, initialPage, pdfUrl, outlinePosition]);

  const handleInitialPageError = useCallback((pageNumber: number) => {
    setOutlineJump((current) => (current?.page === pageNumber ? null : current));
    if (pageNumber === initialPage) setRenderedInitialPageKey(`${pdfUrl}#${initialPage}`);
    if (searchActive && pageNumber === searchPage) setSearchResult({ status: "unavailable", matches: 0 });
  }, [initialPage, pdfUrl, searchActive, searchPage]);

  useEffect(() => {
    if (!outlineJump) return;
    const timer = window.setTimeout(() => setOutlineJump(null), 15_000);
    return () => window.clearTimeout(timer);
  }, [outlineJump]);

  useEffect(() => {
    if (!outlineHighlight) return;
    const timer = window.setTimeout(() => setOutlineHighlight(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [outlineHighlight]);

  // ─── Navigation handlers ───
  const handleSeqChange = (newSeq: number) => {
    setSeqDropdownOpen(false);
    const seqStr = String(newSeq).padStart(2, '0');
    navigate(archiveIssuePath(name, `${date}${seqStr}`), { replace: true });
  };

  const handlePageJump = () => {
    if (jumpToPageNum >= 1 && jumpToPageNum <= numPages) {
      setCurrentPage(jumpToPageNum);
      goToPage(jumpToPageNum);
      replacePageHash(jumpToPageNum);
    }
  };

  const handleOutlineSelect = async (item: PdfOutlineItem) => {
    if (!pdfDoc || item.dest === null) return;
    setOutlineOpen(false);
    setOutlineJump({ page: null });
    const location = await resolvePdfOutlineDestination(pdfDoc, item.dest);
    if (!location) {
      setOutlineJump(null);
      return;
    }
    const pageState = document.querySelector<HTMLElement>(`#page-${location.page}`)?.getAttribute("data-page-state");
    if (pageState === "loaded" && renderedPagesRef.current.has(location.page)) {
      setOutlineJump(null);
    } else {
      setOutlineJump({ page: location.page });
    }
    if (location.position) {
      outlineHighlightTokenRef.current += 1;
      setOutlineHighlight({
        page: location.page, title: item.title,
        outline: location.position, token: outlineHighlightTokenRef.current,
      });
    } else {
      setOutlineHighlight(null);
    }
    setCurrentPage(location.page);
    setJumpToPageNum(location.page);
    goToPage(location.page, location.position?.top ?? 0);
    replacePageHash(location.page);
  };

  const handleDownload = async () => {
    if (!pdfUrl || downloading) return;

    setDownloading(true);
    setDownloadProgress(0);
    try {
      if (canSaveDesktopArchivePdf()) {
        const savedByDesktop = await saveDesktopArchivePdf({
          url: pdfUrl,
          joxObjectKey,
          filename: downloadFilename,
          onProgress: (loadedBytes, totalBytes) => {
            setDownloadProgress(Math.min(100, Math.round((loadedBytes / totalBytes) * 100)));
          },
        });
        if (savedByDesktop) return;
      }

      const { bytes } = await fetchPdfDownloadBytes(pdfUrl, true, {
        joxObjectKey,
        onDownloadProgress: (loadedBytes, totalBytes) => {
          setDownloadProgress(Math.min(100, Math.round((loadedBytes / totalBytes) * 100)));
        },
      });
      // Android and iOS WebViews never trigger a save for blob URLs, so hand
      // the decrypted bytes to the native shell through the reader bridge.
      if (isNativeReader()) {
        await postPdfDownloadToNative(bytes, downloadFilename);
        return;
      }
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/pdf" });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = downloadFilename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 250);
    } catch (downloadError) {
      window.alert(String(downloadError instanceof Error ? downloadError.message : downloadError));
    } finally {
      setDownloading(false);
      setDownloadProgress(null);
    }
  };

  const copyText = async (text: string) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    return copied;
  };

  const handleShare = async () => {
    try {
      const copied = await copyText(window.location.href);
      if (!copied) throw new Error("Copy failed");

      setShareCopied(true);
      if (shareResetTimer.current) window.clearTimeout(shareResetTimer.current);
      shareResetTimer.current = window.setTimeout(() => setShareCopied(false), 1600);
    } catch {
      window.alert("复制链接失败，请直接复制浏览器地址栏链接。");
    }
  };

  // ─── Scroll helpers ───
  const scrollToTop = () => containerRef.current?.scrollTo({ top: 0, behavior: "smooth" });

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const shouldShow = el.scrollTop > 400;
    setShowBackTop((previous) => (previous === shouldShow ? previous : shouldShow));
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => el.removeEventListener("scroll", handleScroll);
  }, [handleScroll]);

  useEffect(() => {
    return () => {
      if (shareResetTimer.current) window.clearTimeout(shareResetTimer.current);
    };
  }, []);

  useEffect(() => {
    setZoomEnabled(false);
  }, [pdfUrl]);

  useEffect(() => {
    if (!zoomEnabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoomEnabled(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [zoomEnabled]);

  useEffect(() => {
    if (!settingsOpen && !outlineOpen) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (!settingsRef.current?.contains(event.target as Node)) {
        setSettingsOpen(false);
        setOutlineOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSettingsOpen(false);
      setOutlineOpen(false);
    };

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [outlineOpen, settingsOpen]);

  useEffect(() => {
    if (!seqDropdownOpen) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (!seqDropdownRef.current?.contains(event.target as Node)) {
        setSeqDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSeqDropdownOpen(false);
    };

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [seqDropdownOpen]);

  useEffect(() => {
    if (!seqDropdownOpen) return;

    window.requestAnimationFrame(() => {
      const centerOption = (listbox: HTMLDivElement | null, selectedOption: HTMLElement | null | undefined) => {
        if (!listbox || !selectedOption) return;
        const centeredTop = selectedOption.offsetTop - (listbox.clientHeight - selectedOption.clientHeight) / 2;
        const maxScrollTop = Math.max(0, listbox.scrollHeight - listbox.clientHeight);
        listbox.scrollTop = Math.min(maxScrollTop, Math.max(0, centeredTop));
      };

      const listbox = seqListboxRef.current;
      if (pickerKind === "group-issue") {
        const groupListbox = groupListboxRef.current;
        const selectedGroup = groupListbox?.querySelector<HTMLElement>('[aria-selected="true"]');
        const selectedIssue = listbox?.querySelector<HTMLElement>('[aria-selected="true"]');
        centerOption(groupListbox, selectedGroup);
        centerOption(listbox, selectedIssue);
      } else {
        const selectedOption = listbox?.querySelector<HTMLElement>(`[data-seq-option="${seq}"]`);
        centerOption(listbox, selectedOption);
      }
    });
  }, [seqDropdownOpen, pickerKind, seq, rawId]);

  useEffect(() => {
    if (!seqDropdownOpen) return;
    const panel = seqDropdownPanelRef.current;
    if (!panel) return;

    const handleWheel = (event: WheelEvent) => {
      const groupListbox = groupListboxRef.current;
      const issueListbox = seqListboxRef.current;
      const targetNode = event.target as Node | null;
      const activeListbox = (groupListbox && targetNode && groupListbox.contains(targetNode))
        ? groupListbox
        : issueListbox;
      if (!activeListbox) return;

      event.preventDefault();
      event.stopPropagation();
      if (!event.deltaY) return;

      const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? activeListbox.clientHeight : 1;
      const maxScrollTop = Math.max(0, activeListbox.scrollHeight - activeListbox.clientHeight);
      activeListbox.scrollTop = Math.min(maxScrollTop, Math.max(0, activeListbox.scrollTop + event.deltaY * multiplier));
    };

    panel.addEventListener("wheel", handleWheel, { passive: false });
    return () => panel.removeEventListener("wheel", handleWheel);
  }, [seqDropdownOpen]);

  // ─── Document title ───
  useEffect(() => {
    document.title = `${config.label} ${id || routeId} - JOJO看报`;
  }, [config.label, id, routeId]);

  // ─── Seq options for magazines ───
  const seqOptions = issueOptions.yearSeqMap[date] || [];
  const selectedSeqText = config?.genSeqText?.(seq) || `第${seq}期`;
  const fallbackYear = Number(config.defaultId.slice(0, 4)) || new Date().getFullYear();
  const yearMin = Number(issueOptions.years[0] ?? fallbackYear);
  const yearMax = Number(issueOptions.years[issueOptions.years.length - 1] ?? fallbackYear);
  const disabledDate = pickerKind === "date" && hasCalendarPicker
    ? (dateStr: string) => {
      const pdfOk = issueOptions.pdfCalendar ? isAdaptiveCalendarDateAvailable(issueOptions.pdfCalendar, dateStr) : false;
      const textOk = issueOptions.textCalendar ? isAdaptiveCalendarDateAvailable(issueOptions.textCalendar, dateStr) : false;
      return !pdfOk && !textOk;
    }
    : undefined;
  const activePickerGroup = issueGroups.some((group) => group.groupLabel === pickerGroup)
    ? pickerGroup
    : (currentGroupItem?.groupLabel ?? issueGroups[0]?.groupLabel ?? "");
  const activeGroupItems = issueGroups.find((group) => group.groupLabel === activePickerGroup)?.items ?? [];
  const selectedGroupIssueText = currentGroupItem
    ? (issueGroups.length > 1
      ? `${currentGroupItem.groupLabel} · ${currentGroupItem.issueLabel}`
      : currentGroupItem.issueLabel)
    : (id || "选择期次");

  const handleVisiblePageChange = useCallback((pageNumber: number) => {
    setCurrentPage(pageNumber);
    setJumpToPageNum(pageNumber);
    replacePageHash(pageNumber);
  }, [replacePageHash]);
  // TODO: Replace the mode toggle with visible “− / current zoom / +” controls
  // so users can discover and repeat zoom actions without relying on page clicks.
  const downloadStatus = downloading
    ? downloadProgress
      ? `${downloadProgress}%`
      : "下载中"
    : "下载";
  const downloadAriaLabel = downloading
    ? downloadProgress
      ? `下载中 ${downloadProgress}%`
      : "下载中"
    : "下载 PDF";
  const toolbarActions = pdfUrl ? (
    <div ref={settingsRef} className="relative flex shrink-0 items-center justify-end gap-1 sm:gap-2">
      <button
        type="button"
        onClick={() => {
          if (zoomEnabled) {
            setZoomEnabled(false);
          } else {
            setZoom((currentZoom) => currentZoom <= 1 ? DEFAULT_ZOOM : currentZoom);
            setZoomEnabled(true);
          }
          setSettingsOpen(false);
          setOutlineOpen(false);
        }}
        className={`inline-flex h-8 items-center gap-1.5 border px-1.5 text-sm font-bold transition-colors sm:px-2.5 ${
          zoomEnabled
            ? "border-red bg-red text-paper"
            : "border-transparent bg-transparent text-ink hover:bg-soft hover:text-red"
        }`}
        aria-label={zoomEnabled ? "关闭区域缩放" : "开启区域缩放"}
        aria-pressed={zoomEnabled}
        title={zoomEnabled ? "关闭区域缩放（Esc）" : "开启区域缩放"}
      >
        <MagnifierIcon />
        <span className="hidden sm:inline">放大</span>
      </button>
      {outlineItems.length > 0 ? (
        <button
          type="button"
          onClick={() => {
            setOutlineOpen((open) => !open);
            setSettingsOpen(false);
          }}
          className={`inline-flex h-8 items-center gap-1.5 border px-1.5 text-sm font-bold transition-colors sm:px-2.5 ${
            outlineOpen
              ? "border-red bg-red text-paper"
              : "border-transparent bg-transparent text-ink hover:bg-soft hover:text-red"
          }`}
          aria-label="目录"
          aria-expanded={outlineOpen}
          aria-haspopup="dialog"
        >
          <OutlineIcon />
          <span className="hidden sm:inline">目录</span>
        </button>
      ) : null}
      <button
        type="button"
        onClick={handleDownload}
        disabled={downloading}
        className="inline-flex h-8 items-center gap-1.5 border border-transparent bg-transparent px-1.5 text-sm font-bold text-red transition-colors hover:bg-soft hover:text-red-dark disabled:cursor-wait disabled:opacity-60 sm:px-2.5"
        aria-label={downloadAriaLabel}
      >
        <DownloadIcon />
        <span className="hidden sm:inline">{downloadStatus}</span>
      </button>
      <button
        type="button"
        onClick={handleShare}
        className="inline-flex h-8 items-center gap-1.5 border border-transparent bg-transparent px-1.5 text-sm font-bold text-ink transition-colors hover:bg-soft hover:text-red sm:px-2.5"
        aria-label={shareCopied ? "已复制阅读链接" : "复制阅读链接"}
        title={shareCopied ? "已复制阅读链接" : "复制阅读链接"}
      >
        <ShareIcon />
        <span className="hidden sm:inline">{shareCopied ? "已复制" : "分享"}</span>
      </button>
      <button
        type="button"
        onClick={() => {
          setSettingsOpen(!settingsOpen);
          setOutlineOpen(false);
        }}
        className={`inline-flex h-8 items-center gap-1.5 border px-1.5 text-sm font-bold transition-colors sm:px-2.5 ${
          settingsOpen
            ? "border-red bg-red text-paper"
            : "border-transparent bg-transparent text-ink hover:bg-soft hover:text-red"
        }`}
        aria-label="设置"
        aria-expanded={settingsOpen}
      >
        <SettingsIcon />
        <span className="hidden sm:inline">设置</span>
      </button>
      {outlineOpen ? (
        <div
          role="dialog"
          aria-label="PDF 目录"
          className="absolute right-0 top-10 z-[90] max-h-[min(65vh,560px)] w-[min(320px,calc(100vw-24px))] overflow-y-auto overscroll-y-contain border border-rule bg-paper shadow-[4px_4px_0_rgba(139,26,26,.12)]"
        >
          <div className="sticky top-0 z-10 border-b border-rule bg-paper px-3 py-2 text-xs font-bold tracking-wide text-red">
            PDF 目录
          </div>
          <OutlineItems items={outlineItems} onSelect={(item) => void handleOutlineSelect(item)} />
        </div>
      ) : null}
      {settingsOpen && (
        <div className="absolute right-0 top-10 z-[90] w-[min(220px,calc(100vw-24px))] border border-rule bg-paper p-3 space-y-4 shadow-[4px_4px_0_rgba(139,26,26,.12)] sm:p-4">
          <div>
            <label className="block text-xs font-bold text-muted mb-2 tracking-wide">页面跳转</label>
            <div className="flex gap-2">
              <input type="number" value={jumpToPageNum} min={1} max={numPages || 1} className="h-8 w-16 text-sm text-center" onChange={(e) => setJumpToPageNum(Number(e.target.value))} />
              <button className="btn text-xs h-8" onClick={handlePageJump}>跳转</button>
            </div>
          </div>
          {config?.resolutionControl && (
            <div>
              <div className="mb-2 flex items-center justify-between text-xs font-bold tracking-wide">
                <label className="text-muted">清晰度</label>
                <span className="text-ink">{resolutionRate === 1 ? "标准" : resolutionRate === 3 ? "超清" : "高清"}</span>
              </div>
              <input
                type="range"
                min={1}
                max={3}
                value={resolutionRate}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setResolutionRate(next);
                  if (next === 1 || next === 2 || next === 3) {
                    try { window.localStorage.setItem(PDF_CLARITY_STORAGE_KEY, String(next)); } catch { /* ignore */ }
                  }
                }}
                className="reader-range w-full"
                style={{ "--reader-range-fill": `${(resolutionRate - 1) * 50}%` } as CSSProperties}
                aria-label="清晰度"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-bold text-muted mb-2 tracking-wide">页面缩放 ({Math.round(zoom * 100)}%)</label>
            <input
              type="range"
              min={1}
              max={3}
              step={0.25}
              value={zoom}
              onChange={(event) => setZoom(Number(event.target.value))}
              className="reader-range w-full"
              style={{ "--reader-range-fill": `${(zoom - 1) * 50}%` } as CSSProperties}
              aria-label="页面缩放"
            />
          </div>
        </div>
      )}
    </div>
  ) : null;

  const showInlineModeSwitcher = availableModes.length > 1 && !liftedToMobileHeader;
  const stackMobileToolbar = pickerKind === "year-seq";

  return (
    <div
      ref={containerRef}
      data-reader-scroll-container
      className={activeMode === "ebook" ? "flex h-full flex-col overflow-hidden bg-paper" : "h-full overflow-y-auto bg-paper"}
      style={{ scrollPaddingTop: READER_TOOLBAR_MAX_HEIGHT + PAGE_SCROLL_GAP }}
    >
      {/* SEO hidden heading */}
      <h1 className="hidden">{config?.label || name} - {id}</h1>

      <div className="sticky left-0 top-0 z-[80]" data-reader-controls>
      <Toolbar sticky className="flex-wrap gap-y-2 py-2.5 sm:flex-nowrap sm:py-3.5" data-reader-toolbar>
        <div className={`flex min-w-0 items-center gap-2 sm:gap-3 ${stackMobileToolbar ? "w-full sm:w-auto" : "shrink-0"}`}>
          {pickerKind === "group-issue" ? (
            <div ref={seqDropdownRef} className="relative flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2.5">
              <span className="hidden text-xs font-bold text-muted tracking-wide sm:inline sm:text-[13px]">期次</span>
              <button
                type="button"
                className="flex h-8 min-w-[120px] max-w-[240px] items-center justify-between gap-2 border border-rule bg-soft/60 px-2.5 text-left text-xs text-ink transition-colors hover:border-red hover:text-red sm:text-sm"
                aria-haspopup="listbox"
                aria-expanded={seqDropdownOpen}
                onClick={() => {
                  setPickerGroup(currentGroupItem?.groupLabel ?? issueGroups[0]?.groupLabel ?? "");
                  setSeqDropdownOpen((open) => !open);
                }}
              >
                <span className="truncate">{selectedGroupIssueText}</span>
                <svg
                  className={`h-3 w-3 shrink-0 transition-transform ${seqDropdownOpen ? "rotate-180" : ""}`}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              {seqDropdownOpen && (
                <div
                  ref={seqDropdownPanelRef}
                  className={`absolute left-0 top-full z-[90] mt-1 overscroll-y-contain border-2 border-red bg-paper shadow-[4px_4px_0_rgba(139,26,26,.14)] ${
                    issueGroups.length > 1 ? "grid w-[280px] grid-cols-[116px_1fr] sm:w-[320px]" : "w-[180px]"
                  }`}
                >
                  {issueGroups.length > 1 && (
                    <div ref={groupListboxRef} className="max-h-64 overflow-y-auto overscroll-y-contain border-r border-rule py-1" role="listbox" aria-label="分组">
                      {issueGroups.map((group) => {
                        const active = group.groupLabel === activePickerGroup;
                        return (
                          <button
                            key={group.groupLabel}
                            type="button"
                            role="option"
                            aria-selected={active}
                            data-group-option={group.groupLabel}
                            className={`block h-9 w-full truncate px-3 text-left text-xs transition-colors sm:text-sm ${
                              active ? "bg-red text-paper" : "text-ink hover:bg-red/10 hover:text-red"
                            }`}
                            onClick={() => setPickerGroup(group.groupLabel)}
                          >
                            {group.groupLabel}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <div ref={seqListboxRef} className="max-h-64 overflow-y-auto overscroll-y-contain py-1" role="listbox" aria-label="期次">
                    {activeGroupItems.map((item) => {
                      const selected = item.itemKey === rawId;
                      return (
                        <button
                          key={item.itemKey}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          data-issue-option={item.itemKey}
                          className={`block h-9 w-full truncate px-3 text-left text-xs transition-colors sm:text-sm ${
                            selected ? "bg-red text-paper" : "text-ink hover:bg-red/10 hover:text-red"
                          }`}
                          onClick={() => {
                            setSeqDropdownOpen(false);
                            navigate(archiveIssuePath(name, item.itemKey), { replace: true });
                          }}
                        >
                          {item.issueLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : pickerKind === "year-seq" ? (
            <>
              <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2.5">
                <span className="hidden shrink-0 text-xs font-bold text-muted tracking-wide sm:inline sm:text-[13px]">日期</span>
                <YearPicker
                  value={date}
                  onChange={(y) => {
                    const options = issueOptions.yearSeqMap?.[y];
                    if (!options?.length) return;
                    const firstSeq = options[0];
                    navigate(archiveIssuePath(name, `${y}${String(firstSeq).padStart(2, '0')}`), { replace: true });
                  }}
                  disabledYear={(year) => !issueOptions.yearSeqMap?.[year]?.length}
                  min={yearMin}
                  max={yearMax}
                  className="shrink-0"
                />
              </div>
              <div ref={seqDropdownRef} className="relative flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2.5">
                <span className="hidden text-xs font-bold text-muted tracking-wide sm:inline sm:text-[13px]">期数</span>
                <button
                  type="button"
                  className="flex h-8 min-w-[92px] items-center justify-between gap-3 border border-rule bg-soft/60 px-2.5 text-left text-xs text-ink transition-colors hover:border-red hover:text-red sm:min-w-[120px] sm:text-sm"
                  aria-haspopup="listbox"
                  aria-expanded={seqDropdownOpen}
                  onClick={() => setSeqDropdownOpen((open) => !open)}
                >
                  <span className="truncate">{selectedSeqText}</span>
                  <svg
                    className={`h-3 w-3 shrink-0 transition-transform ${seqDropdownOpen ? "rotate-180" : ""}`}
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    aria-hidden="true"
                  >
                    <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {seqDropdownOpen && (
                  <div ref={seqDropdownPanelRef} className="absolute left-0 top-full z-[90] mt-1 w-[160px] overscroll-y-contain border-2 border-red bg-paper shadow-[4px_4px_0_rgba(139,26,26,.14)] min-[390px]:left-auto min-[390px]:right-0">
                    <div ref={seqListboxRef} className="max-h-64 overflow-y-auto overscroll-y-contain py-1" role="listbox" aria-label="期数">
                      {issueOptions.error ? (
                        <button
                          type="button"
                          className="block h-9 w-full px-4 text-left text-sm text-red transition-colors hover:bg-red/10"
                          onClick={issueOptions.retry}
                        >
                          期数加载失败，点击重试
                        </button>
                      ) : null}
                      {issueOptions.loading && seqOptions.length === 0 ? (
                        <span className="block h-9 px-4 text-left text-sm leading-9 text-muted">正在加载期数…</span>
                      ) : null}
                      {seqOptions.map((option) => {
                        const selected = option === seq;
                        const label = config?.genSeqText?.(option) || `第${option}期`;
                        return (
                          <button
                            key={option}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            data-seq-option={option}
                            className={`block h-9 w-full px-4 text-left text-sm transition-colors ${
                              selected ? "bg-red text-paper" : "text-ink hover:bg-red/10 hover:text-red"
                            }`}
                            onClick={() => handleSeqChange(option)}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2.5">
              <span className="hidden shrink-0 text-xs font-bold text-muted tracking-wide sm:inline sm:text-[13px]">日期</span>
              <DatePicker
                value={date}
                onChange={(ds) => navigate(archiveIssuePath(name, ds), { replace: true })}
                disabledDate={disabledDate}
                shortcuts={newspaperDateShortcuts}
                unavailableLabel="暂无该期"
                className="shrink-0"
              />
            </div>
          )}
          {activeMode === "pdf" && numPages > 0 && (
            <span
              className={`hidden shrink-0 whitespace-nowrap text-[11px] text-muted min-[360px]:inline sm:text-xs ${stackMobileToolbar ? "ml-auto sm:ml-0" : ""}`}
              data-reader-page-status
              aria-label={`第 ${currentPage} 页，共 ${numPages} 页`}
            >
              {currentPage} / {numPages}
            </span>
          )}
        </div>
        {showInlineModeSwitcher || (activeMode === "pdf" && toolbarActions) || (activeMode === "text" && Boolean(routeId)) ? (
          <div
            className={`flex shrink-0 flex-wrap items-center gap-2 sm:ml-auto sm:w-auto sm:flex-nowrap sm:justify-end sm:gap-3 ${
              stackMobileToolbar
                ? (showInlineModeSwitcher ? "w-full justify-between" : "w-full justify-end")
                : "ml-auto justify-end"
            }`}
          >
            {showInlineModeSwitcher ? (
              <ReadingModeSwitcher
                modes={availableModes}
                activeMode={activeMode}
                onChange={switchReadingMode}
              />
            ) : null}
            {activeMode === "pdf" ? toolbarActions : null}
            {activeMode === "text" && routeId ? (
              <>
                {textIssue.articles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTextTocOpen((open) => !open)}
                    className={`inline-flex h-8 items-center gap-1.5 border px-2 text-xs font-bold transition-colors sm:px-2.5 sm:text-sm ${
                      textTocOpen
                        ? "border-red bg-red text-paper"
                        : "border-transparent bg-transparent text-ink hover:bg-soft hover:text-red"
                    }`}
                    aria-label={textTocOpen ? "收起本期篇目" : "展开本期篇目"}
                    aria-expanded={textTocOpen}
                    title={textTocOpen ? "收起本期篇目" : "展开本期篇目"}
                  >
                    <OutlineIcon />
                    <span>篇目</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleShare}
                  className="inline-flex h-8 items-center gap-1.5 border border-transparent bg-transparent px-1.5 text-sm font-bold text-ink transition-colors hover:bg-soft hover:text-red sm:px-2.5"
                  aria-label={shareCopied ? "已复制阅读链接" : "复制阅读链接"}
                  title={shareCopied ? "已复制阅读链接" : "复制阅读链接"}
                >
                  <ShareIcon />
                  <span className="hidden sm:inline">{shareCopied ? "已复制" : "分享"}</span>
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </Toolbar>

      {activeMode === "pdf" && searchActive && !searchResult && !routeError && !error ? (
        <div className="pointer-events-none absolute right-4 top-full mt-3 flex items-center gap-2 border border-rule bg-paper px-3 py-2 text-xs text-muted" role="status" aria-label="正在定位">
          <span className="h-1.5 w-1.5 bg-red animate-pulse motion-reduce:animate-none" aria-hidden="true" />
          正在定位…
        </div>
      ) : null}

      </div>

      {/* Content */}
      {!routeError && activeMode === "ebook" ? (
        <div className="min-h-0 flex-1" data-periodical-ebook-reader>
          {textIssue.loading ? (
            <ReadingLoadingState kind="periodical" status="正在加载本期电子书" fullscreen />
          ) : textIssue.error ? (
            <div className="px-4 py-4">
              <EmptyState title="本期电子书加载失败" description={textIssue.error} />
            </div>
          ) : ebookLoadedItem ? (
            <Suspense fallback={<ReadingLoadingState kind="periodical" status="正在加载阅读器" fullscreen />}>
              <EbookItemReader
                key={`${ebookLoadedItem.manifest.datasetId}:${ebookLoadedItem.item.itemKey}`}
                loaded={ebookLoadedItem}
                backHref={`/library/${encodeURIComponent(name)}`}
                embedded
                onStatusChange={handleEbookStatusChange}
              />
            </Suspense>
          ) : null}
        </div>
      ) : (
      <div className={activeMode === "text" ? "md:px-4 md:py-4" : "px-4 py-4"}>
        {routeError && <EmptyState title="阅读链接无效" description={routeError} />}
        {!routeError && activeMode === "pdf" && showInitialLoading && <ReadingLoadingState kind="periodical" status={initialLoadingText} fullscreen />}
        {!routeError && activeMode === "pdf" && error && (
          isAccessRestrictedError(error)
            ? <EmptyState title={ACCESS_RESTRICTED_COPY.title} description={ACCESS_RESTRICTED_COPY.description} />
            : <EmptyState title="没有当天文档或数据缺失" description={error} />
        )}
        {!routeError && activeMode === "pdf" && pdfDoc && (
          <div ref={pdfSelectionHostRef}>
            <PdfViewer
              document={pdfDoc}
              quality={config?.resolutionControl ? resolutionRate : undefined}
              zoomEnabled={zoomEnabled}
              zoom={zoom}
              onZoomChange={setZoom}
              onZoomEnabledChange={setZoomEnabled}
              initialPage={initialPage}
              scrollContainerRef={containerRef}
              onPageChange={handleVisiblePageChange}
              onPageRendered={handleInitialPageRendered}
              onPageError={handleInitialPageError}
              enableTextLayer={config.enableTextLayer ?? true}
              suppressPageLoading={showInitialLoading}
              searchTarget={searchActive && outlineSearchReady ? { page: searchPage, query: "", quote: searchText, ...(outlinePosition ? { outline: outlinePosition } : {}) } : undefined}
              highlightTarget={!searchActive ? outlineHighlight ?? undefined : undefined}
              onSearchResult={setSearchResult}
            />
            {(config.enableTextLayer ?? true) ? (
              <ReaderSelfSelection
                hostRef={pdfSelectionHostRef}
                contentSelector="[data-pdf-zoom-content]"
                scrollerRef={containerRef}
                resetKey={`${name}:${routeId}:${activeMode}:${Boolean(pdfDoc)}`}
                overlayZIndex={4}
                allowDesktopContextMenu
                correction={{
                  contentType: "periodical",
                  contentId: `${name}:${routeId}`,
                  contentTitle: `${config.label} ${formatArchiveIssueLabel(routeId, currentGroupItem)}`.trim(),
                  section: `第 ${currentPage} 页`,
                  screen: "archive_pdf",
                }}
              />
            ) : null}
          </div>
        )}
        {!routeError && activeMode === "text" && (
          <PeriodicalTextReader
            publicationLabel={config.label}
            issueLabel={formatArchiveIssueLabel(routeId, currentGroupItem)}
            manifest={textIssue.manifest}
            articles={textIssue.articles}
            pages={textIssue.pages}
            loading={textIssue.loading}
            error={textIssue.error}
            selectedArticleId={selectedArticleId}
            onSelectArticle={handleSelectTextArticle}
            loadArticle={textIssue.loadArticle}
            tocOpen={textTocOpen}
            onTocOpenChange={setTextTocOpen}
            isMobileViewport={isMobileViewport}
          />
        )}
      </div>
      )}

      {outlineJump ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-paper/80 px-6"
          role="status"
          aria-live="polite"
          data-outline-jump-loading
        >
          <div className="flex items-center gap-2.5 border border-rule bg-paper px-4 py-3">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-red border-t-transparent motion-reduce:animate-none" aria-hidden="true" />
            <span className="text-sm text-ink">{outlineJump.page === null ? "正在定位…" : `正在加载第 ${outlineJump.page} 页`}</span>
          </div>
        </div>
      ) : null}

      {/* Back to top */}
      {showBackTop && (
        <button
          className="fixed right-10 bottom-10 w-10 h-10 flex items-center justify-center border border-rule-dark bg-paper text-red hover:bg-red hover:text-cream transition-colors z-50 cursor-pointer"
          onClick={scrollToTop}
          aria-label="回到顶部"
        >
          <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 14V2m-5 5 5-5 5 5" /></svg>
        </button>
      )}
    </div>
  );
}
