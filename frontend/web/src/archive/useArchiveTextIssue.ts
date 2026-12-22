import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  loadArchiveArticleFragment,
  loadArchiveIssueManifest,
  loadDeliveryAssetBytes,
  type ItemReadingCapabilities,
  type JojoArticleDescriptor,
  type JojoCanonicalPage,
  type JojoCatalogEntry,
  type JojoDatasetIndex,
  type JojoDatasetItemSummary,
  type JojoFragment,
  type JojoItemManifest,
} from "@jojo/content";
import { archiveClient } from "./archiveClient";

export interface LoadedArchiveTextArticle {
  descriptor: JojoArticleDescriptor;
  fragment: JojoFragment;
  assetUrls: Record<string, string>;
}

function raceArticleWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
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

export interface ArchiveTextIssueState {
  issueKey: string;
  entry: JojoCatalogEntry | null;
  index: (JojoDatasetIndex & { items: JojoDatasetItemSummary[] }) | null;
  item: JojoDatasetItemSummary | null;
  manifestObject: string;
  manifest: JojoItemManifest | null;
  modes: ItemReadingCapabilities | null;
  articles: JojoArticleDescriptor[];
  pages: JojoCanonicalPage[];
  loading: boolean;
  error: string | null;
  loadArticle: (articleId: string, signal?: AbortSignal) => Promise<LoadedArchiveTextArticle>;
}

interface ResolvedIssueState {
  key: string;
  issueKey: string;
  entry: JojoCatalogEntry | null;
  index: (JojoDatasetIndex & { items: JojoDatasetItemSummary[] }) | null;
  item: JojoDatasetItemSummary | null;
  manifestObject: string;
  manifest: JojoItemManifest | null;
  modes: ItemReadingCapabilities | null;
  loading: boolean;
  error: string | null;
}

export function useArchiveTextIssue(
  publication: string,
  issueId: string,
  enabled = true,
): ArchiveTextIssueState {
  const key = `${publication}:${issueId}:${enabled ? "1" : "0"}`;
  const [state, setState] = useState<ResolvedIssueState>({
    key,
    issueKey: issueId,
    entry: null,
    index: null,
    item: null,
    manifestObject: "",
    manifest: null,
    modes: null,
    loading: Boolean(enabled && publication && issueId),
    error: null,
  });

  const articleCacheRef = useRef<Map<string, Promise<LoadedArchiveTextArticle>>>(new Map());
  const createdUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    articleCacheRef.current.clear();
    for (const url of createdUrlsRef.current) URL.revokeObjectURL(url);
    createdUrlsRef.current = [];

    setState({
      key,
      issueKey: issueId,
      entry: null,
      index: null,
      item: null,
      manifestObject: "",
      manifest: null,
      modes: null,
      loading: Boolean(enabled && publication && issueId),
      error: null,
    });

    if (enabled && publication && issueId) {
      void loadArchiveIssueManifest(archiveClient, publication, issueId, controller.signal).then(
        (loaded) => {
          if (controller.signal.aborted) return;
          setState({
            key,
            issueKey: loaded.itemKey,
            entry: loaded.entry,
            index: loaded.index,
            item: loaded.item ?? null,
            manifestObject: loaded.manifestObject,
            manifest: loaded.manifest,
            modes: loaded.modes,
            loading: false,
            error: null,
          });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setState({
            key,
            issueKey: issueId,
            entry: null,
            index: null,
            item: null,
            manifestObject: "",
            manifest: null,
            modes: null,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
    }

    return () => {
      controller.abort();
      for (const url of createdUrlsRef.current) URL.revokeObjectURL(url);
      createdUrlsRef.current = [];
    };
  }, [key, publication, issueId, enabled]);

  const activeState = state.key === key
    ? state
    : {
      key,
      issueKey: issueId,
      entry: null,
      index: null,
      item: null,
      manifestObject: "",
      manifest: null,
      modes: null,
      loading: Boolean(enabled && publication && issueId),
      error: null,
    };

  const articles = useMemo(() => {
    const rawArticles = activeState.manifest?.content?.articles ?? [];
    if (publication === "rmrb" || activeState.manifest?.datasetId === "rmrb") {
      return rawArticles.filter((article) => article.status === "available" && Boolean(article.object));
    }
    return rawArticles;
  }, [activeState.manifest, publication]);
  const pages = activeState.manifest?.content?.pages ?? [];

  const loadArticle = useCallback(async (articleId: string, signal?: AbortSignal): Promise<LoadedArchiveTextArticle> => {
    const manifest = activeState.manifest;
    const manifestObject = activeState.manifestObject;
    if (!manifest || !manifestObject) {
      throw new Error("报刊期次尚未加载");
    }
    const descriptor = (manifest.content?.articles ?? []).find((item) => item.id === articleId);
    if (!descriptor) {
      throw new Error("找不到指定文章");
    }
    if (descriptor.status !== "available" || !descriptor.object) {
      throw new Error(descriptor.status === "rejected" ? "该篇文章暂不可用" : "该篇文章暂无正文文本");
    }

    const cacheKey = `${manifestObject}:${articleId}`;
    const existing = articleCacheRef.current.get(cacheKey);
    if (existing) return raceArticleWithAbort(existing, signal);
    if (signal?.aborted) {
      return Promise.reject(new Error("读取已取消"));
    }

    const promise = (async () => {
      const fragment = await loadArchiveArticleFragment(archiveClient, manifestObject, manifest, descriptor);
      const pairs = await Promise.all(
        (fragment.assetRefs ?? []).map(async (assetId): Promise<readonly [string, string] | undefined> => {
          const asset = (manifest.assets ?? []).find((entry) => entry.id === assetId);
          if (!asset) return undefined;
          try {
            const bytes = await loadDeliveryAssetBytes(archiveClient, manifestObject, asset);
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
    return raceArticleWithAbort(promise, signal);
  }, [activeState.manifest, activeState.manifestObject]);

  return {
    issueKey: activeState.issueKey,
    entry: activeState.entry,
    index: activeState.index,
    item: activeState.item,
    manifestObject: activeState.manifestObject,
    manifest: activeState.manifest,
    modes: activeState.modes,
    articles,
    pages,
    loading: activeState.loading,
    error: activeState.error,
    loadArticle,
  };
}
