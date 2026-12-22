import Ionicons from "@expo/vector-icons/Ionicons";
import type { JojoArticleDescriptor, JojoCanonicalPage, JojoItemManifest } from "@jojo/content";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { JojoPdfSelectionEvent } from "../../modules/jojo-pdf/src";
import { loadMobileArchiveArticle, type MobileLoadedArchiveTextArticle } from "../lib/archivePdf";
import { selectionHaptic } from "../lib/haptics";
import {
  createClearPeriodicalSelectionScript,
  createPeriodicalArticleDocument,
  formatPeriodicalArticlePageLabel,
} from "../lib/periodicalArticleDocument";
import type { MobileTheme } from "../theme/tokens";

export interface PeriodicalTextReaderHandle {
  clearSelection: () => void;
}

interface PeriodicalTextReaderViewProps {
  publicationLabel: string;
  issueLabel: string;
  manifest: JojoItemManifest | null;
  manifestObject: string;
  textScale: number;
  eInk: boolean;
  hapticsEnabled: boolean;
  theme: MobileTheme;
  tocOpen: boolean;
  onTocOpenChange: (open: boolean) => void;
  selectedArticleId?: string;
  onArticleChanged?: (info: {
    article: JojoArticleDescriptor;
    index: number;
    total: number;
    pageLabel: string;
  }) => void;
  onSelectionChanged?: (selection: JojoPdfSelectionEvent) => void;
  onSelectionDismissed?: () => void;
}

function formatArticleOrder(order: number): string {
  return String(order).padStart(2, "0");
}

export const PeriodicalTextReaderView = forwardRef<PeriodicalTextReaderHandle, PeriodicalTextReaderViewProps>(
  function PeriodicalTextReaderView(
    {
      publicationLabel,
      issueLabel,
      manifest,
      manifestObject,
      textScale,
      eInk,
      hapticsEnabled,
      theme,
      tocOpen,
      onTocOpenChange,
      selectedArticleId,
      onArticleChanged,
      onSelectionChanged,
      onSelectionDismissed,
    },
    ref,
  ) {
    const webViewRef = useRef<WebView>(null);
    const articleCacheRef = useRef<Map<string, Promise<MobileLoadedArchiveTextArticle>>>(new Map());

    useImperativeHandle(ref, () => ({
      clearSelection: () => {
        webViewRef.current?.injectJavaScript(createClearPeriodicalSelectionScript());
      },
    }), []);

    useEffect(() => {
      articleCacheRef.current.clear();
    }, [manifest?.itemId, manifestObject]);

    const sortedArticles = useMemo(
      () => [...(manifest?.content?.articles ?? [])].sort((a, b) => a.order - b.order),
      [manifest?.content?.articles],
    );

    const pagesByNumber = useMemo(() => {
      const map = new Map<number, JojoCanonicalPage>();
      for (const page of manifest?.content?.pages ?? []) {
        if (typeof page.number === "number") map.set(page.number, page);
      }
      return map;
    }, [manifest?.content?.pages]);

    const firstSelectableId = useMemo(
      () => sortedArticles.find((a) => a.status === "available")?.id || sortedArticles[0]?.id || "",
      [sortedArticles],
    );

    const [internalArticleId, setInternalArticleId] = useState(firstSelectableId);

    useEffect(() => {
      if (selectedArticleId && sortedArticles.some((item) => item.id === selectedArticleId)) {
        setInternalArticleId(selectedArticleId);
      } else {
        setInternalArticleId(firstSelectableId);
      }
    }, [firstSelectableId, manifest?.itemId, selectedArticleId, sortedArticles]);

    const activeArticleId = sortedArticles.some((item) => item.id === internalArticleId)
      ? internalArticleId
      : firstSelectableId;
    const activeIndex = sortedArticles.findIndex((item) => item.id === activeArticleId);
    const activeDescriptor = activeIndex >= 0 ? sortedArticles[activeIndex] : undefined;
    const activePageLabel = activeDescriptor
      ? formatPeriodicalArticlePageLabel(activeDescriptor, pagesByNumber)
      : "";

    const selectArticle = useCallback((articleId: string) => {
      void selectionHaptic(hapticsEnabled);
      onSelectionDismissed?.();
      setInternalArticleId(articleId);
      onTocOpenChange(false);
    }, [hapticsEnabled, onSelectionDismissed, onTocOpenChange]);

    const [articleState, setArticleState] = useState<{
      id: string;
      loaded: MobileLoadedArchiveTextArticle | null;
      loading: boolean;
      error: string | null;
    }>({ id: "", loaded: null, loading: false, error: null });

    useEffect(() => {
      if (!manifest || !manifestObject || !activeDescriptor) {
        setArticleState({ id: "", loaded: null, loading: false, error: null });
        return;
      }
      onArticleChanged?.({
        article: activeDescriptor,
        index: activeIndex >= 0 ? activeIndex : 0,
        total: sortedArticles.length,
        pageLabel: activePageLabel,
      });

      if (activeDescriptor.status !== "available" || !activeDescriptor.object) {
        setArticleState({
          id: activeDescriptor.id,
          loaded: null,
          loading: false,
          error: activeDescriptor.status === "rejected" ? "该篇文章暂未通过审核" : "该篇文章暂无正文文本",
        });
        return;
      }

      let cancelled = false;
      const controller = new AbortController();
      const cacheKey = `${manifestObject}:${activeDescriptor.id}`;
      let task = articleCacheRef.current.get(cacheKey);
      if (!task) {
        task = loadMobileArchiveArticle(manifestObject, manifest, activeDescriptor.id, controller.signal);
        articleCacheRef.current.set(cacheKey, task);
        task.catch(() => {
          if (articleCacheRef.current.get(cacheKey) === task) {
            articleCacheRef.current.delete(cacheKey);
          }
        });
      }

      setArticleState({ id: activeDescriptor.id, loaded: null, loading: true, error: null });
      void task.then(
        (loaded) => {
          if (!cancelled) {
            setArticleState({ id: activeDescriptor.id, loaded, loading: false, error: null });
          }
        },
        (err: unknown) => {
          if (!cancelled) {
            setArticleState({
              id: activeDescriptor.id,
              loaded: null,
              loading: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
      );

      return () => {
        cancelled = true;
        controller.abort();
      };
    }, [activeDescriptor, activeIndex, activePageLabel, manifest, manifestObject, onArticleChanged, sortedArticles.length]);

    const prevArticle = activeIndex > 0 ? sortedArticles[activeIndex - 1]! : null;
    const nextArticle = activeIndex >= 0 && activeIndex < sortedArticles.length - 1
      ? sortedArticles[activeIndex + 1]!
      : null;

    const htmlDocument = useMemo(() => {
      const loaded = articleState.loaded;
      if (!loaded || !activeDescriptor || loaded.descriptor.id !== activeDescriptor.id) return "";
      return createPeriodicalArticleDocument({
        descriptor: activeDescriptor,
        fragment: loaded.fragment,
        assetUrls: loaded.assetUrls,
        pageLabel: activePageLabel,
        prevArticle,
        nextArticle,
        textScale,
        eInk,
      });
    }, [activeDescriptor, activePageLabel, articleState.loaded, eInk, nextArticle, prevArticle, textScale]);

    const handleWebMessage = useCallback((event: WebViewMessageEvent) => {
      try {
        const payload = JSON.parse(event.nativeEvent.data) as Record<string, unknown>;
        if (payload.type === "selection") {
          const text = typeof payload.text === "string" ? payload.text.trim() : "";
          const rect = payload.rect as JojoPdfSelectionEvent["rect"] | undefined;
          const viewport = payload.viewport as JojoPdfSelectionEvent["viewport"] | undefined;
          if (
            text &&
            rect &&
            viewport &&
            [rect.left, rect.top, rect.right, rect.bottom, viewport.width, viewport.height].every(Number.isFinite) &&
            viewport.width > 0 &&
            viewport.height > 0
          ) {
            onSelectionChanged?.({
              page: typeof activeDescriptor?.page === "number" ? activeDescriptor.page : (activeIndex + 1),
              text,
              rect,
              viewport,
            });
          } else {
            onSelectionDismissed?.();
          }
        } else if (payload.type === "selectionDismissed") {
          onSelectionDismissed?.();
        } else if (payload.type === "selectArticle" && typeof payload.articleId === "string") {
          selectArticle(payload.articleId);
        } else if (payload.type === "externalLink" && typeof payload.url === "string") {
          void Linking.openURL(payload.url);
        }
      } catch {
        // Ignore malformed WebView messages.
      }
    }, [activeDescriptor?.page, activeIndex, onSelectionChanged, onSelectionDismissed, selectArticle]);

    if (!manifest || sortedArticles.length === 0) {
      return (
        <View style={[styles.emptyBox, { backgroundColor: theme.paper }]}>
          <Ionicons name="document-text-outline" size={32} color={theme.muted} />
          <Text style={[styles.emptyTitle, { color: theme.ink, fontFamily: theme.serif }]}>本期暂无文章文本</Text>
          <Text style={[styles.emptyDesc, { color: theme.muted, fontFamily: theme.sans }]}>
            {publicationLabel} {issueLabel} 暂未收录可阅读的文章正文。
          </Text>
        </View>
      );
    }

    const availableCount = sortedArticles.filter((a) => a.status === "available").length;

    return (
      <View style={[styles.root, { backgroundColor: theme.paper }]} testID="periodical-text-reader">
        {/* Compact TOC summary bar */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="展开本期篇目"
          onPress={() => {
            void selectionHaptic(hapticsEnabled);
            onTocOpenChange(true);
          }}
          style={[styles.tocSummaryBar, { borderBottomColor: theme.rule, backgroundColor: theme.paperSoft }]}
        >
          <View style={styles.tocSummaryLeft}>
            <Text style={[styles.tocBadge, { color: theme.red, fontFamily: theme.sans }]}>本期篇目</Text>
            <Text style={[styles.tocSummaryMeta, { color: theme.muted, fontFamily: theme.sans }]} numberOfLines={1}>
              第 {activeIndex >= 0 ? activeIndex + 1 : 1}/{sortedArticles.length} 篇
              {activePageLabel ? ` · ${activePageLabel}` : ""}
            </Text>
          </View>
          <View style={styles.tocSummaryRight}>
            <Text style={[styles.tocExpandLabel, { color: theme.ink, fontFamily: theme.sans }]}>展开篇目</Text>
            <Ionicons name="chevron-forward" size={13} color={theme.muted} />
          </View>
        </Pressable>

        {/* Article Body */}
        <View style={styles.bodyContainer}>
          {articleState.loading ? (
            <View style={styles.centerState}>
              {eInk ? null : <ActivityIndicator color={theme.red} />}
              <Text style={[styles.stateCaption, { color: theme.muted, fontFamily: theme.sans }]}>
                正在读取文章正文
              </Text>
            </View>
          ) : articleState.error ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyTitle, { color: theme.ink, fontFamily: theme.serif }]}>
                {activeDescriptor?.title || "暂无文章正文"}
              </Text>
              <Text style={[styles.emptyDesc, { color: theme.muted, fontFamily: theme.sans }]}>
                {articleState.error}
              </Text>
            </View>
          ) : htmlDocument ? (
            <WebView
              ref={webViewRef}
              key={`${manifest.itemId}:${activeArticleId}:${textScale}`}
              testID="periodical-text-webview"
              originWhitelist={["*"]}
              source={{ html: htmlDocument }}
              javaScriptEnabled
              domStorageEnabled={false}
              setSupportMultipleWindows={false}
              overScrollMode={eInk ? "never" : "always"}
              showsVerticalScrollIndicator
              onMessage={handleWebMessage}
              style={[styles.webView, { backgroundColor: theme.paper }]}
            />
          ) : null}
        </View>

        {/* Native TOC Bottom Sheet */}
        <Modal
          visible={tocOpen}
          transparent
          animationType={eInk ? "none" : "fade"}
          onRequestClose={() => onTocOpenChange(false)}
          statusBarTranslucent
        >
          <View style={styles.modalRoot}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭本期篇目"
              onPress={() => onTocOpenChange(false)}
              style={styles.modalBackdrop}
            />
            <SafeAreaView
              edges={["bottom"]}
              style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.red }]}
            >
              <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
                <View style={styles.sheetHeaderCopy}>
                  <Text style={[styles.sheetKicker, { color: theme.red, fontFamily: theme.sans }]}>本期篇目</Text>
                  <Text style={[styles.sheetMeta, { color: theme.muted, fontFamily: theme.sans }]} numberOfLines={1}>
                    {publicationLabel} · {issueLabel}（共 {availableCount}/{sortedArticles.length} 篇可读）
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭"
                  hitSlop={8}
                  onPress={() => onTocOpenChange(false)}
                >
                  <Ionicons name="close" size={22} color={theme.ink} />
                </Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.sheetScroll}>
                {sortedArticles.map((article) => {
                  const selected = article.id === activeArticleId;
                  const unavailable = article.status !== "available";
                  const pageTag = formatPeriodicalArticlePageLabel(article, pagesByNumber) || formatArticleOrder(article.order);
                  const titleLabel = article.title || `第 ${article.order} 篇`;
                  return (
                    <Pressable
                      key={article.id}
                      accessibilityRole="button"
                      accessibilityLabel={titleLabel}
                      accessibilityState={{ selected }}
                      onPress={() => selectArticle(article.id)}
                      style={[
                        styles.articleRow,
                        {
                          borderBottomColor: theme.rule,
                          borderLeftColor: selected ? theme.red : "transparent",
                          backgroundColor: selected ? "rgba(139,26,26,0.06)" : theme.paper,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.articlePageTag,
                          {
                            color: selected ? theme.red : theme.muted,
                            fontFamily: theme.sans,
                            fontWeight: selected ? "900" : "600",
                          },
                        ]}
                      >
                        {pageTag}
                      </Text>
                      <View style={styles.articleCopy}>
                        <Text
                          style={[
                            styles.articleTitle,
                            {
                              color: selected ? theme.red : unavailable ? theme.muted : theme.ink,
                              fontFamily: theme.serif,
                              fontWeight: selected ? "900" : "600",
                            },
                          ]}
                          numberOfLines={2}
                        >
                          {titleLabel}
                        </Text>
                        {(article.authors?.length || unavailable) ? (
                          <View style={styles.articleSubRow}>
                            {article.authors?.length ? (
                              <Text
                                style={[styles.articleAuthors, { color: theme.muted, fontFamily: theme.sans }]}
                                numberOfLines={1}
                              >
                                {article.authors.join(" / ")}
                              </Text>
                            ) : null}
                            {unavailable ? (
                              <View style={[styles.unavailableTag, { borderColor: theme.rule }]}>
                                <Text style={[styles.unavailableText, { color: theme.muted, fontFamily: theme.sans }]}>
                                  {article.status === "rejected" ? "暂不可用" : "缺正文"}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </SafeAreaView>
          </View>
        </Modal>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  root: { flex: 1 },
  tocSummaryBar: {
    height: 38,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  tocSummaryLeft: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  tocBadge: { fontSize: 11, fontWeight: "900", letterSpacing: 0.4 },
  tocSummaryMeta: { flex: 1, fontSize: 11, fontWeight: "600" },
  tocSummaryRight: { flexDirection: "row", alignItems: "center", gap: 3 },
  tocExpandLabel: { fontSize: 11, fontWeight: "700" },
  bodyContainer: { flex: 1 },
  webView: { flex: 1 },
  centerState: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  stateCaption: { fontSize: 12, fontWeight: "600" },
  emptyBox: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, gap: 8 },
  emptyTitle: { fontSize: 18, fontWeight: "900", textAlign: "center" },
  emptyDesc: { fontSize: 13, lineHeight: 20, textAlign: "center" },
  modalRoot: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.28)" },
  modalBackdrop: { ...StyleSheet.absoluteFillObject },
  sheet: { width: "100%", maxHeight: "78%", borderTopWidth: 2 },
  sheetHeader: {
    minHeight: 54,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sheetHeaderCopy: { flex: 1, minWidth: 0 },
  sheetKicker: { fontSize: 12, fontWeight: "900", letterSpacing: 0.5 },
  sheetMeta: { marginTop: 2, fontSize: 11, fontWeight: "600" },
  sheetScroll: { paddingBottom: 20 },
  articleRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  articlePageTag: { minWidth: 42, paddingTop: 2, fontSize: 11 },
  articleCopy: { flex: 1, minWidth: 0 },
  articleTitle: { fontSize: 14, lineHeight: 20 },
  articleSubRow: { marginTop: 4, flexDirection: "row", alignItems: "center", gap: 6 },
  articleAuthors: { flexShrink: 1, fontSize: 11 },
  unavailableTag: { borderWidth: 1, paddingHorizontal: 4, paddingVertical: 1 },
  unavailableText: { fontSize: 10, fontWeight: "600" },
});
