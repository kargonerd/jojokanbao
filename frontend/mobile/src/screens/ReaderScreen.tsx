import Ionicons from "@expo/vector-icons/Ionicons";
import { createReadingAttempt } from "@jojo/analytics";
import {
  ARCHIVE_CDN_ORIGIN,
  ARCHIVE_PUBLICATION_BY_ID,
  ARCHIVE_WEB_ORIGIN,
  archiveWebIssueUrl,
  withSearchLocation,
  formatArchiveIssueLabel,
  type ArchivePublicationName,
} from "@jojo/content";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Linking, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { ReaderEnvironment } from "../components/ReaderEnvironment";
import { useReadingProgress } from "../reading/useReadingProgress";
import { impactHaptic } from "../lib/haptics";
import { PdfDownloadAssembler, parsePdfDownloadMessage } from "../lib/pdfDownloadReceive";
import { parseArchiveReaderUrl, readerAppearanceScript, readerBootstrapScript } from "../lib/readerBridge";
import type { RootStackParamList } from "../navigation/types";
import { useMobileStore } from "../store/mobileStore";
import { mobileTheme } from "../theme/tokens";

type ReaderScreenProps = NativeStackScreenProps<RootStackParamList, "Reader">;
type ReaderMessage =
  | { type: "page"; current: number; total: number; url?: string }
  | { type: "ready" | "url"; url?: string };

const configuredReaderOrigin = process.env.EXPO_PUBLIC_READER_BASE?.trim() || ARCHIVE_WEB_ORIGIN;

function resolvePublicationTitle(publicationId: string, fallbackTitle?: string): string {
  if (fallbackTitle) return fallbackTitle;
  if (publicationId in ARCHIVE_PUBLICATION_BY_ID) {
    return ARCHIVE_PUBLICATION_BY_ID[publicationId as ArchivePublicationName].title;
  }
  return publicationId;
}

function safeHost(value: string): string {
  try { return new URL(value).host; } catch { return ""; }
}

export function ReaderScreen({ route, navigation }: ReaderScreenProps) {
  const webViewRef = useRef<WebView>(null);
  const hapticsEnabled = useMobileStore((state) => state.hapticsEnabled);
  const textScale = useMobileStore((state) => state.textScale);
  const rememberIssue = useMobileStore((state) => state.rememberIssue);
  const readingProgress = useReadingProgress(rememberIssue);
  const theme = mobileTheme;
  const [publication, setPublication] = useState(route.params.publication);
  const [issueId, setIssueId] = useState(route.params.issueId);
  const [currentPage, setCurrentPage] = useState(Math.max(1, route.params.page || 1));
  const [totalPages, setTotalPages] = useState(0);
  const [currentUrl, setCurrentUrl] = useState(() => withSearchLocation(archiveWebIssueUrl(
    route.params.publication,
    route.params.issueId,
    route.params.page,
    configuredReaderOrigin,
  ), { query: route.params.searchQuery || "", title: route.params.searchTitle, quote: route.params.searchQuote, page: route.params.searchQuery ? route.params.page : undefined }));
  const [loading, setLoading] = useState(true);
  const publicationTitle = resolvePublicationTitle(
    publication,
    publication === route.params.publication ? route.params.publicationTitle : undefined,
  );
  const readingAttempt = useRef({ key: `${publication}:${issueId}`, attempt: createReadingAttempt("periodical", `${publication}:${issueId}`) });
  function attemptFor(publicationName: string, id: string) {
    const key = `${publicationName}:${id}`;
    if (readingAttempt.current.key !== key) readingAttempt.current = { key, attempt: createReadingAttempt("periodical", key) };
    return readingAttempt.current.attempt;
  }
  const pdfDownloadAssembler = useRef(new PdfDownloadAssembler());
  const allowedHosts = useMemo(() => new Set([safeHost(configuredReaderOrigin), safeHost(ARCHIVE_CDN_ORIGIN)]), []);

  useEffect(() => {
    webViewRef.current?.injectJavaScript(readerAppearanceScript({ eInkRelease: IS_EINK_RELEASE, textScale }));
  }, [textScale]);

  useEffect(() => () => pdfDownloadAssembler.current.dispose(), []);

  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      navigation.goBack();
      return true;
    });
    return () => subscription.remove();
  }, [navigation]));

  function syncUrl(url: string | undefined) {
    if (!url) return;
    setCurrentUrl(url);
    const parsed = parseArchiveReaderUrl(url);
    if (!parsed) return;
    setPublication(parsed.publication);
    setIssueId(parsed.issueId);
    attemptFor(parsed.publication, parsed.issueId);
  }

  function handleMessage(event: WebViewMessageEvent) {
    try {
      // PDF download transfers use their own message contract; hand them to
      // the assembler before the regular reader bridge parsing.
      const pdfDownload = parsePdfDownloadMessage(event.nativeEvent.data);
      if (pdfDownload) {
        pdfDownloadAssembler.current.handle(pdfDownload);
        return;
      }
      const message = JSON.parse(event.nativeEvent.data) as ReaderMessage;
      syncUrl(message.url);
      if (message.type === "ready") {
        const parsed = message.url ? parseArchiveReaderUrl(message.url) : null;
        const source = parsed
          ? { publication: parsed.publication, issueId: parsed.issueId }
          : { publication, issueId };
        if (source.publication && source.issueId) {
          attemptFor(source.publication, source.issueId).loaded();
          readingProgress.schedule({
            ...source,
            title: resolvePublicationTitle(
              source.publication,
              source.publication === route.params.publication ? route.params.publicationTitle : undefined,
            ),
            subtitle: formatArchiveIssueLabel(source.issueId),
            currentPage: 1,
            totalPages: 0,
          });
        }
      }
      if (message.type === "page") {
        if (Number.isFinite(message.current)) setCurrentPage(Math.max(1, message.current));
        if (Number.isFinite(message.total)) setTotalPages(Math.max(0, message.total));
        // A valid page report is sufficient even if Android misses the load/ready
        // event, or starts a same-document navigation when the page hash changes.
        if (Number.isFinite(message.current) && Number.isFinite(message.total) && message.total > 0) {
          const parsed = message.url ? parseArchiveReaderUrl(message.url) : null;
          const source = parsed
            ? { publication: parsed.publication, issueId: parsed.issueId }
            : { publication, issueId };
          attemptFor(source.publication, source.issueId).loaded();
          readingProgress.schedule({
            ...source,
            title: resolvePublicationTitle(
              source.publication,
              source.publication === route.params.publication ? route.params.publicationTitle : undefined,
            ),
            subtitle: formatArchiveIssueLabel(source.issueId),
            currentPage: Math.max(1, message.current),
            totalPages: message.total,
          });
        }
      }
    } catch {
      // Ignore messages that do not use the JOJO bridge contract.
    }
  }

  function handleNavigationChange(state: WebViewNavigation) {
    syncUrl(state.url);
    setLoading(state.loading);
  }

  async function shareIssue() {
    void impactHaptic(hapticsEnabled);
    await Share.share({
      title: `${publicationTitle} · ${formatArchiveIssueLabel(issueId)}`,
      message: `${publicationTitle} · ${formatArchiveIssueLabel(issueId)}\n${currentUrl}`,
      url: currentUrl,
    });
  }

  return (
    <SafeAreaView edges={["top", "bottom"]} style={[styles.safe, { backgroundColor: theme.paper }]}>
      <ReaderEnvironment />
      <View style={[styles.header, { borderBottomColor: theme.ruleDark, backgroundColor: theme.paper }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" hitSlop={10} onPress={() => navigation.goBack()} style={styles.iconButton}>
          <Ionicons name="chevron-back" size={24} color={theme.ink} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={[styles.headerTitle, { color: theme.ink, fontFamily: theme.serif }]} numberOfLines={1}>{publicationTitle}</Text>
          <Text style={[styles.headerMeta, { color: theme.muted, fontFamily: theme.sans }]} numberOfLines={1}>
            {formatArchiveIssueLabel(issueId)}{totalPages ? ` · ${currentPage}/${totalPages}` : ""}
          </Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="分享本期" hitSlop={8} onPress={() => void shareIssue()} style={styles.iconButton}>
          <Ionicons name="share-outline" size={21} color={theme.ink} />
        </Pressable>
        <Pressable accessibilityRole="link" accessibilityLabel="在浏览器中打开" hitSlop={8} onPress={() => void Linking.openURL(currentUrl)} style={styles.iconButton}>
          <Ionicons name="open-outline" size={20} color={theme.ink} />
        </Pressable>
      </View>

      <View style={styles.webShell}>
        <WebView
          ref={webViewRef}
          source={{ uri: currentUrl }}
          originWhitelist={["https://*", "http://*"]}
          injectedJavaScriptBeforeContentLoaded={readerBootstrapScript({ eInkRelease: IS_EINK_RELEASE, textScale })}
          onMessage={handleMessage}
          onNavigationStateChange={handleNavigationChange}
          onLoadStart={() => {
            setLoading(true);
          }}
          onLoadEnd={() => setLoading(false)}
          onError={() => attemptFor(publication, issueId).failed()}
          onHttpError={() => attemptFor(publication, issueId).failed()}
          onShouldStartLoadWithRequest={(request) => {
            if (request.url === "about:blank") return true;
            const host = safeHost(request.url);
            if (allowedHosts.has(host)) return true;
            void Linking.openURL(request.url);
            return false;
          }}
          allowsBackForwardNavigationGestures={false}
          allowsInlineMediaPlayback
          cacheEnabled
          cacheMode="LOAD_DEFAULT"
          sharedCookiesEnabled
          thirdPartyCookiesEnabled={false}
          setSupportMultipleWindows={false}
          javaScriptEnabled
          domStorageEnabled
          overScrollMode={IS_EINK_RELEASE ? "never" : "always"}
          contentInsetAdjustmentBehavior="never"
          style={[styles.webView, { backgroundColor: theme.paper }]}
          containerStyle={{ backgroundColor: theme.paper }}
          applicationNameForUserAgent="JOJOKanbaoMobile/1.0"
          renderError={() => (
            <View style={[styles.error, { backgroundColor: theme.paper }]}>
              <Ionicons name="cloud-offline-outline" size={34} color={theme.red} />
              <Text style={[styles.errorTitle, { color: theme.ink, fontFamily: theme.serif }]}>访问已被限制</Text>
              <Text style={[styles.errorBody, { color: theme.muted, fontFamily: theme.sans }]}>检测到当前网络存在异常访问行为，已限制访问</Text>
              <Pressable onPress={() => webViewRef.current?.reload()} style={[styles.retry, { borderColor: theme.red }]}>
                <Text style={[styles.retryText, { color: theme.red, fontFamily: theme.sans }]}>重新加载</Text>
              </Pressable>
            </View>
          )}
        />
        {loading ? (
          <View pointerEvents="none" style={[styles.loading, { backgroundColor: theme.paper }]}>
            {IS_EINK_RELEASE ? null : <ActivityIndicator color={theme.red} />}
            <Text style={[styles.loadingText, { color: theme.muted, fontFamily: theme.sans }]}>正在加载报刊内容</Text>
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { height: 58, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", paddingHorizontal: 6 },
  iconButton: { width: 40, height: 48, alignItems: "center", justifyContent: "center" },
  headerCopy: { flex: 1, minWidth: 0, paddingHorizontal: 3 },
  headerTitle: { fontSize: 15, fontWeight: "900" },
  headerMeta: { marginTop: 2, fontSize: 9, fontWeight: "600" },
  webShell: { flex: 1 },
  webView: { flex: 1 },
  loading: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 12 },
  loadingText: { fontSize: 11, fontWeight: "700" },
  error: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  errorTitle: { marginTop: 15, fontSize: 20, fontWeight: "900" },
  errorBody: { marginTop: 8, textAlign: "center", fontSize: 13, lineHeight: 20 },
  retry: { marginTop: 20, borderWidth: 1, paddingHorizontal: 22, paddingVertical: 11 },
  retryText: { fontSize: 12, fontWeight: "900" },
});
