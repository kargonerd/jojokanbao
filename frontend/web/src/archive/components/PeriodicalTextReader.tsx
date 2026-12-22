import { useEffect, useMemo, useRef, useState } from "react";
import { renderedChapter, shouldRenderChapterTitle } from "@jojo/content/book-renderer";
import { EmptyState } from "@jojo/ui";
import type { JojoArticleDescriptor, JojoCanonicalPage, JojoItemManifest } from "@jojo/content";
import { ReadingLoadingState } from "../../reading/ReadingLoadingState";
import { ReaderSelfSelection } from "../../reading/ReaderSelfSelection";
import type { LoadedArchiveTextArticle } from "../useArchiveTextIssue";
import "./PeriodicalTextReader.css";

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
  tocOpen?: boolean;
  onTocOpenChange?: (open: boolean) => void;
  isMobileViewport?: boolean;
}

const MOBILE_MEDIA_QUERY = "(max-width: 767px)";

function detectMobileViewport(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function pageLabelForArticle(article: JojoArticleDescriptor, pagesByNumber: Map<number, JojoCanonicalPage>): string {
  if (article.pageLabel) return article.pageLabel;
  if (typeof article.page === "number") {
    return pagesByNumber.get(article.page)?.label || `第 ${article.page} 版`;
  }
  return "";
}

function formatArticleIndex(order: number): string {
  return String(order).padStart(2, "0");
}

function CollapseSidebarIcon() {
  return (
    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M10 3 5 8l5 5" strokeLinecap="square" strokeLinejoin="miter" />
    </svg>
  );
}

function ExpandSidebarIcon() {
  return (
    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M6 3l5 5-5 5" strokeLinecap="square" strokeLinejoin="miter" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" strokeLinecap="square" />
    </svg>
  );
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
  tocOpen: controlledTocOpen,
  onTocOpenChange,
  isMobileViewport: controlledIsMobile,
}: PeriodicalTextReaderProps) {
  const visibleArticles = useMemo(
    () => (
      manifest?.datasetId === "rmrb"
        ? articles.filter((article) => article.status === "available" && Boolean(article.object))
        : articles
    ),
    [articles, manifest?.datasetId],
  );
  const sortedArticles = useMemo(
    () => [...visibleArticles].sort((left, right) => left.order - right.order),
    [visibleArticles],
  );
  const pagesByNumber = useMemo(() => {
    const map = new Map<number, JojoCanonicalPage>();
    for (const page of pages) {
      if (typeof page.number === "number") map.set(page.number, page);
    }
    return map;
  }, [pages]);

  const [detectedMobile, setDetectedMobile] = useState(detectMobileViewport);
  const isMobile = controlledIsMobile ?? detectedMobile;

  useEffect(() => {
    if (controlledIsMobile !== undefined || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setDetectedMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [controlledIsMobile]);

  const [internalTocOpen, setInternalTocOpen] = useState(() => !detectMobileViewport());
  const tocOpen = controlledTocOpen ?? internalTocOpen;
  const setTocOpen = (next: boolean) => {
    setInternalTocOpen(next);
    onTocOpenChange?.(next);
  };

  useEffect(() => {
    if (controlledTocOpen === undefined) {
      setInternalTocOpen(!isMobile);
    }
  }, [controlledTocOpen, isMobile]);

  const firstSelectableId = useMemo(
    () => sortedArticles.find((article) => article.status === "available")?.id || sortedArticles[0]?.id || "",
    [sortedArticles],
  );
  const [internalArticleId, setInternalArticleId] = useState(firstSelectableId);
  const validSelectedId = selectedArticleId && sortedArticles.some((item) => item.id === selectedArticleId)
    ? selectedArticleId
    : "";
  const validInternalId = internalArticleId && sortedArticles.some((item) => item.id === internalArticleId)
    ? internalArticleId
    : "";
  const activeArticleId = validSelectedId || validInternalId || firstSelectableId;
  const rootRef = useRef<HTMLDivElement>(null);
  const articleContentRef = useRef<HTMLDivElement>(null);
  const mobileSheetListRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    setInternalArticleId(firstSelectableId);
  }, [firstSelectableId, manifest?.itemId]);

  useEffect(() => {
    if (!isMobile || !tocOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTocOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    const frame = window.requestAnimationFrame(() => {
      const list = mobileSheetListRef.current;
      const activeItem = list?.querySelector<HTMLElement>('[aria-current="true"]');
      if (list && activeItem) {
        const top = activeItem.offsetTop - (list.clientHeight - activeItem.clientHeight) / 2;
        list.scrollTop = Math.max(0, top);
      }
    });
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.cancelAnimationFrame(frame);
    };
  }, [isMobile, tocOpen]);

  const selectArticle = (articleId: string) => {
    setInternalArticleId(articleId);
    onSelectArticle?.(articleId);
    if (isMobile) setTocOpen(false);
    const scrollContainer = rootRef.current?.closest<HTMLElement>("[data-reader-scroll-container]");
    if (scrollContainer && typeof scrollContainer.scrollTo === "function") {
      scrollContainer.scrollTo({ top: 0 });
    }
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

  const renderArticleItems = () => (
    sortedArticles.map((article) => {
      const selected = article.id === activeArticleId;
      const unavailable = article.status !== "available";
      const pageTag = pageLabelForArticle(article, pagesByNumber);
      return (
        <li key={article.id} className="border-b border-rule/80 last:border-b-0">
          <button
            type="button"
            aria-current={selected ? "true" : undefined}
            data-article-option={article.id}
            onClick={() => selectArticle(article.id)}
            className={`group flex w-full items-start gap-3 border-l-[3px] px-4 py-3 text-left transition-colors ${
              selected
                ? "border-l-red bg-red/[0.07] text-red"
                : unavailable
                  ? "border-l-transparent text-muted hover:bg-red/[0.03]"
                  : "border-l-transparent text-ink hover:bg-red/[0.04] hover:text-red"
            }`}
          >
            <span
              className={`mt-0.5 shrink-0 font-sans text-[11px] tabular-nums ${
                selected ? "font-bold text-red" : "text-muted"
              }`}
            >
              {pageTag || formatArticleIndex(article.order)}
            </span>
            <div className="min-w-0 flex-1">
              <div className={`line-clamp-2 text-sm leading-snug ${selected ? "font-bold text-red" : "font-medium"}`}>
                {article.title || `第 ${article.order} 篇`}
              </div>
              {(article.authors?.length || unavailable) && (
                <div className="mt-1 flex items-center gap-2 text-xs text-muted">
                  {article.authors && article.authors.length > 0 && (
                    <span className="min-w-0 truncate">{article.authors.join(" / ")}</span>
                  )}
                  {unavailable && (
                    <span className="shrink-0 border border-rule px-1 py-0 text-[10px]">
                      {article.status === "rejected" ? "暂不可用" : "缺正文"}
                    </span>
                  )}
                </div>
              )}
            </div>
          </button>
        </li>
      );
    })
  );

  return (
    <div
      ref={rootRef}
      className="mx-auto flex max-w-6xl flex-col bg-paper md:flex-row md:border md:border-rule"
      data-periodical-text-reader
    >
      {/* Desktop collapsible sidebar */}
      {!isMobile && tocOpen && (
        <aside
          aria-label="本期篇目"
          className="hidden md:sticky md:top-16 md:flex md:max-h-[calc(100vh-5rem)] md:w-72 md:shrink-0 md:flex-col md:self-start md:border-r md:border-rule"
        >
          <div className="flex items-start justify-between gap-2 border-b border-rule px-4 py-3">
            <div className="min-w-0">
              <p className="m-0 text-xs font-bold tracking-wider text-red">本期篇目</p>
              <p className="mt-1 mb-0 truncate text-xs text-muted">
                {publicationLabel} · {issueLabel}（{availableCount === sortedArticles.length ? `${sortedArticles.length} 篇` : `${availableCount}/${sortedArticles.length} 篇`}）
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTocOpen(false)}
              aria-label="收起本期篇目"
              title="收起本期篇目"
              className="inline-flex h-7 shrink-0 items-center gap-1 border border-rule px-2 text-xs text-muted transition-colors hover:border-red hover:text-red"
            >
              <CollapseSidebarIcon />
              <span>收起</span>
            </button>
          </div>
          <ul className="m-0 flex-1 list-none overflow-y-auto overscroll-y-contain p-0" aria-label="文章列表">
            {renderArticleItems()}
          </ul>
        </aside>
      )}

      {/* Mobile collapsible bottom sheet */}
      {isMobile && tocOpen && (
        <div className="fixed inset-0 z-[95] flex flex-col justify-end md:hidden">
          <button
            type="button"
            aria-label="关闭本期篇目"
            onClick={() => setTocOpen(false)}
            className="absolute inset-0 border-0 bg-ink/35 p-0"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="本期篇目"
            className="periodical-toc-sheet relative flex w-full flex-col border-t-2 border-red bg-paper shadow-[0_-10px_30px_rgba(32,32,28,0.18)]"
          >
            <div className="flex items-center justify-between gap-3 border-b border-rule px-5 py-3.5">
              <div className="min-w-0">
                <p className="m-0 text-xs font-bold tracking-wider text-red">本期篇目</p>
                <p className="mt-0.5 mb-0 truncate text-xs text-muted">
                  {publicationLabel} · {issueLabel}（{availableCount === sortedArticles.length ? `共 ${sortedArticles.length} 篇` : `共 ${availableCount}/${sortedArticles.length} 篇可读`}）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTocOpen(false)}
                aria-label="关闭本期篇目"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center border border-rule-dark bg-paper text-ink transition-colors hover:border-red hover:text-red"
              >
                <CloseIcon />
              </button>
            </div>
            <ul
              ref={mobileSheetListRef}
              className="m-0 flex-1 list-none overflow-y-auto overscroll-y-contain p-0 pb-[max(1rem,env(safe-area-inset-bottom))]"
              aria-label="文章列表"
            >
              {renderArticleItems()}
            </ul>
          </aside>
        </div>
      )}

      <article className="min-w-0 flex-1">
        {/* Compact 1-line summary bar when TOC is collapsed (default on mobile, optional on desktop) */}
        {(isMobile || !tocOpen) && (
          <div className="border-b border-rule bg-paper px-5 py-2.5 sm:px-8">
            <button
              type="button"
              onClick={() => setTocOpen(true)}
              aria-expanded={tocOpen}
              className="flex w-full items-center justify-between gap-3 border-0 bg-transparent p-0 text-left text-xs transition-colors hover:text-red"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 font-bold tracking-wider text-red">本期篇目</span>
                <span className="truncate text-muted">
                  第 {activeIndex >= 0 ? activeIndex + 1 : 1}/{sortedArticles.length} 篇 · {issueLabel}
                </span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 font-medium text-ink">
                <span>展开篇目</span>
                <ExpandSidebarIcon />
              </span>
            </button>
          </div>
        )}

        <div className="px-5 py-5 sm:px-8 sm:py-8">
          {articleState.loading ? (
            <ReadingLoadingState kind="periodical" status="正在读取文章正文" spacingClassName="py-12" className="mx-auto max-w-sm" />
          ) : articleState.error ? (
            <EmptyState title={activeDescriptor?.title || "暂无文章正文"} description={articleState.error} />
          ) : rendered && activeDescriptor ? (
            <div className={tocOpen && !isMobile ? "mx-auto max-w-2xl" : "mx-auto max-w-3xl"}>
              <div ref={articleContentRef} className="relative" data-periodical-article-content>
                <header className="mb-5 border-b border-rule pb-4 sm:mb-6">
                  {(activePageLabel || activeDescriptor.authors?.length) && (
                    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      {activePageLabel && <span>{activePageLabel}</span>}
                      {activeDescriptor.authors?.length ? (
                        <span>作者：{activeDescriptor.authors.join("、")}</span>
                      ) : null}
                    </div>
                  )}
                  {showTitle && (
                    <h2
                      className="m-0 font-serif text-[21px] font-bold leading-[1.4] text-ink sm:text-2xl"
                      dangerouslySetInnerHTML={{ __html: rendered.titleHtml || activeDescriptor.title }}
                    />
                  )}
                </header>
                <div
                  className="periodical-text-body font-serif text-base leading-8 text-ink"
                  dangerouslySetInnerHTML={{ __html: rendered.bodyHtml }}
                />
                {loadedFragment && loadedFragment.annotations.length > 0 && (
                  <section className="mt-10 border-t border-rule pt-6 text-sm leading-7 text-muted">
                    <h3 className="mb-4 text-xs font-bold tracking-wider text-red">本文注释</h3>
                    <ol className="m-0 list-none space-y-2 p-0">
                      {loadedFragment.annotations.map((note) => (
                        <li key={note.id} id={note.id} className="border-l border-rule pl-3">
                          <span className="mr-1.5 font-bold text-red">[{note.label || "注"}]</span>
                          <span>{note.body.value}</span>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
              </div>
              <ReaderSelfSelection
                contentRef={articleContentRef}
                resetKey={`${manifest.itemId}:${activeArticleId}`}
                correction={{
                  contentType: manifest.type === "book" ? "book" : "periodical",
                  contentId: manifest.itemId,
                  contentTitle: `${publicationLabel} ${issueLabel}`.trim(),
                  section: activeDescriptor.title,
                  screen: manifest.type === "book" ? "book_text" : "periodical_text",
                }}
              />
              <nav className="mt-10 grid grid-cols-1 gap-3 border-t border-rule pt-5 text-sm sm:grid-cols-2 sm:gap-4" aria-label="上下篇导航">
                {prevArticle ? (
                  <button
                    type="button"
                    onClick={() => selectArticle(prevArticle.id)}
                    className="group min-w-0 border border-rule-dark bg-paper px-3.5 py-2.5 text-left transition-colors hover:border-red"
                  >
                    <span className="block text-[11px] text-muted">上一篇</span>
                    <span className="mt-0.5 block truncate font-medium text-ink group-hover:text-red">
                      ← {prevArticle.title}
                    </span>
                  </button>
                ) : <span className="hidden sm:block" />}
                {nextArticle ? (
                  <button
                    type="button"
                    onClick={() => selectArticle(nextArticle.id)}
                    className="group min-w-0 border border-rule-dark bg-paper px-3.5 py-2.5 text-right transition-colors hover:border-red"
                  >
                    <span className="block text-[11px] text-muted">下一篇</span>
                    <span className="mt-0.5 block truncate font-medium text-ink group-hover:text-red">
                      {nextArticle.title} →
                    </span>
                  </button>
                ) : <span className="hidden sm:block" />}
              </nav>
            </div>
          ) : null}
        </div>
      </article>
    </div>
  );
}
