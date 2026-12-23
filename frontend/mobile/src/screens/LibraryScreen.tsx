import { useLibraryVisibility } from "../lib/libraryVisibility";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  ARCHIVE_PUBLICATION_BY_ID,
  ARCHIVE_PUBLICATIONS,
  collectAvailableThemeTags,
  getLatestRmrbAvailableDate,
  resolveDatasetTags,
} from "@jojo/content";
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BookCoverCard } from "../components/BookCoverCard";
import { BookshelfButton } from "../components/BookshelfButton";
import { useBookshelf } from "../account/useBookshelf";
import { LibraryThemeFilter } from "../components/LibraryThemeFilter";
import { PeriodicalCoverCard, type PeriodicalCardSummary } from "../components/PeriodicalCoverCard";
import { ScreenHeader } from "../components/ScreenHeader";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { fuzzyBookTitleScore, loadMobileBooks, loadMobileBookVolumes, type MobileBook } from "../lib/books";
import {
  PERIODICAL_BOOKSHELF_ITEM_ID,
  loadMobilePeriodicals,
  type MobilePeriodical,
} from "../lib/periodicals";
import { impactHaptic } from "../lib/haptics";
import { REMOVE_CLIPPED_SUBVIEWS } from "../lib/nativePerformance";
import { useOpenBook } from "../lib/useOpenBook";
import { useRetryOnFailure } from "../lib/useRetryOnFailure";
import { getLibraryCellWidth, getLibraryColumnCount } from "../lib/tabletLayout";
import type { RootStackParamList } from "../navigation/types";
import { useMobileStore } from "../store/mobileStore";
import { mobileTheme } from "../theme/tokens";

type LibraryType = "all" | "periodical" | "book";
type ResolvedTags = ReturnType<typeof resolveDatasetTags>;
type LibraryItem =
  | { kind: "periodical"; publication: PeriodicalCardSummary; tags: ResolvedTags }
  | { kind: "book"; book: MobileBook; tags: ResolvedTags };

const libraryTypes: Array<{ id: LibraryType; label: string; icon: keyof typeof Ionicons.glyphMap }> = [
  { id: "all", label: "全部", icon: "grid-outline" },
  { id: "periodical", label: "报刊", icon: "newspaper-outline" },
  { id: "book", label: "图书", icon: "book-outline" },
];

export function LibraryScreen() {
  const shelf = useBookshelf();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const { openBook: navigateToBook, openingBook } = useOpenBook();
  const { width: viewportWidth } = useWindowDimensions();
  const hapticsEnabled = useMobileStore((state) => state.hapticsEnabled);
  const recentIssues = useMobileStore((state) => state.recentIssues);
  const theme = mobileTheme;
  const [type, setType] = useState<LibraryType>("all");
  const [selectedTheme, setSelectedTheme] = useState("");
  const [query, setQuery] = useState("");
  const bookVisible = useLibraryVisibility();
  const [allBooks, setBooks] = useState<MobileBook[]>([]);
  const [periodicals, setPeriodicals] = useState<Array<MobilePeriodical | PeriodicalCardSummary>>(() => [...ARCHIVE_PUBLICATIONS]);
  const books = useMemo(() => allBooks.filter(bookVisible), [allBooks, bookVisible]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryToken, setRetryToken] = useState(0);
  useRetryOnFailure(Boolean(error) && !loading, () => setRetryToken((value) => value + 1));
  const columnCount = getLibraryColumnCount(viewportWidth);
  const cellWidth = getLibraryCellWidth(viewportWidth, columnCount);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const periodicalsLoader = loadMobilePeriodicals().catch(() => [...ARCHIVE_PUBLICATIONS]);
    void Promise.all([loadMobileBooks(), periodicalsLoader])
      .then(([items, loadedPeriodicals]) => {
        if (!active) return;
        setBooks(items);
        setPeriodicals(loadedPeriodicals);
        setError("");
      })
      .catch(() => {
        if (active) setError("书籍目录暂时无法载入，报刊仍可正常使用。");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [retryToken]);

  const itemsByType = useMemo<LibraryItem[]>(() => {
    const result: LibraryItem[] = [];
    for (const publication of periodicals) {
      const tags = resolveDatasetTags({
        type: publication.type,
        tags: publication.tags,
      });
      const matchesType = type === "all"
        || type === "periodical"
        || (type === "book" && tags.types.includes("图书"));
      if (matchesType) {
        result.push({ kind: "periodical", publication, tags });
      }
    }
    for (const book of books) {
      const tags = resolveDatasetTags(book);
      const matchesType = type === "all"
        || type === "book"
        || (type === "periodical" && tags.types.some((tag) => tag === "报纸" || tag === "期刊"));
      if (matchesType) {
        result.push({ kind: "book", book, tags });
      }
    }
    return result;
  }, [books, periodicals, type]);

  const themeOptions = useMemo<string[]>(() => (
    type === "all" ? [] : collectAvailableThemeTags(itemsByType)
  ), [itemsByType, type]);

  const showThemeFilter = type !== "all" && themeOptions.length > 0;
  const activeTheme = showThemeFilter && selectedTheme && themeOptions.includes(selectedTheme)
    ? selectedTheme
    : "";

  const items = useMemo<LibraryItem[]>(() => {
    const trimmed = query.trim();
    const normalized = trimmed.toLocaleLowerCase("zh-CN");
    const matchesQuery = (title: string, description: string | undefined, tags: ResolvedTags) => {
      if (!normalized) return true;
      if (Number.isFinite(fuzzyBookTitleScore(title, trimmed))) return true;
      if (description && description.toLocaleLowerCase("zh-CN").includes(normalized)) return true;
      if (tags.themes.some((tag) => tag.toLocaleLowerCase("zh-CN").includes(normalized))) return true;
      return tags.labels.some((label) => label.toLocaleLowerCase("zh-CN").includes(normalized));
    };
    return itemsByType.filter((item) => {
      if (activeTheme && !item.tags.themes.includes(activeTheme)) return false;
      if (item.kind === "periodical") {
        const description = "description" in item.publication && typeof item.publication.description === "string"
          ? item.publication.description
          : undefined;
        return matchesQuery(item.publication.title, description, item.tags);
      }
      return matchesQuery(item.book.title, item.book.description, item.tags);
    });
  }, [activeTheme, itemsByType, query]);

  function openPeriodical(publication: PeriodicalCardSummary, issueId: string) {
    void impactHaptic(hapticsEnabled);
    const savedPage = recentIssues.find((issue) => (
      issue.publication === publication.id && issue.issueId === issueId
    ))?.currentPage;
    navigation.navigate("Reader", {
      publication: publication.id,
      ...(publication.id in ARCHIVE_PUBLICATION_BY_ID
        ? {}
        : { publicationTitle: publication.title }),
      issueId,
      ...(savedPage && savedPage > 1 ? { page: savedPage } : {}),
    });
  }

  function openBook(book: MobileBook) {
    void impactHaptic(hapticsEnabled);
    void navigateToBook(book);
  }

  const busy = loading;

  const sectionHeading = activeTheme
    || (type === "all" ? "全部馆藏" : type === "periodical" ? "全部报刊" : "全部图书");

  return (
    <SafeAreaView edges={["top"]} style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <ScreenHeader title="资料库" showAccount />
      <View accessibilityRole="tablist" style={[styles.types, { borderBottomColor: theme.rule, backgroundColor: theme.paper }]}>
        {libraryTypes.map((item) => {
          const selected = item.id === type;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => { setType(item.id); setSelectedTheme(""); setQuery(""); }}
              style={[styles.typeButton, selected && { borderBottomColor: theme.red, borderBottomWidth: 2 }]}
            >
              <Ionicons name={item.icon} size={18} color={selected ? theme.red : theme.ink} />
              <Text style={[styles.typeText, { color: selected ? theme.red : theme.muted, fontFamily: theme.sans }]}>{item.label}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={[styles.search, { borderColor: theme.rule, backgroundColor: theme.paper }]}>
        <Ionicons name="search-outline" size={18} color={theme.muted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索报刊、书名或简介"
          placeholderTextColor={theme.muted}
          returnKeyType="search"
          clearButtonMode="while-editing"
          style={[styles.input, { color: theme.ink, fontFamily: theme.sans }]}
          accessibilityLabel="搜索馆藏"
        />
      </View>

      <View style={[styles.sectionBar, { borderBottomColor: theme.rule }]}>
        <Text numberOfLines={1} style={[styles.sectionTitle, { color: theme.ink, fontFamily: theme.serif }]}>{sectionHeading}</Text>
        {showThemeFilter ? (
          <LibraryThemeFilter
            value={activeTheme}
            options={themeOptions}
            onChange={setSelectedTheme}
          />
        ) : null}
      </View>

      {error ? <Text accessibilityRole="alert" style={[styles.notice, { color: theme.red, borderColor: theme.rule, fontFamily: theme.sans }]}>{error}</Text> : null}
      {shelf.error ? <Text accessibilityRole="alert" style={[styles.notice, { color: theme.red, borderColor: theme.rule, fontFamily: theme.sans }]}>{shelf.error}</Text> : null}
      <FlatList
        key={`library-${columnCount}`}
        data={items}
        numColumns={columnCount}
        keyExtractor={(item) => item.kind === "periodical"
          ? `periodical:${item.publication.id}`
          : `book:${item.book.datasetId}`}
        renderItem={({ item }) => {
          const cardThemes = item.tags.themes;
          const cardLabels = item.tags.labels;
          const showTypeTag = type === "all"
            && (item.kind === "periodical" || (cardThemes.length === 0 && cardLabels.length === 0));
          const typeTag = showTypeTag
            ? (item.tags.types[0] || (item.kind === "periodical"
              ? (item.publication.type === "newspaper" ? "报纸" : "期刊")
              : "图书"))
            : "";
          const cardTags = { typeTag, themes: cardThemes, labels: cardLabels };
          return (
          <View style={[styles.cell, { width: cellWidth }]}>
            {item.kind === "periodical" ? (
              <>
                <PeriodicalCoverCard
                  publication={item.publication}
                  tags={cardTags}
                  onOpen={() => openPeriodical(item.publication, item.publication.id === "rmrb" ? getLatestRmrbAvailableDate() : item.publication.defaultIssueId)}
                />
                <BookshelfButton
                  added={shelf.entries.some((entry) => entry.datasetId === item.publication.id && entry.itemId === PERIODICAL_BOOKSHELF_ITEM_ID)}
                  busy={shelf.busyKey === item.publication.id}
                  disabled={shelf.loading || Boolean(shelf.busyKey)}
                  onPress={() => {
                    void shelf.toggle(item.publication.id, async () => ({
                      datasetId: item.publication.id,
                      itemId: PERIODICAL_BOOKSHELF_ITEM_ID,
                      title: item.publication.title,
                    }));
                  }}
                />
              </>
            ) : (
              <><BookCoverCard
                book={item.book}
                title={item.book.title}
                tags={cardTags}
                busy={openingBook?.datasetId === item.book.datasetId}
                subtitle={item.book.itemCount && item.book.itemCount > 1
                  ? `${item.book.itemCount} 册 · 选择分册`
                  : "单册 · 直接阅读"}
                onPress={() => void openBook(item.book)}
              />
              <BookshelfButton
                label={item.book.itemCount && item.book.itemCount > 1 ? "选择分册" : undefined}
                added={shelf.entries.some((entry) => entry.datasetId === item.book.datasetId)}
                busy={shelf.busyKey === item.book.datasetId}
                disabled={(item.book.itemCount ?? 0) <= 1 && (shelf.loading || Boolean(shelf.busyKey))}
                onPress={() => {
                  if (item.book.itemCount && item.book.itemCount > 1) { navigation.navigate("BookDetails", { book: item.book }); return; }
                  void shelf.toggle(item.book.datasetId, async () => {
                    const volumes = await loadMobileBookVolumes(item.book);
                    if (volumes.length !== 1) { navigation.navigate("BookDetails", { book: item.book }); return; }
                    const volume = volumes[0]!;
                    return { datasetId: item.book.datasetId, itemId: volume.itemId, title: volume.title };
                  });
                }}
              /></>
            )}
          </View>
          );
        }}
        columnWrapperStyle={styles.row}
        contentContainerStyle={styles.list}
        ListEmptyComponent={!busy ? <Text style={[styles.empty, { color: theme.muted, fontFamily: theme.sans }]}>没有找到匹配的资料。</Text> : null}
        ListHeaderComponent={busy ? (
          <View style={styles.loading}>
            {IS_EINK_RELEASE ? null : <ActivityIndicator color={theme.red} />}
            <Text style={[styles.loadingText, { color: theme.muted, fontFamily: theme.sans }]}>正在整理馆藏</Text>
          </View>
        ) : null}
        showsVerticalScrollIndicator={false}
        initialNumToRender={columnCount * 3}
        maxToRenderPerBatch={columnCount * 3}
        windowSize={7}
        removeClippedSubviews={REMOVE_CLIPPED_SUBVIEWS}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        overScrollMode={IS_EINK_RELEASE ? "never" : "always"}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  types: { height: 65, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row" },
  typeButton: { height: 65, flex: 1, gap: 3, alignItems: "center", justifyContent: "center", borderBottomColor: "transparent" },
  typeText: { fontSize: 12, lineHeight: 16, fontWeight: "800" },
  search: { height: 48, marginHorizontal: 20, marginTop: 16, borderWidth: 1, paddingHorizontal: 13, flexDirection: "row", alignItems: "center", gap: 9 },
  input: { height: 46, flex: 1, minWidth: 0, paddingVertical: 0, fontSize: 14 },
  sectionBar: { minHeight: 46, marginHorizontal: 20, marginTop: 14, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  sectionTitle: { flex: 1, minWidth: 0, fontSize: 16, fontWeight: "900" },
  notice: { marginHorizontal: 20, marginTop: 12, borderLeftWidth: 2, padding: 10, fontSize: 11, lineHeight: 17 },
  list: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40 },
  row: { gap: 16, marginBottom: 24 },
  cell: { flexGrow: 0 },
  loading: { paddingVertical: 18, alignItems: "center", gap: 8 },
  loadingText: { fontSize: 11, fontWeight: "700" },
  empty: { paddingTop: 58, textAlign: "center", fontSize: 12 },
});
