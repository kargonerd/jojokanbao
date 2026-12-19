import { useEffect, useMemo, useState } from "react";
import { renderedChapter, shouldRenderChapterTitle } from "@jojo/content/book-renderer";
import { EmptyState } from "@jojo/ui";
import type { JojoArticleDescriptor, JojoCanonicalPage, JojoItemManifest } from "@jojo/content";
import { ReadingLoadingState } from "../../reading/ReadingLoadingState";
import type { LoadedArchiveTextArticle } from "../useArchiveTextIssue";

interface PeriodicalTextReaderProps {
  publicationLabel: string;
  issueLabel: string;
  manifest: JojoItemManifest | null;
  articles: JojoArticleDescriptor[];
  pages: JojoCanonicalPage[];
  loading: boolean;
  error: string | null;
  selectedArticleId?: string;
  onSelectArticle?: (articleId: string) => void;
  loadArticle: (articleId: string, signal?: AbortSignal) => Promise<LoadedArchiveTextArticle>;
}

function pageLabelForArticle(article: JojoArticleDescriptor, pagesByNumber: Map<number, JojoCanonicalPage>): string {
  if (article.pageLabel) return article.pageLabel;
  if (typeof article.page === "number") {
    return pagesByNumber.get(article.page)?.label || `第 ${article.page} 版`;
  }
  return "";
}

export function PeriodicalTextReader({
  publicationLabel,
  issueLabel,
  manifest,
  articles,
  pages,
  loading,
  error,
  selectedArticleId,
  onSelectArticle,
  loadArticle,
}: PeriodicalTextReaderProps) {
  const sortedArticles = useMemo(
    () => [...articles].sort((left, right) => left.order - right.order),
    [articles],
  );
  const pagesByNumber = useMemo(() => {
    const map = new Map<number, JojoCanonicalPage>();
    for (const page of pages) {
      if (typeof page.number === "number") map.set(page.number, page);
    }
    return map;
  }, [pages]);

  const firstSelectableId = useMemo(
    () => sortedArticles.find((article) => article.status === "available")?.id || sortedArticles[0]?.id || "",
    [sortedArticles],
  );
  const [internalArticleId, setInternalArticleId] = useState(firstSelectableId);
  const activeArticleId = selectedArticleId || internalArticleId || firstSelectableId;

  useEffect(() => {
    setInternalArticleId(firstSelectableId);
  }, [firstSelectableId, manifest?.itemId]);

  const selectArticle = (articleId: string) => {
    setInternalArticleId(articleId);
    onSelectArticle?.(articleId);
  };

  const activeIndex = sortedArticles.findIndex((item) => item.id === activeArticleId);
  const activeDescriptor = activeIndex >= 0 ? sortedArticles[activeIndex] : undefined;

  const [articleState, setArticleState] = useState<{
    id: string;
    loaded: LoadedArchiveTextArticle | null;
    loading: boolean;
    error: string | null;
  }>({ id: "", loaded: null, loading: false, error: null });

  useEffect(() => {
    if (!manifest || !activeDescriptor) {
      setArticleState({ id: "", loaded: null, loading: false, error: null });
      return;
    }
    if (activeDescriptor.status !== "available" || !activeDescriptor.object) {
      setArticleState({
        id: activeDescriptor.id,
        loaded: null,
        loading: false,
        error: activeDescriptor.status === "rejected" ? "该篇文章暂未通过审核" : "该篇文章暂无正文文本",
      });
      return;
    }
    const controller = new AbortController();
    setArticleState({ id: activeDescriptor.id, loaded: null, loading: true, error: null });
    void loadArticle(activeDescriptor.id, controller.signal).then(
      (loaded) => {
        if (!controller.signal.aborted) {
          setArticleState({ id: activeDescriptor.id, loaded, loading: false, error: null });
        }
      },
      (reason: unknown) => {
        if (!controller.signal.aborted) {
          setArticleState({
            id: activeDescriptor.id,
            loaded: null,
            loading: false,
            error: reason instanceof Error ? reason.message : String(reason),
          });
        }
      },
    );
    return () => controller.abort();
  }, [activeDescriptor, loadArticle, manifest]);

  const rendered = useMemo(() => {
    const loaded = articleState.loaded;
    if (!loaded || loaded.descriptor.id !== activeArticleId) return null;
    return renderedChapter(loaded.fragment, loaded.assetUrls);
  }, [activeArticleId, articleState.loaded]);

  if (loading) {
    return <ReadingLoadingState kind="periodical" status="正在加载本期文章目录" fullscreen />;
  }

  if (error) {
    return <EmptyState title="本期文本加载失败" description={error} />;
  }

  if (!manifest || sortedArticles.length === 0) {
    return <EmptyState title="本期暂无文章文本" description={`${publicationLabel} ${issueLabel} 暂未收录可阅读的文章正文。`} />;
  }

  const availableCount = sortedArticles.filter((article) => article.status === "available").length;
  const activePageLabel = activeDescriptor ? pageLabelForArticle(activeDescriptor, pagesByNumber) : "";
  const prevArticle = activeIndex > 0 ? sortedArticles[activeIndex - 1] : null;
  const nextArticle = activeIndex >= 0 && activeIndex < sortedArticles.length - 1 ? sortedArticles[activeIndex + 1] : null;
  const loadedFragment = articleState.loaded?.fragment;
  const showTitle = Boolean(
    rendered && loadedFragment && shouldRenderChapterTitle(loadedFragment, rendered.bodyHtml),
  );

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 border border-rule bg-paper md:flex-row md:gap-0" data-periodical-text-reader>
      <aside className="border-b border-rule md:w-72 md:shrink-0 md:border-b-0 md:border-r">
        <div className="border-b border-rule px-4 py-3">
          <p className="m-0 text-xs font-bold tracking-wider text-red">本期篇目</p>
          <p className="mt-1 mb-0 text-xs text-muted">
            {publicationLabel} · {issueLabel}（共 {availableCount}/{sortedArticles.length} 篇可读）
          </p>
        </div>
        <ul className="m-0 max-h-72 list-none overflow-y-auto p-0 md:max-h-[calc(100vh-12rem)]" aria-label="文章列表">
          {sortedArticles.map((article) => {
            const selected = article.id === activeArticleId;
            const unavailable = article.status !== "available";
            const pageTag = pageLabelForArticle(article, pagesByNumber);
            return (
              <li key={article.id} className="border-b border-rule last:border-b-0">
                <button
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  data-article-option={article.id}
                  onClick={() => selectArticle(article.id)}
                  className={`block w-full px-4 py-2.5 text-left transition-colors ${
                    selected
                      ? "bg-red text-paper"
                      : unavailable
                        ? "text-muted hover:bg-red/5"
                        : "text-ink hover:bg-red/10 hover:text-red"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className={selected ? "text-paper/85" : "text-muted"}>
                      {pageTag || `第 ${article.order} 篇`}
                    </span>
                    {unavailable && (
                      <span className={selected ? "text-paper/85" : "text-muted"}>
                        {article.status === "rejected" ? "暂不可用" : "缺正文"}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 line-clamp-2 text-sm font-medium leading-snug">
                    {article.title || `第 ${article.order} 篇`}
                  </div>
                  {article.authors && article.authors.length > 0 && (
                    <div className={`mt-1 truncate text-xs ${selected ? "text-paper/80" : "text-muted"}`}>
                      {article.authors.join(" / ")}
                    </div>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <article className="min-w-0 flex-1 px-5 py-6 sm:px-8 sm:py-8">
        {articleState.loading ? (
          <ReadingLoadingState kind="periodical" status="正在读取文章正文" spacingClassName="py-12" className="mx-auto max-w-sm" />
        ) : articleState.error ? (
          <EmptyState title={activeDescriptor?.title || "暂无文章正文"} description={articleState.error} />
        ) : rendered && activeDescriptor ? (
          <div className="mx-auto max-w-2xl">
            <header className="mb-6 border-b border-rule pb-4">
              {(activePageLabel || activeDescriptor.authors?.length) && (
                <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
                  {activePageLabel && <span>{activePageLabel}</span>}
                  {activeDescriptor.authors?.length ? (
                    <span>作者：{activeDescriptor.authors.join("、")}</span>
                  ) : null}
                </div>
              )}
              {showTitle && (
                <h2
                  className="m-0 font-serif text-xl font-bold leading-snug text-ink sm:text-2xl"
                  dangerouslySetInnerHTML={{ __html: rendered.titleHtml || activeDescriptor.title }}
                />
              )}
            </header>
            <div
              className="font-serif text-base leading-8 text-ink [&>p]:mb-4 [&>figure]:my-6 [&_img]:max-w-full"
              dangerouslySetInnerHTML={{ __html: rendered.bodyHtml }}
            />
            <nav className="mt-10 flex flex-col items-stretch gap-3 border-t border-rule pt-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4" aria-label="上下篇导航">
              {prevArticle ? (
                <button
                  type="button"
                  onClick={() => selectArticle(prevArticle.id)}
                  className="min-w-0 max-w-full truncate border border-rule-dark bg-paper px-3 py-1.5 text-left text-ink transition-colors hover:border-red hover:text-red sm:max-w-[48%]"
                >
                  ← {prevArticle.title}
                </button>
              ) : <span className="hidden sm:block" />}
              {nextArticle ? (
                <button
                  type="button"
                  onClick={() => selectArticle(nextArticle.id)}
                  className="min-w-0 max-w-full truncate border border-rule-dark bg-paper px-3 py-1.5 text-right text-ink transition-colors hover:border-red hover:text-red sm:max-w-[48%]"
                >
                  {nextArticle.title} →
                </button>
              ) : <span className="hidden sm:block" />}
            </nav>
          </div>
        ) : null}
      </article>
    </div>
  );
}
