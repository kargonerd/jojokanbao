import { useLibraryVisibility } from "../lib/libraryVisibility";
import Ionicons from "@expo/vector-icons/Ionicons";
import { ARCHIVE_PUBLICATION_BY_ID, ARCHIVE_PUBLICATIONS, dailyQuote, getLatestRmrbAvailableDate, type ArchivePublicationName } from "@jojo/content";
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { publicationImages } from "../components/PeriodicalCoverCard";
import { ScreenHeader } from "../components/ScreenHeader";
import { SectionTitle } from "../components/SectionTitle";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { cachedMobileBookCover, fuzzyBookTitleScore, invalidateMobileBookCover, loadMobileBookCover, loadMobileBooks, type MobileBook } from "../lib/books";
import { loadMobilePeriodicals, type MobilePeriodical } from "../lib/periodicals";
import { impactHaptic } from "../lib/haptics";
import { useOpenBook } from "../lib/useOpenBook";
import { useRetryOnFailure } from "../lib/useRetryOnFailure";
import type { MainTabParamList, RootStackParamList } from "../navigation/types";
import { useMobileStore } from "../store/mobileStore";
import { mobileTheme } from "../theme/tokens";

function RecentReadingCover({
  kind,
  title,
  publication,
  book,
  datasetId,
  itemKey,
}: {
  kind: "book" | "periodical";
  title: string;
  publication?: string;
  book?: MobileBook;
  datasetId?: string;
  itemKey?: string;
}) {
  const theme = mobileTheme;
  const coverSource = book ?? datasetId;
  const coverKey = `${typeof coverSource === "string" ? coverSource : coverSource?.datasetId ?? ""}:${itemKey ?? ""}`;
  const [imageUri, setImageUri] = useState(() => coverSource ? cachedMobileBookCover(coverSource, itemKey) : "");
  const [coverMissing, setCoverMissing] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const mountedRef = useRef(true);
  const coverKeyRef = useRef(coverKey);
  const failedUrisRef = useRef<Set<string>>(new Set());
  const retriedRef = useRef(false);
  useRetryOnFailure(coverFailed, () => setRetryToken((value) => value + 1));

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    if (coverKeyRef.current !== coverKey) {
      coverKeyRef.current = coverKey;
      failedUrisRef.current.clear();
      retriedRef.current = false;
    }
    const cached = coverSource ? cachedMobileBookCover(coverSource, itemKey) : "";
    setImageUri(cached && !failedUrisRef.current.has(cached) ? cached : "");
    setCoverMissing(false);
    setCoverFailed(false);
    if (kind !== "book" || !coverSource) return () => { active = false; };
    void loadMobileBookCover(coverSource, itemKey)
      .then((uri) => {
        if (!active) return;
        if (uri && !failedUrisRef.current.has(uri)) setImageUri(uri);
        else setCoverMissing(true);
      })
      .catch(() => { if (active) { setCoverMissing(true); setCoverFailed(true); } });
    return () => { active = false; };
  }, [coverKey, coverSource, itemKey, kind, retryToken]);

  function handleCoverError(badUri: string) {
    if (!badUri) return;
    const activeKey = coverKey;
    failedUrisRef.current.add(badUri);
    setImageUri("");
    setCoverMissing(true);
    if (coverSource && !retriedRef.current) {
      retriedRef.current = true;
      void invalidateMobileBookCover(coverSource, itemKey).then(() => {
        if (mountedRef.current && coverKeyRef.current === activeKey) {
          setRetryToken((value) => value + 1);
        }
      });
    }
  }

  if (kind === "periodical" && publication && publication in publicationImages) {
    return (
      <View style={[styles.recentCover, IS_EINK_RELEASE && styles.eInkCover, { borderColor: theme.rule }]}>
        <Image source={publicationImages[publication as ArchivePublicationName]} resizeMode="cover" style={styles.recentCoverImage} accessibilityIgnoresInvertColors />
      </View>
    );
  }
  if (kind === "periodical") {
    return (
      <View style={[styles.recentCover, IS_EINK_RELEASE && styles.eInkCover, { borderColor: theme.rule, backgroundColor: theme.paperSoft }]}>
        <Text numberOfLines={4} style={[styles.recentCoverFallback, { color: theme.ink, fontFamily: theme.serif }]}>{title}</Text>
      </View>
    );
  }
  return (
    <View style={[styles.recentCover, IS_EINK_RELEASE && styles.eInkCover, { borderColor: theme.rule, backgroundColor: theme.paperSoft }]}>
      {imageUri ? (
        <Image
          source={{ uri: imageUri }}
          resizeMode="cover"
          style={styles.recentCoverImage}
          onError={() => handleCoverError(imageUri)}
          accessibilityIgnoresInvertColors
        />
      ) : coverMissing || !book ? (
        <Text numberOfLines={4} style={[styles.recentCoverFallback, { color: theme.ink, fontFamily: theme.serif }]}>{title}</Text>
      ) : null}
    </View>
  );
}

export function HomeScreen() {
  const navigation = useNavigation<NavigationProp<RootStackParamList & MainTabParamList>>();
  const { openBook: navigateToBook, openingBook } = useOpenBook();
  const hapticsEnabled = useMobileStore((state) => state.hapticsEnabled);
  const recentIssues = useMobileStore((state) => state.recentIssues);
  const recentBooks = useMobileStore((state) => state.recentBooks);
  const theme = mobileTheme;
  const [query, setQuery] = useState("");
  const bookVisible = useLibraryVisibility();
  const [allBooks, setBooks] = useState<MobileBook[]>([]);
  const [periodicals, setPeriodicals] = useState<Array<Pick<MobilePeriodical, "id" | "datasetId" | "title" | "defaultIssueId" | "periodical">>>([]);
  const books = useMemo(() => allBooks.filter(bookVisible), [allBooks, bookVisible]);
  const [loadingBooks, setLoadingBooks] = useState(true);
  const [booksFailed, setBooksFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  useRetryOnFailure(booksFailed && !loadingBooks, () => setRetryToken((value) => value + 1));
  const [resultsOpen, setResultsOpen] = useState(false);
  const searchInputRef = useRef<TextInput>(null);
  const quote = useMemo(() => dailyQuote(), []);

  useEffect(() => {
    let active = true;
    setLoadingBooks(true);
    void loadMobilePeriodicals()
      .then((loadedPeriodicals) => {
        if (!active) return;
        setPeriodicals(loadedPeriodicals);
      })
      .catch(() => {
        if (!active) return;
        setPeriodicals((current) => current.length > 0 ? current : ARCHIVE_PUBLICATIONS.map((item) => ({
          id: item.id,
          datasetId: item.id,
          title: item.title,
          defaultIssueId: item.defaultIssueId,
        })));
      });
    void loadMobileBooks()
      .then((items) => {
        if (!active) return;
        setBooks(items);
        setBooksFailed(false);
      })
      .catch(() => { if (active) setBooksFailed(true); })
      .finally(() => { if (active) setLoadingBooks(false); });
    return () => { active = false; };
  }, [retryToken]);

  const matches = useMemo(() => {
    if (!query.trim()) return [];
    const candidates: Array<{
      id: string;
      title: string;
      score: number;
      book?: MobileBook;
      periodical?: Pick<MobilePeriodical, "id" | "datasetId" | "title" | "defaultIssueId" | "periodical">;
    }> = [
      ...periodicals.map((periodical) => ({
        id: `periodical:${periodical.datasetId}`,
        title: periodical.title,
        score: fuzzyBookTitleScore(periodical.title, query),
        periodical,
      })),
      ...books.map((book) => ({
        id: `book:${book.datasetId}`,
        title: book.title,
        score: fuzzyBookTitleScore(book.title, query),
        book,
      })),
    ];
    return candidates
      .filter((result) => Number.isFinite(result.score))
      .sort((left, right) => left.score - right.score)
      .slice(0, 6);
  }, [books, periodicals, query]);

  const recentItems = useMemo(() => {
    const combined = [
      ...recentIssues.map((item) => ({
        kind: "periodical" as const,
        id: `periodical:${item.publication}:${item.issueId}`,
        dedupeKey: `periodical:${item.publication}`,
        title: item.title,
        subtitle: item.subtitle,
        progress: item.progress,
        updatedAt: item.updatedAt,
        publication: item.publication,
        issueId: item.issueId,
        page: item.currentPage,
      })),
      ...recentBooks.filter((item) => books.some((book) => book.datasetId === item.datasetId)).map((item) => ({
        kind: "book" as const,
        id: `book:${item.datasetId}:${item.itemKey}`,
        dedupeKey: `book:${item.datasetId}`,
        title: item.title,
        subtitle: item.subtitle,
        progress: item.progress,
        updatedAt: item.updatedAt,
        datasetId: item.datasetId,
        itemKey: item.itemKey,
        book: books.find((candidate) => candidate.datasetId === item.datasetId),
      })),
    ].sort((left, right) => right.updatedAt - left.updatedAt);

    const seen = new Set<string>();
    return combined.filter((item) => {
      if (seen.has(item.dedupeKey)) return false;
      seen.add(item.dedupeKey);
      return true;
    }).slice(0, 4);
  }, [books, recentBooks, recentIssues]);

  function openBook(book: MobileBook) {
    dismissSearch();
    void impactHaptic(hapticsEnabled);
    void navigateToBook(book);
  }

  function dismissSearch() {
    setResultsOpen(false);
    searchInputRef.current?.blur();
    Keyboard.dismiss();
  }

  function submitSearch() {
    searchInputRef.current?.blur();
    Keyboard.dismiss();
    setResultsOpen(Boolean(query.trim()));
  }

  return (
    <SafeAreaView edges={["top"]} style={[styles.safe, { backgroundColor: theme.canvas }]} onTouchStart={dismissSearch}>
      <ScreenHeader title="首页" showAccount />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScrollBeginDrag={dismissSearch}
        overScrollMode={IS_EINK_RELEASE ? "never" : "always"}
      >
        <View style={styles.hero}>
          <Text style={[styles.heroTitle, { color: theme.ink, fontFamily: theme.serif }]}>今天读什么？</Text>
          <View onTouchStart={(event) => event.stopPropagation()}>
            <View style={[styles.searchBox, { borderColor: resultsOpen ? theme.red : theme.rule, backgroundColor: theme.paper }]}>
              <Ionicons name="search-outline" size={18} color={theme.muted} />
              <TextInput
                ref={searchInputRef}
                value={query}
                onChangeText={(value) => { setQuery(value); setResultsOpen(true); }}
                onFocus={() => setResultsOpen(true)}
                onSubmitEditing={submitSearch}
                placeholder="搜索报刊、书名"
                placeholderTextColor={theme.muted}
                returnKeyType="search"
                clearButtonMode="while-editing"
                accessibilityLabel="搜索报刊、书名"
                style={[styles.input, { color: theme.ink, fontFamily: theme.sans }]}
              />
            </View>

            {resultsOpen && query.trim() ? (
              <View style={[styles.matches, { borderColor: theme.rule, backgroundColor: theme.paper }]}>
                {matches.map((match) => (
                  <Pressable
                    key={match.id}
                    accessibilityRole="button"
                    onPress={() => {
                      if (match.book) {
                        void openBook(match.book);
                      } else if (match.periodical) {
                        dismissSearch();
                        void impactHaptic(hapticsEnabled);
                        navigation.navigate("Reader", {
                          publication: match.periodical.datasetId,
                          ...(match.periodical.id in ARCHIVE_PUBLICATION_BY_ID
                            ? {}
                            : { publicationTitle: match.periodical.title }),
                          issueId: match.periodical.datasetId === "rmrb"
                            ? getLatestRmrbAvailableDate()
                            : (match.periodical.defaultIssueId || match.periodical.periodical?.defaultItemKey || ""),
                        });
                      }
                    }}
                    style={[styles.match, { borderBottomColor: theme.rule }]}
                  >
                    <Text numberOfLines={1} style={[styles.matchTitle, { color: theme.ink, fontFamily: theme.serif }]}>{match.title}</Text>
                  </Pressable>
                ))}
                {matches.length === 0 && !loadingBooks ? (
                  <Text style={[styles.noMatch, { color: theme.muted, fontFamily: theme.sans }]}>{booksFailed ? "书籍目录暂时无法载入，正在自动重试。" : "没有找到相近书名"}</Text>
                ) : null}
              </View>
            ) : null}
          </View>

          {openingBook ? <Text accessibilityLiveRegion="polite" style={[styles.noMatch, { color: theme.red, fontFamily: theme.sans }]}>正在打开《{openingBook.title}》…</Text> : null}

          <View accessibilityRole="summary" style={[styles.quote, { borderTopColor: theme.rule }]}>
            <Text style={[styles.quoteText, { color: theme.ink, fontFamily: theme.serif }]}>“{quote.text}”</Text>
            <Text style={[styles.quoteSource, { color: theme.muted, fontFamily: theme.sans }]}>—— {quote.source}</Text>
          </View>
        </View>

        <View style={styles.section}>
          <SectionTitle title="继续阅读" aside={"我的书架"} onAsidePress={() => navigation.navigate("Bookshelf")} />
          {recentItems.length ? recentItems.map((item) => (
            <Pressable
              key={item.id}
              onPress={() => {
                void impactHaptic(hapticsEnabled);
                if (item.kind === "book") {
                  navigation.navigate("BookReader", {
                    datasetId: item.datasetId,
                    itemKey: item.itemKey,
                    title: item.title,
                    bookTitle: item.subtitle,
                  });
                } else {
                  navigation.navigate("Reader", { publication: item.publication, issueId: item.issueId, page: item.page });
                }
              }}
              style={({ pressed }) => [
                styles.recent,
                { backgroundColor: theme.paper },
                pressed && !IS_EINK_RELEASE && styles.recentPressed,
              ]}
            >
              <RecentReadingCover
                kind={item.kind}
                title={item.title}
                publication={item.kind === "periodical" ? item.publication : undefined}
                book={item.kind === "book" ? item.book : undefined}
                datasetId={item.kind === "book" ? item.datasetId : undefined}
                itemKey={item.kind === "book" ? item.itemKey : undefined}
              />
              <View style={styles.recentCopy}>
                <Text style={[styles.recentTitle, { color: theme.ink, fontFamily: theme.serif }]}>{item.title}</Text>
                <Text style={[styles.recentSubtitle, { color: theme.muted, fontFamily: theme.sans }]} numberOfLines={1}>{item.subtitle}</Text>
                <View style={[styles.progressTrack, { backgroundColor: theme.rule }]}>
                  <View style={[styles.progressValue, { backgroundColor: theme.red, width: `${item.progress}%` }]} />
                </View>
              </View>
              <Text style={[styles.recentProgress, { color: theme.red, fontFamily: theme.sans }]}>{item.progress}%</Text>
            </Pressable>
          )) : (
            <View style={[styles.empty, { borderColor: theme.rule, backgroundColor: theme.paper }]}>
              <View style={[styles.emptyGlyphFrame, { borderColor: theme.ink }]}>
                <Text style={[styles.emptyGlyph, { color: theme.red, fontFamily: theme.serif }]}>阅</Text>
              </View>
              <View style={styles.emptyCopy}>
                <Text style={[styles.emptyTitle, { color: theme.ink, fontFamily: theme.serif }]}>还没有阅读记录</Text>
                <Text style={[styles.emptyText, { color: theme.muted, fontFamily: theme.sans }]}>从资料库打开一份报刊或书籍，下一次从这里接着读。</Text>
                <Pressable accessibilityRole="button" onPress={() => navigation.navigate("Library")} hitSlop={8}>
                  <Text style={[styles.emptyAction, { color: theme.red, fontFamily: theme.sans }]}>去资料库 →</Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { minHeight: "100%", padding: 20, paddingTop: 38, paddingBottom: 40 },
  hero: { width: "100%", maxWidth: 640, alignSelf: "center" },
  heroTitle: { marginBottom: 24, fontSize: 32, lineHeight: 42, fontWeight: "500", letterSpacing: -0.8, textAlign: "center" },
  searchBox: { minHeight: 56, borderWidth: 1, paddingLeft: 13, paddingRight: 8, flexDirection: "row", alignItems: "center", gap: 9 },
  input: { height: 54, flex: 1, minWidth: 0, paddingVertical: 0, fontSize: 15 },
  matches: { marginTop: 6, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  match: { minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, justifyContent: "center" },
  matchTitle: { fontSize: 13, fontWeight: "800" },
  noMatch: { paddingVertical: 15, fontSize: 11 },
  quote: { marginTop: 17, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 13, gap: 6 },
  quoteText: { fontSize: 13, lineHeight: 22 },
  quoteSource: { alignSelf: "flex-end", fontSize: 10, lineHeight: 16 },
  section: { width: "100%", maxWidth: 1100, alignSelf: "center", marginTop: 38 },
  recent: { minHeight: 110, marginTop: 14, padding: 14, flexDirection: "row", alignItems: "center", gap: 14 },
  recentPressed: { opacity: 0.82, transform: [{ translateY: -2 }] },
  recentCover: { width: 68, minHeight: 82, aspectRatio: 0.7, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  recentCoverImage: { width: "100%", height: "100%" },
  eInkCover: { filter: "grayscale(1) contrast(1.15)" },
  recentCoverFallback: { paddingHorizontal: 5, fontSize: 9, lineHeight: 13, fontWeight: "900", textAlign: "center" },
  recentCopy: { flex: 1 },
  recentTitle: { fontSize: 15, fontWeight: "900" },
  recentSubtitle: { marginTop: 3, fontSize: 10 },
  recentProgress: { fontSize: 10, fontWeight: "800" },
  progressTrack: { height: 2, marginTop: 8 },
  progressValue: { height: 2 },
  empty: { marginTop: 14, minHeight: 138, borderWidth: 1, padding: 16, flexDirection: "row", alignItems: "center", gap: 16 },
  emptyGlyphFrame: { width: 48, height: 58, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  emptyGlyph: { fontSize: 20, lineHeight: 28, fontWeight: "500", textAlign: "center" },
  emptyCopy: { flex: 1 },
  emptyTitle: { fontSize: 15, fontWeight: "900" },
  emptyText: { marginTop: 4, fontSize: 11, lineHeight: 17 },
  emptyAction: { marginTop: 12, fontSize: 11, fontWeight: "800" },
});
