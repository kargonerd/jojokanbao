import { Fragment, useState, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import axios from "axios";
import { analytics } from "@jojo/analytics";
import {
  ARCHIVE_EARLIEST_ISSUE_ID,
  ARCHIVE_PUBLICATION_BY_ID,
  ARCHIVE_PUBLICATION_NAMES,
  CONTENT_SEARCH_API,
  SEARCH_PERIOD_PRESETS,
  archiveMagazineIssueId,
  formatArchiveIssueLabel,
  getArchiveSearchPublications,
  isTimesNewsDataset,
  parseYearRangeLabel,
  searchResultQuote,
  searchResultTitle,
  supportsJojoDatasetSearch,
  toSearchApiDate,
  withSearchLocation,
  type ArchivePublicationName,
  type ArchivePublicationSummary,
  type JojoDatasetType,
  type SearchPeriodPreset,
} from "@jojo/content";
import { Button, Tag, Pagination, DateRangePicker, Select, type DateRangeValue } from "@jojo/ui";
import { getDesktopSearchTransport } from "../../hostBridge";
import { useAccountSessionStore } from "../../account/session";
import { getLatestRmrbAvailableDate } from "../dateAvailability";
import { archiveIssuePath } from "../../routes";
import { loadCatalog } from "../../rag/content";
import { useLibraryVisibility } from "../../library/preferencesStore";

type SearchContentType = "periodical" | "book";

interface SearchContentTypeOption {
  value: SearchContentType;
  label: string;
  sourceLabel: string;
  selectLabel: string;
  allLabel: string;
  supportsDate: boolean;
  supportsSort: boolean;
}

interface SearchDatasetOption {
  id: string;
  label: string;
}

interface SearchPeriodicalOption extends SearchDatasetOption {
  type: JojoDatasetType;
  yearRange?: readonly [number, number | null];
}

interface SearchResult {
  title: string;
  fullTitle?: string;
  content: string;
  preview?: string;
  date: string;
  page: number;
  type: string;
  datasetId: string;
  itemId: string;
  source: string;
  itemTitle: string;
  chapterId: string;
  articleId: string;
}

interface UnifiedSearchResult {
  title?: unknown;
  content?: unknown;
  date?: unknown;
  type?: unknown;
  datasetId?: unknown;
  itemId?: unknown;
  source?: unknown;
  metadata?: unknown;
  titleHighlights?: unknown;
  highlights?: unknown;
}

interface UnifiedSearchResponseBody {
  data?: {
    total?: number;
    results?: UnifiedSearchResult[];
  };
}

const SORT_OPTIONS = [
  { value: "", label: "默认排序" },
  { value: "match", label: "最佳匹配" },
  { value: "timeAsc", label: "时间升序" },
  { value: "timeDesc", label: "时间降序" },
] as const;

const PRE_ARCHIVE_PERIOD_PRESETS: readonly SearchPeriodPreset[] = [
  { value: "party-founding", label: "建党与早期", startDate: "19150101", endDate: "19270731" },
  { value: "agrarian-anti-japanese", label: "土地革命与抗战", startDate: "19270801", endDate: "19450902" },
];

const SEARCH_CONTENT_TYPES: readonly SearchContentTypeOption[] = [
  {
    value: "periodical",
    label: "报刊",
    sourceLabel: "报刊",
    selectLabel: "选择报刊",
    allLabel: "全部报刊",
    supportsDate: true,
    supportsSort: true,
  },
  {
    value: "book",
    label: "书籍",
    sourceLabel: "书目",
    selectLabel: "选择书籍",
    allLabel: "全部书籍",
    supportsDate: false,
    supportsSort: false,
  },
];

const SEARCH_CONTENT_TYPE_BY_ID = Object.fromEntries(
  SEARCH_CONTENT_TYPES.map((option) => [option.value, option]),
) as Record<SearchContentType, SearchContentTypeOption>;

const QUERY_QUOTE_CHARS = /["“”‘’「」『』]/g;
const QUERY_BOOLEAN_OPERATORS = new Set(["AND", "OR", "NOT"]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildKeywordHighlightPattern(keyword: string): RegExp | null {
  const normalized = keyword.trim().replace(QUERY_QUOTE_CHARS, '"');
  if (!normalized) return null;
  const terms: string[] = [];
  let pendingNot = false;
  let word = "";
  let index = 0;
  const flushWord = () => {
    if (!word) return;
    const value = word;
    word = "";
    const operator = value.toUpperCase();
    if (QUERY_BOOLEAN_OPERATORS.has(operator)) {
      if (operator === "NOT") pendingNot = true;
      return;
    }
    if (!pendingNot) terms.push(value);
    pendingNot = false;
  };
  while (index < normalized.length) {
    const char = normalized.charAt(index);
    if (char === '"') {
      flushWord();
      const closing = normalized.indexOf('"', index + 1);
      const end = closing === -1 ? normalized.length : closing;
      const phrase = normalized.slice(index + 1, end).trim();
      if (phrase) {
        if (!pendingNot) terms.push(phrase);
        pendingNot = false;
      }
      if (closing === -1) break;
      index = closing + 1;
    } else if (/\s/.test(char)) {
      flushWord();
      index += 1;
    } else {
      word += char;
      index += 1;
    }
  }
  flushWord();
  if (terms.length === 0) return null;
  const uniqueTerms = Array.from(new Set(terms)).sort((left, right) => right.length - left.length);
  return new RegExp(`(${uniqueTerms.map(escapeRegExp).join("|")})`, "gi");
}

function highlightNode(text: string, strong: boolean, key: string): ReactNode {
  return strong
    ? <strong key={key} className="search-highlight">{text}</strong>
    : <span key={key} className="search-highlight">{text}</span>;
}

function periodicalStartDate(yearRange?: readonly [number, number | null], id?: string): string {
  if (!yearRange || !Number.isFinite(yearRange[0])) return ARCHIVE_EARLIEST_ISSUE_ID;
  if (id === "rmrb" && yearRange[0] === 1946) return ARCHIVE_EARLIEST_ISSUE_ID;
  return `${String(yearRange[0]).padStart(4, "0")}0101`;
}

function resolveDateBounds(
  periodicalDatasets: readonly SearchPeriodicalOption[],
  selectedPeriodical: SearchPeriodicalOption | undefined,
  latestGlobalDate: string,
): { startDate: string; endDate: string } {
  const candidates = selectedPeriodical ? [selectedPeriodical] : periodicalDatasets;
  const starts = candidates
    .map((entry) => periodicalStartDate(entry.yearRange, entry.id))
    .filter(Boolean)
    .sort();
  const startDate = starts[0] ?? ARCHIVE_EARLIEST_ISSUE_ID;
  if (selectedPeriodical?.yearRange?.[1]) {
    const bound = `${String(selectedPeriodical.yearRange[1]).padStart(4, "0")}1231`;
    return { startDate, endDate: bound < latestGlobalDate ? bound : latestGlobalDate };
  }
  return { startDate, endDate: latestGlobalDate };
}

function renderHighlighted(value: string, replaceBreaks: boolean, strong: boolean, keywordPattern?: RegExp | null): ReactNode[] {
  let highlighted = false;
  return value.split(/(@highlight@|@\/highlight@|\n)/g).flatMap((part, index) => {
    if (part === "@highlight@") {
      highlighted = true;
      return [];
    }
    if (part === "@/highlight@") {
      highlighted = false;
      return [];
    }
    if (part === "\n" && replaceBreaks) return [<br key={`break-${index}`} />];
    if (!part) return [];
    if (highlighted) return [highlightNode(part, strong, `highlight-${index}`)];
    if (!keywordPattern) return [<Fragment key={`text-${index}`}>{part}</Fragment>];
    return part.split(keywordPattern).map((piece, pieceIndex) => {
      if (!piece) return null;
      if (pieceIndex % 2 === 1) return highlightNode(piece, strong, `text-${index}-match-${pieceIndex}`);
      return <Fragment key={`text-${index}-${pieceIndex}`}>{piece}</Fragment>;
    });
  });
}

function parsePage(value: string | null): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}

function normalizeSort(value: string | null): string {
  return SORT_OPTIONS.some((option) => option.value === value) ? value! : "";
}

function normalizeContentType(value: string | null): SearchContentType {
  return value === "book" ? "book" : "periodical";
}

function normalizeDatasetId(
  value: string | null,
  contentType: SearchContentType,
  periodicalDatasets?: readonly SearchPeriodicalOption[],
): string {
  const datasetId = (value || "").trim();
  if (!datasetId) return "";
  if (contentType === "book" || !periodicalDatasets) return datasetId;
  return periodicalDatasets.some((dataset) => dataset.id === datasetId) ? datasetId : "";
}

function convertUnifiedHighlight(value: string): string {
  return value.replaceAll("<mark>", "@highlight@").replaceAll("</mark>", "@/highlight@");
}

function normalizeUnifiedResult(result: UnifiedSearchResult): SearchResult {
  const metadata = result.metadata && typeof result.metadata === "object"
    ? result.metadata as Record<string, unknown>
    : {};
  const titleHighlights = Array.isArray(result.titleHighlights)
    ? result.titleHighlights.filter((value): value is string => typeof value === "string")
    : [];
  const contentHighlights = Array.isArray(result.highlights)
    ? result.highlights.filter((value): value is string => typeof value === "string")
    : [];
  const page = typeof metadata.page === "number" || typeof metadata.page === "string"
    ? Number(metadata.page)
    : 0;
  return {
    title: convertUnifiedHighlight(titleHighlights[0] ?? String(result.title ?? "")),
    fullTitle: String(result.title ?? ""),
    content: String(result.content ?? ""),
    preview: contentHighlights.length > 0
      ? convertUnifiedHighlight(contentHighlights.join("\n…\n"))
      : undefined,
    date: String(result.date ?? ""),
    page: Number.isSafeInteger(page) && page > 0 ? page : 0,
    type: String(result.type ?? ""),
    datasetId: String(result.datasetId ?? ""),
    itemId: String(result.itemId ?? ""),
    source: String(result.source ?? ""),
    itemTitle: String(metadata.itemTitle ?? ""),
    chapterId: String(metadata.chapterId ?? ""),
    articleId: String(metadata.articleId ?? ""),
  };
}

function buildSearchParams({
  keyword,
  page,
  sort,
  startDate,
  endDate,
  contentType,
  datasetId,
}: {
  keyword: string;
  page: number;
  sort: string;
  startDate: string;
  endDate: string;
  contentType?: SearchContentType;
  datasetId?: string;
}): URLSearchParams {
  const query = new URLSearchParams({ keyword: keyword.trim() });
  if (page > 1) query.set("page", String(page));
  if (sort && (!contentType || SEARCH_CONTENT_TYPE_BY_ID[contentType].supportsSort)) query.set("sort", sort);
  if (contentType === "book") query.set("type", "book");
  if (datasetId) query.set("dataset", datasetId);
  if (startDate && endDate && (!contentType || SEARCH_CONTENT_TYPE_BY_ID[contentType].supportsDate)) {
    query.set("startDate", startDate);
    query.set("endDate", endDate);
  }
  return query;
}

function findBookDataset(result: SearchResult, bookDatasets: readonly SearchDatasetOption[]): SearchDatasetOption | undefined {
  if (result.type !== "book") return undefined;
  // The search index may still use legacy book-* IDs while delivery uses slugs.
  return bookDatasets.find((dataset) => dataset.id === result.datasetId)
    || bookDatasets.find((dataset) => dataset.label === result.source);
}

function unifiedResultPath(result: SearchResult, bookDatasets: readonly SearchDatasetOption[]): string {
  if (result.type === "book" && result.datasetId && result.itemId) {
    const canonicalDatasetId = findBookDataset(result, bookDatasets)?.id
      || result.datasetId;
    const itemPrefix = `${result.datasetId}:`;
    const itemKey = result.itemId.startsWith(itemPrefix)
      ? result.itemId.slice(itemPrefix.length)
      : result.itemId;
    const chapter = result.chapterId ? `?chapter=${encodeURIComponent(result.chapterId)}` : "";
    return `/book/${encodeURIComponent(canonicalDatasetId)}/${encodeURIComponent(itemKey)}${chapter}`;
  }
  if (result.datasetId) {
    const isKnownMagazine = ARCHIVE_PUBLICATION_NAMES.includes(result.datasetId as ArchivePublicationName)
      && ARCHIVE_PUBLICATION_BY_ID[result.datasetId as ArchivePublicationName].type === "magazine";
    const issueId = isKnownMagazine || result.type === "magazine"
      ? (ARCHIVE_PUBLICATION_NAMES.includes(result.datasetId as ArchivePublicationName)
        ? archiveMagazineIssueId(result.datasetId as ArchivePublicationName, result.itemId)
        : (result.itemId.includes(":") ? result.itemId.slice(result.itemId.indexOf(":") + 1) : result.itemId))
      : (result.itemId.includes(":") ? result.itemId.slice(result.itemId.indexOf(":") + 1) : (result.itemId || result.date)).replace(/\D/g, "");
    if (issueId) {
      const articleQuery = result.articleId && result.page <= 0
        ? `?article=${encodeURIComponent(result.articleId)}`
        : "";
      const pageHash = result.page > 0 ? `#page-${result.page}` : "";
      return `${archiveIssuePath(result.datasetId, issueId)}${articleQuery}${pageHash}`;
    }
  }
  return "/library";
}

function resultKey(result: SearchResult): string {
  if (result.itemId) return `${result.type}:${result.itemId}${result.articleId ? `:${result.articleId}` : ""}`;
  return `${result.type}:${result.datasetId}:${result.date}:${result.page}:${result.title}`;
}

function resultSourceLabel(
  result: SearchResult,
  periodicalDatasets: readonly SearchPeriodicalOption[],
): string {
  if (result.type === "book") return result.itemTitle || result.source || "书籍";
  const dynamicMatch = periodicalDatasets.find((dataset) => dataset.id === result.datasetId);
  if (dynamicMatch) return dynamicMatch.label;
  if (result.datasetId in ARCHIVE_PUBLICATION_BY_ID) {
    return ARCHIVE_PUBLICATION_BY_ID[result.datasetId as ArchivePublicationName].title;
  }
  return result.source || result.datasetId || "报刊";
}

function resultIssueLabel(result: SearchResult): string {
  if (result.type === "book") return "";
  if (result.type !== "magazine") return result.date;
  if (result.itemTitle) return result.itemTitle;
  const issueId = ARCHIVE_PUBLICATION_NAMES.includes(result.datasetId as ArchivePublicationName)
    ? archiveMagazineIssueId(result.datasetId as ArchivePublicationName, result.itemId)
    : (result.itemId.includes(":") ? result.itemId.slice(result.itemId.indexOf(":") + 1) : result.itemId);
  return issueId ? formatArchiveIssueLabel(issueId) : "";
}

function toSearchPeriodicalOption(summary: ArchivePublicationSummary): SearchPeriodicalOption {
  const yearMatch = summary.years.match(/^(\d{4})(?:\D+(\d{4}))?/);
  const yearRange: readonly [number, number | null] | undefined = yearMatch
    ? [Number(yearMatch[1]), yearMatch[2] ? Number(yearMatch[2]) : null]
    : undefined;
  return {
    id: summary.id,
    label: summary.title,
    type: summary.type,
    ...(yearRange ? { yearRange } : {}),
  };
}

export function SearchPage({
  openResultsInNewTab = true,
}: {
  openResultsInNewTab?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [envPeriodicals] = useState<SearchPeriodicalOption[]>(() => (
    getArchiveSearchPublications(import.meta.env.VITE_ARCHIVE_SEARCH_DATASETS).map(toSearchPeriodicalOption)
  ));
  const [periodicalDatasets, setPeriodicalDatasets] = useState<SearchPeriodicalOption[]>(envPeriodicals);
  const paramsKey = params.toString();
  const requestedContentType = normalizeContentType(params.get("type"));
  const urlDataset = params.get("dataset");
  const requestedDatasetId = normalizeDatasetId(urlDataset, requestedContentType, periodicalDatasets);
  const normalizePeriodicalUrl = requestedContentType === "periodical"
    && urlDataset !== null
    && (requestedDatasetId === "" || requestedDatasetId !== urlDataset);
  const [term, setTerm] = useState(params.get("keyword") || "");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [expandedResultIds, setExpandedResultIds] = useState<ReadonlySet<string>>(() => new Set());
  const resultContentRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingHighlightScrollRef = useRef<string | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(parsePage(params.get("page")));
  const [sort, setSort] = useState(normalizeSort(params.get("sort")));
  const [startDate, setStartDate] = useState(params.get("startDate") || "");
  const [endDate, setEndDate] = useState(params.get("endDate") || "");
  const [contentType, setContentType] = useState<SearchContentType>(normalizeContentType(params.get("type")));
  const [datasetId, setDatasetId] = useState(requestedDatasetId);
  const [bookDatasets, setBookDatasets] = useState<SearchDatasetOption[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  const [bookCatalogError, setBookCatalogError] = useState(false);
  const [catalogRetryToken, setCatalogRetryToken] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [beforeSearch, setBeforeSearch] = useState(!params.get("keyword"));
  const [retryToken, setRetryToken] = useState(0);
  const accountInitialized = useAccountSessionStore((state) => state.initialized);
  const userId = useAccountSessionStore((state) => state.userId);
  const signedIn = Boolean(userId);
  const bookVisible = useLibraryVisibility(signedIn);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollToResultsRef = useRef(false);
  const requestIdRef = useRef(0);
  const pageSize = 10;
  const activeBookDatasetsKey = requestedContentType === "book" ? JSON.stringify(bookDatasets) : "";
  const activePeriodicalDatasetsKey = requestedContentType === "periodical" ? JSON.stringify(periodicalDatasets) : "";
  const activeBookCatalogError = requestedContentType === "book" && bookCatalogError;
  const keywordHighlightPattern = buildKeywordHighlightPattern((params.get("keyword") || "").trim());
  const globalLatestDate = getLatestRmrbAvailableDate();
  const selectedPeriodicalOption = contentType === "periodical" && datasetId
    ? periodicalDatasets.find((dataset) => dataset.id === datasetId)
    : undefined;
  const { startDate: scopeEarliestDate, endDate: scopeLatestDate } = resolveDateBounds(
    periodicalDatasets,
    selectedPeriodicalOption,
    globalLatestDate,
  );
  const disableUnavailableDate = (date: string) => date < scopeEarliestDate || date > scopeLatestDate;
  const scopedPeriodShortcuts = [...PRE_ARCHIVE_PERIOD_PRESETS, ...SEARCH_PERIOD_PRESETS]
    .map((period) => {
      const effectiveStart = period.value === "new-democratic" && scopeEarliestDate < ARCHIVE_EARLIEST_ISSUE_ID
        ? "19450903"
        : period.startDate;
      const effectiveEnd = period.endDate || scopeLatestDate;
      if (effectiveEnd < scopeEarliestDate || effectiveStart > scopeLatestDate) return null;
      const clampedStart = effectiveStart < scopeEarliestDate ? scopeEarliestDate : effectiveStart;
      const clampedEnd = effectiveEnd > scopeLatestDate ? scopeLatestDate : effectiveEnd;
      if (clampedEnd < clampedStart) return null;
      return {
        ...period,
        startDate: clampedStart,
        endDate: clampedEnd,
      };
    })
    .filter((period): period is NonNullable<typeof period> => Boolean(period));

  useEffect(() => {
    setBookCatalogError(false);
    if (!accountInitialized) {
      setBookDatasets([]);
      setCatalogReady(false);
      return;
    }
    let active = true;
    setCatalogReady(false);
    void loadCatalog()
      .then((catalog) => {
        if (!active) return;
        const catalogPeriodicals = catalog.datasets.filter(
          (dataset) => (dataset.type === "newspaper" || dataset.type === "magazine") && !isTimesNewsDataset(dataset),
        );
        const envPeriodicalIds = new Set(envPeriodicals.map((item) => item.id));
        const catalogPeriodicalIds = new Set(catalogPeriodicals.map((dataset) => dataset.datasetId));
        const resolvedPeriodicals = catalogPeriodicals.length > 0
          ? [
              ...catalogPeriodicals
                .filter((dataset) => (
                  dataset.publicationStatus !== "draft"
                  && bookVisible(dataset)
                  && (
                    supportsJojoDatasetSearch(dataset)
                    || (envPeriodicalIds.has(dataset.datasetId) && dataset.capabilities?.search !== false)
                  )
                ))
                .sort((left, right) => {
                  const weightDiff = (right.sortWeight ?? 0) - (left.sortWeight ?? 0);
                  return weightDiff !== 0 ? weightDiff : left.title.localeCompare(right.title, "zh-CN");
                })
                .map((dataset): SearchPeriodicalOption => ({
                  id: dataset.datasetId,
                  label: dataset.title,
                  type: dataset.type,
                  yearRange: dataset.yearRange ?? parseYearRangeLabel(dataset.yearsLabel),
                })),
              ...envPeriodicals.filter((item) => !catalogPeriodicalIds.has(item.id)),
            ]
          : envPeriodicals;
        setPeriodicalDatasets(resolvedPeriodicals.length > 0 ? resolvedPeriodicals : envPeriodicals);
        setBookDatasets(catalog.datasets
          .filter((dataset) => (
            (dataset.type === "book" || dataset.type === "book-series")
            && dataset.publicationStatus !== "draft"
            && bookVisible(dataset)
            && supportsJojoDatasetSearch(dataset)
          ))
          .map((dataset) => ({ id: dataset.datasetId, label: dataset.title }))
          .sort((left, right) => left.label.localeCompare(right.label, "zh-CN")));
      })
      .catch(() => {
        if (!active) return;
        setPeriodicalDatasets(envPeriodicals);
        setBookDatasets([]);
        setBookCatalogError(true);
      })
      .finally(() => {
        if (active) setCatalogReady(true);
      });
    return () => { active = false; };
  }, [accountInitialized, catalogRetryToken, signedIn, bookVisible, envPeriodicals]);

  useEffect(() => {
    const nextContentType = normalizeContentType(params.get("type"));
    const option = SEARCH_CONTENT_TYPE_BY_ID[nextContentType];
    setTerm((params.get("keyword") || "").trim());
    setPage(parsePage(params.get("page")));
    setSort(option.supportsSort ? normalizeSort(params.get("sort")) : "");
    setStartDate(option.supportsDate ? params.get("startDate") || "" : "");
    setEndDate(option.supportsDate ? params.get("endDate") || "" : "");
    setContentType(nextContentType);
    setDatasetId(requestedDatasetId);
  }, [paramsKey]);

  useEffect(() => {
    if (!catalogReady || !normalizePeriodicalUrl) return;
    setDatasetId(requestedDatasetId);
    const normalized = new URLSearchParams(params);
    if (requestedDatasetId) normalized.set("dataset", requestedDatasetId);
    else normalized.delete("dataset");
    setParams(normalized, { replace: true });
  }, [paramsKey, catalogReady, normalizePeriodicalUrl, requestedDatasetId, setParams]);

  useEffect(() => {
    if (catalogReady && normalizePeriodicalUrl) return;
    const keyword = (params.get("keyword") || "").trim();
    const nextPage = parsePage(params.get("page"));
    const nextContentType = normalizeContentType(params.get("type"));
    const contentTypeOption = SEARCH_CONTENT_TYPE_BY_ID[nextContentType];
    const nextSort = contentTypeOption.supportsSort ? normalizeSort(params.get("sort")) : "";
    const nextDatasetId = requestedDatasetId;
    const supportsDate = contentTypeOption.supportsDate;
    const nextStartDate = supportsDate ? params.get("startDate") || "" : "";
    const nextEndDate = supportsDate ? params.get("endDate") || "" : "";

    if (!keyword) {
      requestIdRef.current += 1;
      setBeforeSearch(true);
      setResults(null);
      setTotal(0);
      setError(null);
      setLoading(false);
      return;
    }

    if (activeBookCatalogError) {
      requestIdRef.current += 1;
      setBeforeSearch(false);
      setResults(null);
      setTotal(0);
      setError(null);
      setLoading(false);
      return;
    }

    if (!catalogReady) {
      setBeforeSearch(false);
      setLoading(true);
      setError(null);
      return;
    }

    if (nextContentType === "book" && (
      bookDatasets.length === 0 || (nextDatasetId && !bookDatasets.some((dataset) => dataset.id === nextDatasetId))
    )) {
      requestIdRef.current += 1;
      setBeforeSearch(false);
      setResults([]);
      setTotal(0);
      setError(null);
      setLoading(false);
      return;
    }

    if (nextContentType === "periodical" && periodicalDatasets.length === 0) {
      requestIdRef.current += 1;
      setBeforeSearch(false);
      setResults([]);
      setTotal(0);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const requestId = ++requestIdRef.current;
    const searchStarted = Date.now();
    const searchProperties = { content_type: nextContentType, page: nextPage };
    analytics.track("search_started", searchProperties);
    setBeforeSearch(false);
    setLoading(true);
    setError(null);

    const scopedPeriodicals = nextDatasetId && nextContentType === "periodical"
      ? periodicalDatasets.filter((dataset) => dataset.id === nextDatasetId)
      : periodicalDatasets;
    const selectedBook = nextDatasetId && nextContentType === "book"
      ? bookDatasets.find((dataset) => dataset.id === nextDatasetId)
      : undefined;
    const scopedBookDatasets = selectedBook ? [selectedBook] : bookDatasets;
    const requestBody = {
      query: keyword,
      page: nextPage,
      size: pageSize,
      ...(nextContentType === "book"
        ? {
            ...(selectedBook ? { sources: [selectedBook.label] } : {}),
            types: ["book"],
          }
        : {
            datasetIds: scopedPeriodicals.map((dataset) => dataset.id),
            types: [...new Set(scopedPeriodicals.map((dataset) => dataset.type))],
          }),
      ...(nextSort ? { sort: nextSort } : {}),
      ...(nextStartDate && nextEndDate
        ? {
            startDate: toSearchApiDate(nextStartDate),
            endDate: toSearchApiDate(nextEndDate),
          }
        : {}),
    };
    // Vite forwards local searches so development ports do not depend on the
    // public search service's browser-origin allowlist. Packaged desktop builds
    // go one step further and relay through the Electron main process: their
    // renderer loads from file://, so the page origin is "null" and never
    // matches that allowlist in the first place.
    const desktopSearch = getDesktopSearchTransport();
    const request: Promise<{ data: UnifiedSearchResponseBody }> = desktopSearch
      ? desktopSearch(requestBody).then((result) => {
          if (!result.ok || !result.data) throw new Error(result.error ?? "Desktop search failed");
          return { data: result.data as UnifiedSearchResponseBody };
        })
      : axios.post<UnifiedSearchResponseBody>(
          import.meta.env.DEV ? "/search-api/content/search" : CONTENT_SEARCH_API,
          requestBody,
          { signal: controller.signal },
        );

    void request
      .then((response) => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) return;
        const data = response.data?.data;
        if (!data || !Array.isArray(data.results) || !Number.isFinite(data.total)) {
          throw new Error("Search API returned an invalid response");
        }
        const normalizedResults: SearchResult[] = data.results.map(normalizeUnifiedResult);
        setExpandedResultIds(new Set());
        setResults(nextContentType === "book"
          ? normalizedResults.filter((result) => findBookDataset(result, scopedBookDatasets))
          : normalizedResults);
        analytics.track("search_completed", { ...searchProperties, result_count: Math.max(0, Number(data.total)), duration_ms: Date.now() - searchStarted });
        setTotal(Math.max(0, Number(data.total)));
      })
      .catch(() => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) return;
        analytics.track("search_failed", { ...searchProperties, duration_ms: Date.now() - searchStarted });
        setResults(null);
        setTotal(0);
        setError("搜索失败，请检查网络后重试。");
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === requestIdRef.current) setLoading(false);
      });

    return () => controller.abort();
  }, [activeBookDatasetsKey, activePeriodicalDatasetsKey, activeBookCatalogError, catalogReady, normalizePeriodicalUrl, paramsKey, requestedDatasetId, retryToken]);

  useLayoutEffect(() => {
    if (loading || !scrollToResultsRef.current) return;
    scrollToResultsRef.current = false;
    // Wait for the new result layout. Removing the pagination during loading
    // can interrupt an in-flight smooth scroll in Firefox and WebKit.
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "instant" });
  }, [loading, results]);

  useLayoutEffect(() => {
    const key = pendingHighlightScrollRef.current;
    if (!key) return;
    pendingHighlightScrollRef.current = null;
    const highlight = resultContentRefs.current.get(key)?.querySelector<HTMLElement>(".search-highlight");
    highlight?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [expandedResultIds]);

  function toggleResultExpanded(key: string) {
    const willExpand = !expandedResultIds.has(key);
    pendingHighlightScrollRef.current = willExpand ? key : null;
    setExpandedResultIds((previous) => {
      const next = new Set(previous);
      if (willExpand) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function handleSearch() {
    const keyword = term.trim();
    if (!keyword) return;
    setPage(1);
    const query = buildSearchParams({
      keyword,
      page: 1,
      sort,
      startDate,
      endDate,
      contentType, datasetId,
    });
    if (query.toString() === paramsKey) setRetryToken((value) => value + 1);
    else setParams(query);
  }

  function handlePageChange(p: number) {
    scrollToResultsRef.current = true;
    setPage(p);
    setParams(buildSearchParams({
      keyword: term,
      page: p,
      sort,
      startDate,
      endDate,
      contentType, datasetId,
    }));
  }

  function handleSortChange(nextSort: string) {
    setSort(nextSort);
    setPage(1);
    setParams(buildSearchParams({
      keyword: term,
      page: 1,
      sort: nextSort,
      startDate,
      endDate,
      contentType, datasetId,
    }));
  }

  function handleDateRangeChange(nextRange: DateRangeValue) {
    setStartDate(nextRange.startDate);
    setEndDate(nextRange.endDate);
    setPage(1);
    setParams(buildSearchParams({
      keyword: term,
      page: 1,
      sort,
      ...nextRange,
      contentType, datasetId,
    }));
  }

  function handleContentTypeChange(nextContentType: SearchContentType) {
    if (nextContentType === contentType) return;
    setContentType(nextContentType);
    setDatasetId("");
    setPage(1);
    const nextContentTypeOption = SEARCH_CONTENT_TYPE_BY_ID[nextContentType];
    const supportsDate = nextContentTypeOption.supportsDate;
    const nextSort = nextContentTypeOption.supportsSort ? sort : "";
    setSort(nextSort);
    if (!supportsDate) {
      setStartDate("");
      setEndDate("");
    }
    if (beforeSearch) return;
    setParams(buildSearchParams({
      keyword: term,
      page: 1,
      sort: nextSort,
      startDate: supportsDate ? startDate : "",
      endDate: supportsDate ? endDate : "",
      contentType: nextContentType,
      datasetId: "",
    }));
  }

  function handleDatasetChange(nextDatasetId: string) {
    setDatasetId(nextDatasetId);
    setPage(1);
    setParams(buildSearchParams({
      keyword: term,
      page: 1,
      sort,
      startDate,
      endDate,
      contentType,
      datasetId: nextDatasetId,
    }));
  }

  const contentTypeOption = SEARCH_CONTENT_TYPE_BY_ID[contentType];
  const datasetSelectOptions = [
    { value: "", label: contentTypeOption.allLabel },
    ...(contentType === "periodical"
      ? periodicalDatasets.map((publication) => ({ value: publication.id, label: publication.label }))
      : bookDatasets.map((option) => ({ value: option.id, label: option.label }))),
  ];
  const searchPlaceholder = `检索${contentTypeOption.label}正文`;
  const catalogUnavailable = contentType === "book" && bookCatalogError;
  const catalogFailure = catalogUnavailable && (
    <div role="alert" className="my-4 border border-red/40 px-4 py-5 text-center">
      <p className="mb-3 text-sm font-bold text-red">书籍目录加载失败，请检查网络后重试。</p>
      <Button onClick={() => setCatalogRetryToken((value) => value + 1)}>重新加载目录</Button>
    </div>
  );
  const searchScopeSelector = (
    <div className="search-scope">
      <h1 className="search-scope-title">全文检索</h1>
      <div className="search-scope-tabs" role="tablist" aria-label="检索对象">
        {SEARCH_CONTENT_TYPES.map((option) => {
          const selected = option.value === contentType;
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={selected}
              className="search-scope-tab"
              onClick={() => handleContentTypeChange(option.value)}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      ref={scrollContainerRef}
      data-search-scroll-container
      className="h-full overflow-y-auto text-ink app-search-page"
    >

      {/* Centered search */}
      {beforeSearch && (
        <div className="search-entry">
          <div className="search-entry-content">
            {searchScopeSelector}
            <div className="app-search-box search-query">
              <input ref={inputRef} value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSearch()} aria-label="全文检索关键词" placeholder={searchPlaceholder} className="h-10 min-w-0 flex-1 border-0 bg-transparent p-0 text-base focus:border-0 focus:shadow-none" />
              <Button onClick={handleSearch}>搜索</Button>
            </div>
            {catalogFailure}
            {contentType === "book" && !catalogReady && !bookCatalogError && (
              <p role="status" className="mt-4 text-sm text-muted">正在加载书籍目录…</p>
            )}
          </div>
        </div>
      )}

      {/* Results */}
      {!beforeSearch && (
        <div className="max-w-[960px] mx-auto px-6 pb-12 search-results">
          {searchScopeSelector}
          <div className="app-search-box search-query">
            <input ref={inputRef} value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleSearch()} aria-label="全文检索关键词" placeholder={searchPlaceholder} className="min-w-0 flex-1 h-10 text-sm" />
            <Button onClick={handleSearch}>搜索</Button>
          </div>

          {/* Filters */}
          <section className="mb-6 border-y border-rule bg-paper" aria-label="搜索筛选">
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Select
                ariaLabel={contentTypeOption.selectLabel}
                value={datasetId}
                options={datasetSelectOptions}
                onChange={handleDatasetChange}
                prefix={contentTypeOption.sourceLabel}
                searchable={contentType === "book"}
                searchPlaceholder="搜索书名"
                emptyText="未找到相关书籍"
                className="w-full min-w-0 sm:w-[240px]"
              />
              {contentTypeOption.supportsDate && (
                <DateRangePicker
                  startDate={startDate}
                  endDate={endDate}
                  onChange={handleDateRangeChange}
                  disabledStartDate={disableUnavailableDate}
                  disabledEndDate={disableUnavailableDate}
                  editable
                  shortcutLabel="常用时期"
                  shortcuts={scopedPeriodShortcuts}
                  widthClassName="w-full sm:w-[250px]"
                />
              )}
              {contentTypeOption.supportsSort && (
                <Select
                  ariaLabel="排序"
                  value={sort}
                  options={SORT_OPTIONS}
                  onChange={handleSortChange}
                  className="w-[150px]"
                />
              )}
            </div>
            {contentType === "periodical" && datasetId === "hq" && (
              <p className="px-4 pb-3 text-xs text-muted">《红旗》按卷期年份筛选（1958–1976 年已收录篇目）。</p>
            )}
          </section>

          {catalogFailure}

          {loading && !catalogUnavailable && (
            <p role="status" className="mb-4 border-l-2 border-red px-4 py-3 text-sm font-bold text-red">
              {results?.length ? "搜索中，暂时保留上次结果…" : "搜索中…"}
            </p>
          )}

          {error && (
            <div role="alert" className="border border-red/40 px-4 py-5 text-center">
              <p className="mb-3 text-sm font-bold text-red">{error}</p>
              <Button onClick={() => setRetryToken((value) => value + 1)}>重试</Button>
            </div>
          )}

          {results && !error && !catalogUnavailable && (
            <section aria-label="搜索结果" aria-busy={loading}>
              {results.length === 0 ? (
                !loading && <div className="py-20 text-center"><p className="text-muted font-bold">没有找到相关结果</p></div>
              ) : (
                <ol className="list-none m-0 p-0">
                  {results.map((r, i) => {
                    const key = resultKey(r);
                    const expanded = expandedResultIds.has(key);
                    const issueLabel = resultIssueLabel(r);
                    return (
                    <li key={i} className="py-5 border-t border-rule first:border-rule-dark">
                      <Link
                        to={withSearchLocation(unifiedResultPath(r, bookDatasets), {
                          query: params.get("keyword") || "",
                          title: r.type === "book" ? undefined : searchResultTitle(r.fullTitle ?? r.title),
                          quote: r.type === "book" ? searchResultQuote(r.preview || r.content, params.get("keyword") || "") : undefined,
                          page: r.type === "book" ? undefined : r.page,
                          returnTo: `${location.pathname}${location.search}`,
                        })}
                        target={openResultsInNewTab ? "_blank" : undefined}
                        rel={openResultsInNewTab ? "noreferrer" : undefined}
                      >
                        <h3 className="text-xl font-bold text-ink tracking-wide m-0 hover:text-red transition-colors">
                          {renderHighlighted(r.title, false, true)}
                        </h3>
                      </Link>
                      <div className="flex gap-1.5 py-2">
                        <Tag>{resultSourceLabel(r, periodicalDatasets)}</Tag>
                        {r.type === "book" && r.source && r.source !== resultSourceLabel(r, periodicalDatasets) && <Tag>{r.source}</Tag>}
                        {issueLabel && <Tag>{issueLabel}</Tag>}
                        {r.type !== "book" && r.page > 0 && <Tag>{r.type === "magazine" ? `第 ${r.page} 页` : `第${r.page}版`}</Tag>}
                      </div>
                      <div
                        ref={(node) => {
                          if (node) resultContentRefs.current.set(key, node);
                          else resultContentRefs.current.delete(key);
                        }}
                        className={`text-sm leading-7 text-ink/80 ${expanded ? "" : "line-clamp-3"}`}
                      >
                        {renderHighlighted(
                          !expanded && r.preview ? r.preview : r.content,
                          true,
                          false,
                          !expanded && r.preview ? null : keywordHighlightPattern,
                        )}
                      </div>
                      <button
                        className="mt-1 text-xs font-bold text-red border-0 bg-transparent p-0 hover:text-red-dark cursor-pointer"
                        onClick={() => toggleResultExpanded(key)}
                      >
                        {expanded ? "收起" : "显示全部"}
                      </button>
                    </li>
                    );
                  })}
                </ol>
              )}
              {!loading && (
                <Pagination current={page} total={Math.ceil(total / pageSize)} onChange={handlePageChange} />
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
