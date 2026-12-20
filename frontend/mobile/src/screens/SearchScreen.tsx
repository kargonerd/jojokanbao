import {
  ARCHIVE_PUBLICATION_BY_ID,
  ARCHIVE_PUBLICATION_NAMES,
  archiveMagazineIssueId,
  formatArchiveIssueLabel,
  isLibrarySourceEnabled,
  searchResultTitle,
  supportsJojoDatasetSearch,
  toSearchApiDate,
  type ArchivePublicationName,
} from "@jojo/content";
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { analytics } from "@jojo/analytics";
import { memo, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenHeader } from "../components/ScreenHeader";
import { EMPTY_SEARCH_DATE_RANGE, SearchDateFilter, type SearchDateRange } from "../components/SearchDateFilter";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { impactHaptic } from "../lib/haptics";
import { REMOVE_CLIPPED_SUBVIEWS } from "../lib/nativePerformance";
import { loadMobileBooks, type MobileBook } from "../lib/books";
import { loadMobilePeriodicals, type MobilePeriodical } from "../lib/periodicals";
import { searchArchive, searchBooks, type ArchiveSearchResult, type BookSearchResult } from "../lib/search";
import type { RootStackParamList } from "../navigation/types";
import { useMobileStore } from "../store/mobileStore";
import { mobileTheme, type MobileTheme } from "../theme/tokens";

const PAGE_SIZE = 10;

type SearchScope = "periodical" | "book";
type SearchListItem = ArchiveSearchResult | BookSearchResult;

const SEARCH_SCOPES: readonly { value: SearchScope; label: string }[] = [
  { value: "periodical", label: "报刊" },
  { value: "book", label: "书籍" },
];

function isBookResult(item: SearchListItem): item is BookSearchResult {
  return "chapterId" in item;
}

function isPeriodicalResult(item: SearchListItem): item is ArchiveSearchResult {
  return !isBookResult(item);
}

// Load-more appends pages while the index keeps changing, so hits that shift
// across page boundaries must not show up twice.
function periodicalKey(item: ArchiveSearchResult) {
  return item.documentId || `${item.datasetId}:${item.itemId || item.date}:${item.page}:${item.title}`;
}

function bookKey(item: BookSearchResult) {
  return `${item.datasetId}:${item.itemId}:${item.chapterId}`;
}

function appendPage<T>(previous: T[], batch: T[], key: (item: T) => string): T[] {
  if (batch.length === 0) return previous;
  const seen = new Set(previous.map(key));
  return [...previous, ...batch.filter((item) => !seen.has(key(item)))];
}

interface PageBatch {
  batch: SearchListItem[];
  total: number;
  reachedEnd: boolean;
}

// Results carry their own dataset id, so a periodical added to the content
// index renders under its real name without another client change.
function publicationOf(datasetId: string, periodicals?: readonly MobilePeriodical[]) {
  const dynamicMatch = periodicals?.find((item) => item.datasetId === datasetId || item.id === datasetId);
  if (dynamicMatch) {
    return {
      id: dynamicMatch.datasetId,
      title: dynamicMatch.title,
      type: dynamicMatch.type,
      isLegacy: ARCHIVE_PUBLICATION_NAMES.includes(datasetId as ArchivePublicationName),
    };
  }
  if (ARCHIVE_PUBLICATION_NAMES.includes(datasetId as ArchivePublicationName)) {
    const known = ARCHIVE_PUBLICATION_BY_ID[datasetId as ArchivePublicationName];
    return {
      id: datasetId,
      title: known.title,
      type: known.type,
      isLegacy: true,
    };
  }
  return {
    id: datasetId || "rmrb",
    title: datasetId || ARCHIVE_PUBLICATION_BY_ID.rmrb.title,
    type: "newspaper" as const,
    isLegacy: false,
  };
}

const SearchResultRow = memo(function SearchResultRow({
  item,
  index,
  theme,
  periodicals,
  expanded,
  onToggleExpanded,
  onOpenIssue,
}: {
  item: ArchiveSearchResult;
  index: number;
  theme: MobileTheme;
  periodicals?: readonly MobilePeriodical[];
  expanded: boolean;
  onToggleExpanded: () => void;
  onOpenIssue: (publication: string, issueId: string, publicationTitle?: string) => void;
}) {
  const publication = publicationOf(item.datasetId, periodicals);
  const dynamicMeta = periodicals?.find((entry) => entry.datasetId === item.datasetId || entry.id === item.datasetId);
  const hasPdf = dynamicMeta?.capabilities?.pdf !== false;
  const openActionLabel = hasPdf ? "查看原版 PDF" : "阅读原文";
  const magazine = item.type === "magazine" || publication.type === "magazine";
  const issueId = magazine && publication.isLegacy
    ? archiveMagazineIssueId(publication.id as ArchivePublicationName, item.itemId)
    : magazine
      ? (item.itemId.includes(":") ? item.itemId.slice(item.itemId.indexOf(":") + 1) : item.itemId)
      : item.date.replaceAll("-", "");
  const issueLabel = magazine
    ? item.itemTitle || (issueId ? formatArchiveIssueLabel(issueId) : "")
    : item.date;
  const onPress = issueId
    ? () => onOpenIssue(publication.id, issueId, publication.isLegacy ? undefined : publication.title)
    : undefined;

  return (
    <View style={[styles.result, { borderBottomColor: theme.rule }]}>
      <Text style={[styles.resultIndex, { color: theme.red, borderBottomColor: theme.red, fontFamily: theme.sans }]}>
        {String(index + 1).padStart(2, "0")}
      </Text>
      <View style={styles.resultCopy}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${openActionLabel}：${item.title || "未命名文章"}`} disabled={!onPress} onPress={onPress}>
          <Text style={[styles.resultTitle, { color: theme.ink, fontFamily: theme.serif }]}>{item.title || "未命名文章"}</Text>
        </Pressable>
        <View style={styles.tags}>
          <Text style={[styles.tag, { color: theme.red, borderColor: theme.rule, fontFamily: theme.sans }]}>{publication.title}</Text>
          {issueLabel ? <Text style={[styles.tag, { color: theme.muted, borderColor: theme.rule, fontFamily: theme.sans }]}>{issueLabel}</Text> : null}
          {item.page > 0 ? <Text style={[styles.tag, { color: theme.muted, borderColor: theme.rule, fontFamily: theme.sans }]}>{`第 ${item.page} ${magazine ? "页" : "版"}`}</Text> : null}
        </View>
        <Text
          selectable={expanded}
          style={[styles.resultText, { color: expanded ? theme.ink : theme.muted, fontFamily: theme.serif }]}
          numberOfLines={expanded ? undefined : 3}
        >{item.content.trim() ? item.content : onPress ? (hasPdf ? "暂无文字内容，可查看原版 PDF。" : "暂无文字摘录，可打开原文阅读。") : "暂无文字内容。"}</Text>
        <View style={styles.resultActions}>
          {item.content.trim() ? (
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={onToggleExpanded} style={styles.resultAction}>
              <Text style={[styles.resultActionText, { color: theme.red, fontFamily: theme.sans }]}>{expanded ? "收起全文" : "显示全文"}</Text>
            </Pressable>
          ) : null}
          {onPress ? (
            <Pressable accessibilityRole="button" onPress={onPress} style={styles.resultAction}>
              <Text style={[styles.resultActionText, { color: theme.red, fontFamily: theme.sans }]}>{openActionLabel}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

const BookResultRow = memo(function BookResultRow({
  item,
  index,
  theme,
  onPress,
}: {
  item: BookSearchResult;
  index: number;
  theme: MobileTheme;
  onPress: () => void;
}) {
  return (
    <View style={[styles.result, { borderBottomColor: theme.rule }]}>
      <Text style={[styles.resultIndex, { color: theme.red, borderBottomColor: theme.red, fontFamily: theme.sans }]}>
        {String(index + 1).padStart(2, "0")}
      </Text>
      <View style={styles.resultCopy}>
        <Pressable accessibilityRole="button" accessibilityLabel={`阅读书籍章节：${item.title || "未命名章节"}`} onPress={onPress}>
          <Text style={[styles.resultTitle, { color: theme.ink, fontFamily: theme.serif }]}>{item.title || "未命名章节"}</Text>
        </Pressable>
        <View style={styles.tags}>
          <Text style={[styles.tag, { color: theme.red, borderColor: theme.rule, fontFamily: theme.sans }]}>{item.source || "书籍"}</Text>
          {item.itemTitle && item.itemTitle !== item.title ? (
            <Text style={[styles.tag, { color: theme.muted, borderColor: theme.rule, fontFamily: theme.sans }]}>{item.itemTitle}</Text>
          ) : null}
        </View>
        <Text
          style={[styles.resultText, { color: theme.muted, fontFamily: theme.serif }]}
          numberOfLines={3}
        >{item.snippet.trim() ? item.snippet : "暂无文字摘录，可打开本章阅读。"}</Text>
        <View style={styles.resultActions}>
          <Pressable accessibilityRole="button" onPress={onPress} style={styles.resultAction}>
            <Text style={[styles.resultActionText, { color: theme.red, fontFamily: theme.sans }]}>阅读本章</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

export function SearchScreen() {
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const hapticsEnabled = useMobileStore((state) => state.hapticsEnabled);
  const librarySources = useMobileStore((state) => state.librarySources);
  const theme = mobileTheme;
  const [scope, setScope] = useState<SearchScope>("periodical");
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [dateRange, setDateRange] = useState<SearchDateRange>(EMPTY_SEARCH_DATE_RANGE);
  const [results, setResults] = useState<ArchiveSearchResult[]>([]);
  const [periodicals, setPeriodicals] = useState<MobilePeriodical[]>([]);
  const [bookResults, setBookResults] = useState<BookSearchResult[]>([]);
  const [visibleBooks, setVisibleBooks] = useState<MobileBook[]>([]);
  const [booksReady, setBooksReady] = useState(false);
  const [expandedResults, setExpandedResults] = useState<Set<number>>(() => new Set());
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);
  const listRef = useRef<FlatList<SearchListItem>>(null);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  // Search requests read the range from this ref so a filter change can kick
  // off the reload before the next render commits the new state.
  const dateRangeRef = useRef(dateRange);
  dateRangeRef.current = dateRange;
  const booksRef = useRef(visibleBooks);
  booksRef.current = visibleBooks;
  const periodicalsRef = useRef(periodicals);
  periodicalsRef.current = periodicals;

  useEffect(() => {
    let active = true;
    void loadMobilePeriodicals()
      .then((items) => { if (active) setPeriodicals(items); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  // Book search needs the delivery catalog for its source filter and for
  // resolving each result's canonical dataset; it stays lazy until needed.
  useEffect(() => {
    if (scope !== "book" || booksReady) return;
    let active = true;
    loadMobileBooks()
      .then((books) => {
        if (!active) return;
        setVisibleBooks(books.filter((book) => isLibrarySourceEnabled(book.librarySource, librarySources)));
      })
      .catch(() => { if (active) setVisibleBooks([]); })
      .finally(() => { if (active) setBooksReady(true); });
    return () => { active = false; };
  }, [scope, booksReady, librarySources]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  async function fetchPeriodicalPage(keyword: string, nextPage: number, signal: AbortSignal): Promise<PageBatch> {
    const { startDate, endDate } = dateRangeRef.current;
    const searchable = periodicalsRef.current.filter((entry) => supportsJojoDatasetSearch(entry));
    const response = await searchArchive({
      keyword,
      page: nextPage,
      size: PAGE_SIZE,
      signal,
      ...(searchable.length > 0
        ? {
          datasetIds: searchable.map((entry) => entry.datasetId),
          types: [...new Set(searchable.map((entry) => entry.type))],
        }
        : {}),
      ...(startDate && endDate ? { startDate: toSearchApiDate(startDate), endDate: toSearchApiDate(endDate) } : {}),
    });
    return { batch: response.results, total: response.total, reachedEnd: response.results.length < PAGE_SIZE };
  }

  async function fetchBookPage(keyword: string, nextPage: number, signal: AbortSignal): Promise<PageBatch> {
    const books = booksRef.current;
    if (books.length === 0) return { batch: [], total: 0, reachedEnd: true };
    const response = await searchBooks({
      keyword, page: nextPage, size: PAGE_SIZE, sources: books.map((book) => book.title), signal,
    });
    // A result without a resolvable catalog book is one the reader cannot open.
    const openable = response.results.filter((item) => resolveBookDataset(item) !== undefined);
    return {
      batch: openable,
      total: Math.max(response.total, openable.length),
      // End-of-list follows the raw server page, not the openable subset.
      reachedEnd: response.results.length < PAGE_SIZE,
    };
  }

  function resolveBookDataset(item: BookSearchResult): MobileBook | undefined {
    const books = booksRef.current;
    // The search index may still use legacy book-* IDs while delivery uses slugs.
    return books.find((book) => book.datasetId === item.datasetId)
      ?? books.find((book) => book.title === item.source);
  }

  function openBookResult(item: BookSearchResult) {
    const book = resolveBookDataset(item);
    if (!book) return;
    const prefix = `${item.datasetId}:`;
    const itemKey = item.itemId.startsWith(prefix) ? item.itemId.slice(prefix.length) : item.itemId;
    navigation.navigate("BookReader", {
      datasetId: book.datasetId,
      itemKey,
      title: item.itemTitle || item.title || book.title,
      bookTitle: book.title,
      initialChapterId: item.chapterId || undefined,
      initialText: submittedQuery || undefined,
    });
  }

  async function submit(nextPage = 1, keywordOverride?: string) {
    const keyword = (keywordOverride ?? (nextPage === 1 ? query : submittedQuery)).trim();
    if (!keyword) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const activeScope = scopeRef.current;
    // Pages beyond the first extend the current result list instead of
    // replacing it, so readers reach later results by simply scrolling.
    const appending = nextPage > 1 && submittedQuery === keyword;
    const searchStarted = Date.now();
    const searchProperties = { content_type: activeScope, page: nextPage };
    analytics.track("search_started", searchProperties);
    if (appending) {
      setLoadingMore(true);
      setLoadMoreError(false);
    } else {
      setLoading(true);
      setError("");
    }
    void impactHaptic(hapticsEnabled);
    try {
      const response = activeScope === "book"
        ? await fetchBookPage(keyword, nextPage, controller.signal)
        : await fetchPeriodicalPage(keyword, nextPage, controller.signal);
      if (controller.signal.aborted) return;
      if (appending) {
        if (activeScope === "book") setBookResults((previous) => appendPage(previous, response.batch.filter(isBookResult), bookKey));
        else setResults((previous) => appendPage(previous, response.batch.filter(isPeriodicalResult), periodicalKey));
      } else {
        if (activeScope === "book") setBookResults(response.batch.filter(isBookResult));
        else setResults(response.batch.filter(isPeriodicalResult));
        setExpandedResults(new Set());
        requestAnimationFrame(() => {
          listRef.current?.scrollToOffset({ offset: 0, animated: !IS_EINK_RELEASE });
        });
      }
      analytics.track("search_completed", { ...searchProperties, result_count: response.total, duration_ms: Date.now() - searchStarted });
      setSubmittedQuery(keyword);
      setTotal(response.total);
      setReachedEnd(response.reachedEnd);
      setPage(nextPage);
    } catch {
      if (!controller.signal.aborted) {
        analytics.track("search_failed", { ...searchProperties, duration_ms: Date.now() - searchStarted });
        if (appending) setLoadMoreError(true);
        else setError("搜索失败，请检查网络后重试。");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  function loadMore() {
    if (loading || loadingMore || loadMoreError || reachedEnd) return;
    void submit(page + 1);
  }

  function applyDateRange(next: SearchDateRange) {
    dateRangeRef.current = next;
    setDateRange(next);
    // Re-run the current query so the visible list matches the new range.
    if (submittedQuery) void submit(1, submittedQuery);
  }

  function switchScope(nextScope: SearchScope) {
    if (nextScope === scope) return;
    controllerRef.current?.abort();
    setScope(nextScope);
    setResults([]);
    setBookResults([]);
    setTotal(0);
    setSubmittedQuery("");
    setPage(1);
    setReachedEnd(false);
    setLoadMoreError(false);
    setError("");
    // Only periodicals support a date filter, so a scope switch drops it.
    dateRangeRef.current = EMPTY_SEARCH_DATE_RANGE;
    setDateRange(EMPTY_SEARCH_DATE_RANGE);
    // A failed or empty catalog load must not permanently disable book search.
    if (nextScope === "book" && visibleBooks.length === 0) setBooksReady(false);
  }

  const items: SearchListItem[] = scope === "book" ? bookResults : results;
  const beforeSearch = !submittedQuery && !loading && !error;
  const searchPlaceholder = scope === "book" ? "检索书籍正文" : "在JOJO看报上搜索";

  return (
    <SafeAreaView edges={["top"]} style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <ScreenHeader title="搜索" showAccount />
      <View style={[styles.searchArea, beforeSearch ? styles.searchAreaIdle : styles.searchAreaResults]}>
        <View style={styles.scopeTabs}>
          {SEARCH_SCOPES.map((option) => {
            const selected = option.value === scope;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => switchScope(option.value)}
                style={[styles.scopeTab, selected && { borderBottomColor: theme.red }]}
              >
                <Text style={[styles.scopeTabText, { color: selected ? theme.red : theme.muted, fontFamily: theme.sans }]}>{option.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <View style={[styles.searchBox, { borderColor: theme.ruleDark, backgroundColor: theme.paper }]}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => void submit(1)}
            placeholder={searchPlaceholder}
            placeholderTextColor={theme.muted}
            returnKeyType="search"
            clearButtonMode="while-editing"
            autoCorrect={false}
            style={[styles.input, { color: theme.ink, fontFamily: theme.sans }]}
            accessibilityLabel={searchPlaceholder}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="搜索"
            disabled={!query.trim() || loading}
            onPress={() => void submit(1)}
            style={({ pressed }) => [
              styles.searchButton,
              { backgroundColor: theme.red, opacity: pressed && !IS_EINK_RELEASE ? 0.78 : 1 },
            ]}
          >
            <Text style={[styles.searchButtonText, { color: theme.inverse, fontFamily: theme.sans }]}>搜索</Text>
          </Pressable>
        </View>
        {scope === "periodical" && submittedQuery ? (
          <View style={styles.filterSlot}>
            <SearchDateFilter
              value={dateRange}
              onChange={applyDateRange}
              hapticsEnabled={hapticsEnabled}
              theme={theme}
            />
          </View>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.center}>
          {IS_EINK_RELEASE ? null : <ActivityIndicator color={theme.red} />}
          <Text style={[styles.status, { color: theme.muted, fontFamily: theme.sans }]}>搜索中</Text>
        </View>
      ) : error ? (
        <View style={[styles.message, { borderColor: theme.red }]}>
          <Text style={[styles.messageText, { color: theme.muted, fontFamily: theme.sans }]}>{error}</Text>
          <Pressable onPress={() => void submit(1, submittedQuery || query)} style={[styles.retry, { borderColor: theme.red }]}>
            <Text style={[styles.retryText, { color: theme.red, fontFamily: theme.sans }]}>重试</Text>
          </Pressable>
        </View>
      ) : submittedQuery ? (
        <FlatList
          ref={listRef}
          data={items}
          extraData={expandedResults}
          keyExtractor={(item, index) => isBookResult(item)
            ? `${item.datasetId}:${item.itemId}:${item.chapterId}:${index}`
            : `${item.datasetId}:${item.itemId || item.date}:${item.page}:${index}`}
          renderItem={({ item, index }) => isBookResult(item) ? (
            <BookResultRow
              item={item}
              index={(page - 1) * PAGE_SIZE + index}
              theme={theme}
              onPress={() => openBookResult(item)}
            />
          ) : (
            <SearchResultRow
              item={item}
              index={(page - 1) * PAGE_SIZE + index}
              theme={theme}
              periodicals={periodicals}
              expanded={expandedResults.has(index)}
              onToggleExpanded={() => setExpandedResults((previous) => {
                const next = new Set(previous);
                if (next.has(index)) next.delete(index);
                else next.add(index);
                return next;
              })}
              onOpenIssue={(publication, issueId, publicationTitle) => navigation.navigate("Reader", {
                publication,
                ...(publicationTitle ? { publicationTitle } : {}),
                issueId,
                page: item.page || undefined,
                searchQuery: submittedQuery,
                searchTitle: searchResultTitle(item.title),
              })}
            />
          )}
          contentContainerStyle={[
            items.length ? styles.results : styles.emptyResults,
            { paddingBottom: 24 },
          ]}
          ListHeaderComponent={(
            <Text style={[styles.resultCount, { color: theme.muted, fontFamily: theme.sans }]}>“{submittedQuery}” · {total} 条结果</Text>
          )}
          ListEmptyComponent={(
            <Text style={[styles.emptyText, { color: theme.muted, fontFamily: theme.serif }]}>没有找到相关结果</Text>
          )}
          ListFooterComponent={items.length ? (
            <View style={styles.footerState}>
              {loadMoreError ? (
                <>
                  <Text style={[styles.footerText, { color: theme.muted, fontFamily: theme.sans }]}>更多结果加载失败</Text>
                  <Pressable accessibilityRole="button" onPress={() => void submit(page + 1)} style={[styles.pageButton, { borderColor: theme.ruleDark }]}>
                    <Text style={[styles.pageText, { color: theme.ink, fontFamily: theme.sans }]}>重新加载</Text>
                  </Pressable>
                </>
              ) : loadingMore ? (
                <>
                  {!IS_EINK_RELEASE ? <ActivityIndicator size="small" color={theme.red} /> : null}
                  <Text style={[styles.footerText, { color: theme.muted, fontFamily: theme.sans }]}>正在加载更多</Text>
                </>
              ) : reachedEnd ? (
                <Text style={[styles.footerText, { color: theme.muted, fontFamily: theme.sans }]}>{`已显示全部 ${total} 条结果`}</Text>
              ) : null}
            </View>
          ) : null}
          onEndReached={!loading && !loadingMore && !loadMoreError && !reachedEnd ? loadMore : undefined}
          onEndReachedThreshold={0.7}
          initialNumToRender={8}
          maxToRenderPerBatch={6}
          windowSize={7}
          removeClippedSubviews={REMOVE_CLIPPED_SUBVIEWS}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          overScrollMode={IS_EINK_RELEASE ? "never" : "always"}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  searchArea: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 20 },
  searchAreaIdle: { flex: 1, justifyContent: "center", paddingBottom: 58 },
  searchAreaResults: { paddingTop: 20, paddingBottom: 20 },
  scopeTabs: { flexDirection: "row", gap: 4, marginBottom: 10 },
  scopeTab: { paddingHorizontal: 14, paddingVertical: 9, borderBottomWidth: 2, borderBottomColor: "transparent" },
  scopeTabText: { fontSize: 12, fontWeight: "800" },
  searchBox: { minHeight: 59, borderWidth: 2, paddingLeft: 12, paddingRight: 8, flexDirection: "row", alignItems: "center", gap: 8 },
  filterSlot: { marginTop: 10 },
  input: { height: 54, flex: 1, minWidth: 0, paddingVertical: 0, fontSize: 15 },
  searchButton: { width: 70, height: 40, alignItems: "center", justifyContent: "center" },
  searchButtonText: { fontSize: 12, fontWeight: "900" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  status: { fontSize: 12, fontWeight: "700" },
  message: { marginHorizontal: 20, borderWidth: 1, padding: 18 },
  messageText: { fontSize: 12 },
  retry: { alignSelf: "flex-start", marginTop: 16, borderWidth: 1, paddingHorizontal: 18, paddingVertical: 10 },
  retryText: { fontSize: 12, fontWeight: "900" },
  results: { paddingHorizontal: 20, paddingBottom: 40 },
  emptyResults: { flexGrow: 1, paddingHorizontal: 20 },
  resultCount: { paddingBottom: 10, fontSize: 11, fontWeight: "700" },
  result: { minHeight: 138, paddingVertical: 18, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", gap: 13 },
  resultIndex: { width: 30, alignSelf: "flex-start", paddingBottom: 5, borderBottomWidth: 2, fontSize: 11, fontWeight: "900" },
  resultCopy: { flex: 1 },
  resultTitle: { fontSize: 18, lineHeight: 25, fontWeight: "900" },
  tags: { marginTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 5 },
  tag: { borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 6, paddingVertical: 3, fontSize: 9, fontWeight: "700" },
  resultText: { marginTop: 8, fontSize: 14, lineHeight: 24 },
  resultActions: { flexDirection: "row", flexWrap: "wrap", columnGap: 24 },
  resultAction: { minHeight: 44, justifyContent: "center" },
  resultActionText: { fontSize: 12, fontWeight: "800" },
  footerState: { paddingTop: 18, paddingBottom: 24, alignItems: "center", gap: 10 },
  footerText: { fontSize: 11, fontWeight: "700" },
  pageButton: { minWidth: 92, height: 40, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pageText: { fontSize: 11, fontWeight: "800" },
  emptyText: { marginTop: 60, textAlign: "center", fontSize: 14, lineHeight: 23 },
});
