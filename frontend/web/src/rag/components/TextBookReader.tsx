import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  loadArchiveArticleFragment,
  loadDeliveryAssetBytes,
  type JojoItemReadingMode,
} from "@jojo/content";
import { Select, Toolbar } from "@jojo/ui";
import { PeriodicalTextReader } from "../../archive/components/PeriodicalTextReader";
import type { LoadedArchiveTextArticle } from "../../archive/useArchiveTextIssue";
import { useRecentReadingStore } from "../../library/recentReadingStore";
import type { LoadedItem } from "../content";

interface TextBookReaderProps {
  loaded: LoadedItem;
  datasetId: string;
  itemKey: string;
  backHref: string;
  defaultMode?: JojoItemReadingMode | null;
  modeSwitcher?: ReactNode;
  onStatusChange?: (ready: boolean, error?: string) => void;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("读取已取消"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("读取已取消"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function TextBookReader({
  loaded,
  datasetId,
  itemKey,
  backHref,
  defaultMode,
  modeSwitcher,
  onStatusChange,
}: TextBookReaderProps) {
  const navigate = useNavigate();
  const rememberRecentReading = useRecentReadingStore((state) => state.remember);
  const [selectedArticleId, setSelectedArticleId] = useState("");
  const articleCacheRef = useRef<Map<string, Promise<LoadedArchiveTextArticle>>>(new Map());
  const createdUrlsRef = useRef<string[]>([]);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  const articles = useMemo(() => loaded.manifest.content?.articles ?? [], [loaded.manifest.content?.articles]);
  const pages = useMemo(() => loaded.manifest.content?.pages ?? [], [loaded.manifest.content?.pages]);
  const volumeItems = useMemo(
    () => (loaded.index.items ?? []).filter((item) => item.publicationStatus !== "draft"),
    [loaded.index.items],
  );

  useEffect(() => {
    setSelectedArticleId("");
    articleCacheRef.current.clear();
    for (const url of createdUrlsRef.current) URL.revokeObjectURL(url);
    createdUrlsRef.current = [];
    return () => {
      for (const url of createdUrlsRef.current) URL.revokeObjectURL(url);
      createdUrlsRef.current = [];
    };
  }, [loaded.manifestObject]);

  useEffect(() => {
    document.title = `${loaded.manifest.title} - JOJO看报`;
  }, [loaded.manifest.title]);

  useEffect(() => {
    const hasAvailable = articles.some((article) => article.status === "available" && Boolean(article.object));
    onStatusChangeRef.current?.(hasAvailable, hasAvailable ? undefined : "暂无可阅读的文章正文");
  }, [articles]);

  useEffect(() => {
    const modeQuery = defaultMode && defaultMode !== "text" ? "?mode=text" : "";
    rememberRecentReading({
      id: `book:${datasetId}:${itemKey}`,
      kind: "book",
      datasetId,
      itemKey,
      title: loaded.entry.title || loaded.manifest.title,
      subtitle: loaded.item.title || "文本阅读",
      href: `/book/${encodeURIComponent(datasetId)}/${encodeURIComponent(itemKey)}${modeQuery}`,
      progress: 0,
    });
  }, [datasetId, defaultMode, itemKey, loaded.entry.title, loaded.item.title, loaded.manifest.title, rememberRecentReading]);

  const loadArticle = useCallback(async (articleId: string, signal?: AbortSignal): Promise<LoadedArchiveTextArticle> => {
    const descriptor = articles.find((item) => item.id === articleId);
    if (!descriptor) throw new Error("找不到指定文章");
    if (descriptor.status !== "available" || !descriptor.object) {
      throw new Error(descriptor.status === "rejected" ? "该篇文章暂不可用" : "该篇文章暂无正文文本");
    }

    const cacheKey = `${loaded.manifestObject}:${articleId}`;
    const existing = articleCacheRef.current.get(cacheKey);
    if (existing) return raceWithAbort(existing, signal);
    if (signal?.aborted) return Promise.reject(new Error("读取已取消"));

    const promise = (async () => {
      const fragment = await loadArchiveArticleFragment(
        loaded.client,
        loaded.manifestObject,
        loaded.manifest,
        descriptor,
      );
      const pairs = await Promise.all(
        (fragment.assetRefs ?? []).map(async (assetId): Promise<readonly [string, string] | undefined> => {
          const asset = (loaded.manifest.assets ?? []).find((entry) => entry.id === assetId);
          if (!asset) return undefined;
          try {
            const bytes = await loadDeliveryAssetBytes(loaded.client, loaded.manifestObject, asset);
            const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: asset.mediaType }));
            createdUrlsRef.current.push(blobUrl);
            return [assetId, blobUrl] as const;
          } catch {
            return undefined;
          }
        }),
      );
      const assetUrls = Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => Boolean(pair)));
      return { descriptor, fragment, assetUrls };
    })();

    articleCacheRef.current.set(cacheKey, promise);
    promise.catch(() => {
      if (articleCacheRef.current.get(cacheKey) === promise) {
        articleCacheRef.current.delete(cacheKey);
      }
    });
    return raceWithAbort(promise, signal);
  }, [articles, loaded]);

  return (
    <div className="h-[var(--app-viewport-height)] overflow-y-auto bg-paper" data-text-book-reader>
      <div className="sticky left-0 top-0 z-[80]">
        <Toolbar sticky className="flex-wrap sm:flex-nowrap" data-reader-toolbar>
          <Link
            to={backHref}
            className="inline-flex h-8 shrink-0 items-center border border-rule-dark bg-paper px-2.5 text-xs font-bold text-ink no-underline transition-colors hover:border-red hover:text-red"
          >
            ← 返回
          </Link>
          <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">{loaded.manifest.title}</span>
          {volumeItems.length > 1 && (
            <Select
              ariaLabel="选择分册"
              value={itemKey}
              options={volumeItems.map((item) => ({
                value: item.itemKey,
                label: item.issueLabel || item.title || item.itemKey,
              }))}
              onChange={(value) => navigate(`/book/${encodeURIComponent(datasetId)}/${encodeURIComponent(value)}`, { replace: true })}
              className="order-last w-full shrink-0 sm:order-none sm:w-[190px]"
            />
          )}
          {modeSwitcher ? (
            <div className="flex shrink-0 items-center gap-2 sm:ml-auto">
              {modeSwitcher}
            </div>
          ) : null}
        </Toolbar>
      </div>

      <div className="px-4 py-4">
        <PeriodicalTextReader
          publicationLabel={loaded.entry.title || loaded.manifest.title}
          issueLabel={loaded.item.issueLabel || loaded.item.title || itemKey}
          manifest={loaded.manifest}
          articles={articles}
          pages={pages}
          loading={false}
          error={null}
          selectedArticleId={selectedArticleId}
          onSelectArticle={setSelectedArticleId}
          loadArticle={loadArticle}
        />
      </div>
    </div>
  );
}
