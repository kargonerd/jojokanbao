import {
  isLibrarySourceEnabled,
  libraryBookPolicy,
  resolveItemReadingModes,
  type JojoItemReadingMode,
} from "@jojo/content";
import { LoadingSpinner } from "@jojo/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { useAccountSessionStore } from "../../account/session";
import { useReadingAnalytics } from "../../analytics/useReadingAnalytics";
import { useLibraryPreferencesStore } from "../../library/preferencesStore";
import { useOfflineBooksStore } from "../../offline/books";
import { browserOfflineBookIdentity } from "../../offline/identity";
import { ReadingLoadingState } from "../../reading/ReadingLoadingState";
import { ReadingModeSwitcher } from "../../reading/ReadingModeSwitcher";
import { EbookItemReader } from "../components/EbookItemReader";
import { PdfBookReader } from "../components/PdfBookReader";
import { TextBookReader } from "../components/TextBookReader";
import { loadBookCoverUrl, loadItem, type LoadedItem } from "../content";
import { readerReturnPathFromState, safeReaderReturnPath } from "../readerNavigation";

export { renderedBody, shouldRenderChapterTitle } from "@jojo/content/book-renderer";
export {
  findReferencedAnnotation,
  flattenToc,
  parseAnnotationReference,
  type AnnotationReference,
} from "../components/EbookItemReader";

function parseRequestedMode(raw: string | null): JojoItemReadingMode | null {
  if (raw === "ebook" || raw === "pdf" || raw === "text") return raw;
  return null;
}

export function ReaderPage() {
  const { notebookId: datasetId, sourceId: itemKey } = useParams<{ notebookId: string; sourceId: string }>();
  const readingKey = `${datasetId}:${itemKey}`;
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedChapter = searchParams.get("chapter") || "";
  const requestedAnnotation = searchParams.get("anchor") || searchParams.get("annotation") || "";
  const requestedQuote = searchParams.get("quote") || "";
  const requestedReturnTo = searchParams.get("returnTo");
  const requestedMode = parseRequestedMode(searchParams.get("mode"));
  const readerReturnTo = safeReaderReturnPath(
    requestedReturnTo || readerReturnPathFromState(location.state),
  );
  const enabledSources = useLibraryPreferencesStore((state) => state.enabledSources);
  const [loaded, setLoaded] = useState<LoadedItem>();
  const [loadedBookKey, setLoadedBookKey] = useState("");
  const [readingStateKey, setReadingStateKey] = useState("");
  const [coverUrl, setCoverUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modeOverride, setModeOverride] = useState<{ key: string; mode: JojoItemReadingMode } | null>(null);
  const [modeStatus, setModeStatus] = useState<{ key: string; ready: boolean; error: string }>({
    key: "",
    ready: false,
    error: "",
  });

  const { initialized: authInitialized, userId } = useAccountSessionStore();
  const offlineIdentityVersion = useOfflineBooksStore((state) => state.identityVersion);
  const bookLoadKey = JSON.stringify([datasetId, itemKey, requestedAnnotation, requestedChapter, requestedQuote, authInitialized, userId, offlineIdentityVersion, enabledSources]);
  const offlineIdentity = browserOfflineBookIdentity();
  const readerUserId = loaded?.offline ? offlineIdentity.userId : userId;
  const readerIdentityReady = loaded?.offline ? offlineIdentity.initialized : authInitialized;

  useEffect(() => {
    if (!datasetId || !itemKey) return;
    let active = true;
    setReadingStateKey(readingKey);
    setLoaded(undefined);
    setModeStatus({ key: "", ready: false, error: "" });
    setLoading(true);
    setError("");
    loadItem(datasetId, itemKey).then((value) => {
      if (!active) return;
      setLoaded(value);
      setLoadedBookKey(bookLoadKey);
    }).catch((reason: Error) => {
      if (active) setError(reason.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [readingKey, bookLoadKey, datasetId, itemKey]);

  useEffect(() => {
    if (!datasetId || !itemKey) return;
    let active = true;
    setCoverUrl("");
    void loadBookCoverUrl(datasetId, itemKey).then((url) => {
      if (active && url) setCoverUrl(url);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [datasetId, itemKey, userId]);

  const readingModes = useMemo(() => (loaded ? resolveItemReadingModes(loaded.manifest) : null), [loaded]);
  const availableModes = readingModes?.availableModes ?? [];
  const defaultMode = readingModes?.defaultMode ?? "ebook";
  const preferredMode = modeOverride?.key === readingKey ? modeOverride.mode : null;
  const activeMode: JojoItemReadingMode = (() => {
    if (!readingModes || availableModes.length === 0) return "ebook";
    const wanted = preferredMode ?? requestedMode;
    if (wanted && availableModes.includes(wanted)) return wanted;
    return defaultMode;
  })();

  const statusKey = `${readingKey}:${activeMode}`;
  const handleModeStatusChange = useCallback((ready: boolean, statusError?: string) => {
    const nextError = statusError || "";
    setModeStatus((current) => (
      current.key === statusKey && current.ready === ready && current.error === nextError
        ? current
        : { key: statusKey, ready, error: nextError }
    ));
  }, [statusKey]);

  const switchReadingMode = useCallback((nextMode: JojoItemReadingMode) => {
    setModeOverride({ key: readingKey, mode: nextMode });
    const nextParams = new URLSearchParams(searchParams);
    if (nextMode === defaultMode) nextParams.delete("mode");
    else nextParams.set("mode", nextMode);
    setSearchParams(nextParams, { replace: true });
  }, [defaultMode, readingKey, searchParams, setSearchParams]);

  const analyticsAccess = loaded && libraryBookPolicy(loaded.entry, loaded.index, loaded.item, loaded.manifest).access;
  const readingStateIsCurrent = readingStateKey === readingKey;
  const contentReady = modeStatus.key === statusKey && modeStatus.ready;
  const contentFailed = Boolean(error || (modeStatus.key === statusKey && modeStatus.error));
  useReadingAnalytics(
    "book",
    `${datasetId}:${itemKey}`,
    readingStateIsCurrent && Boolean(
      loaded
      && loadedBookKey === bookLoadKey
      && contentReady
      && !loading
      && (analyticsAccess !== "authenticated" || (readerIdentityReady && Boolean(readerUserId))),
    ),
    readingStateIsCurrent && contentFailed,
  );

  if (loading || (loaded && loadedBookKey !== bookLoadKey)) {
    return <ReadingLoadingState kind="book" status="正在打开书籍" fullscreen />;
  }
  if (!loaded) {
    return <div className="p-8 text-center text-muted">{error || "内容不存在"}</div>;
  }

  const { access, librarySource, publicationStatus } = libraryBookPolicy(loaded.entry, loaded.index, loaded.item, loaded.manifest);
  if (publicationStatus === "draft") return <main className="p-8 text-center">这本书已下架</main>;
  if (!isLibrarySourceEnabled(librarySource, enabledSources)) {
    return (
      <main className="p-8 text-center">
        <p>这本书的书源已关闭</p>
        <Link className="text-red" to="/account/library">前往资料库设置 →</Link>
      </main>
    );
  }
  if (access === "authenticated" && (!readerIdentityReady || !readerUserId)) {
    if (!readerIdentityReady) return <LoadingSpinner text="正在确认登录状态" fullscreen />;
    const returnTo = `${window.location.pathname}${window.location.search}`;
    return (
      <main className="flex min-h-screen items-center justify-center bg-paper px-6 text-center">
        <div className="max-w-md border-l-2 border-red pl-6 text-left">
          <p className="m-0 text-xs tracking-[.18em] text-red">登录后阅读</p>
          <h1 className="my-4 text-2xl">{loaded.manifest.title}</h1>
          <p className="text-sm leading-7 text-muted">这本书需要登录后阅读。登录后会回到这里。</p>
          <Link className="text-sm font-bold text-red no-underline" to={`/account?returnTo=${encodeURIComponent(returnTo)}`}>
            登录 / 注册 →
          </Link>
        </div>
      </main>
    );
  }

  const modeSwitcher = availableModes.length > 1 ? (
    <ReadingModeSwitcher
      modes={availableModes}
      activeMode={activeMode}
      onChange={switchReadingMode}
      size={activeMode === "ebook" ? "sm" : "md"}
    />
  ) : null;

  if (activeMode === "pdf") {
    return (
      <PdfBookReader
        key={`${loaded.manifest.datasetId}:${loaded.item.itemKey}`}
        loaded={loaded}
        datasetId={loaded.manifest.datasetId}
        itemKey={loaded.item.itemKey}
        backHref={readerReturnTo}
        modeSwitcher={modeSwitcher}
        onStatusChange={handleModeStatusChange}
      />
    );
  }

  if (activeMode === "text") {
    return (
      <TextBookReader
        key={`${loaded.manifest.datasetId}:${loaded.item.itemKey}`}
        loaded={loaded}
        datasetId={loaded.manifest.datasetId}
        itemKey={loaded.item.itemKey}
        backHref={readerReturnTo}
        defaultMode={defaultMode}
        modeSwitcher={modeSwitcher}
        onStatusChange={handleModeStatusChange}
      />
    );
  }

  return (
    <EbookItemReader
      key={`${loaded.manifest.datasetId}:${loaded.item.itemKey}`}
      loaded={loaded}
      backHref={readerReturnTo}
      modeSwitcher={modeSwitcher}
      requestedChapter={requestedChapter}
      requestedAnnotation={requestedAnnotation}
      requestedQuote={requestedQuote}
      requestedReturnTo={requestedReturnTo}
      coverUrl={coverUrl}
      onStatusChange={handleModeStatusChange}
    />
  );
}
