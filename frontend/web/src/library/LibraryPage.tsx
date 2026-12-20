import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  collectAvailableThemeTags,
  type JojoDatasetItemSummary,
} from "@jojo/content";
import { LoadingSpinner, Select } from "@jojo/ui";
import { useAccountSessionStore } from "../account/session";
import { useLibraryVisibility } from "./preferencesStore";
import { loadBookshelf, setBookshelf, type BookshelfEntry } from "../rag/readerData";
import { safeReaderReturnPath, withReaderReturnTo } from "../rag/readerNavigation";
import { BookCover } from "./BookCover";
import { bookCoverTone } from "./bookCatalog";
import { fuzzyBookTitleScore } from "./bookSearch";
import type { PeriodicalEntry } from "./catalog";
import { DatasetDetailView } from "./DatasetDetailView";
import {
  PERIODICAL_BOOKSHELF_ITEM_ID,
  buildLibraryCatalog,
  loadLibraryCatalog,
  loadLibraryDatasetDetail,
  themeBadgeToneClass,
  type LibraryCatalogItem,
} from "./libraryApi";

type LibraryTypeFilter = "all" | "periodical" | "newspaper" | "magazine" | "book";

function normalizedTypeFilter(value: string | null): LibraryTypeFilter {
  if (value === "newspaper" || value === "magazine" || value === "book" || value === "periodical") {
    return value;
  }
  return "all";
}

function normalizedThemeParam(value: string | null): string {
  return (value || "").trim();
}

function matchesTypeFilter(item: LibraryCatalogItem, filter: LibraryTypeFilter): boolean {
  if (filter === "all") return true;
  if (filter === "newspaper") return item.tags.types.includes("报纸") || item.type === "newspaper";
  if (filter === "magazine") return item.tags.types.includes("期刊") || item.type === "magazine";
  if (filter === "periodical") {
    return item.type === "newspaper"
      || item.type === "magazine"
      || item.tags.types.includes("报纸")
      || item.tags.types.includes("期刊");
  }
  return item.tags.types.includes("图书") || item.type === "book" || item.type === "book-series";
}

export function LibraryPage({ periodicals = [] }: { periodicals?: readonly PeriodicalEntry[] }) {
  const { datasetId } = useParams<{ datasetId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [catalogItems, setCatalogItems] = useState<LibraryCatalogItem[]>(() => (
    periodicals.length > 0 ? buildLibraryCatalog([], periodicals) : []
  ));
  const [libraryQuery, setLibraryQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [shelfItems, setShelfItems] = useState<BookshelfEntry[]>([]);
  const [shelfBusyKey, setShelfBusyKey] = useState("");
  const [shelfError, setShelfError] = useState("");
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [catalogRequest, setCatalogRequest] = useState(0);

  const accountInitialized = useAccountSessionStore((state) => state.initialized);
  const userId = useAccountSessionStore((state) => state.userId);
  const signedIn = Boolean(userId);
  const bookVisible = useLibraryVisibility(signedIn);
  const includePeriodicals = periodicals.length > 0;

  const activeType = includePeriodicals ? normalizedTypeFilter(searchParams.get("type")) : "book";
  const requestedTheme = normalizedThemeParam(searchParams.get("theme"));
  const returnToBeforeDetail = safeReaderReturnPath(searchParams.get("returnTo"));

  const visibleByType = useMemo(
    () => catalogItems.filter((item) => bookVisible(item) && matchesTypeFilter(item, activeType)),
    [activeType, bookVisible, catalogItems],
  );
  const availableThemes = useMemo(
    () => (activeType === "all" ? [] : collectAvailableThemeTags(visibleByType)),
    [activeType, visibleByType],
  );
  const showThemeFilter = activeType !== "all" && availableThemes.length > 0;
  const activeTheme = showThemeFilter && requestedTheme && availableThemes.includes(requestedTheme)
    ? requestedTheme
    : "";

  useEffect(() => {
    let active = true;
    setLoading(true);
    setCatalogError("");
    if (includePeriodicals) {
      setCatalogItems((current) => (current.length > 0 ? current : buildLibraryCatalog([], periodicals)));
    }
    void loadLibraryCatalog(periodicals)
      .then((items) => {
        if (active) setCatalogItems(items);
      })
      .catch(() => {
        if (active) {
          if (includePeriodicals) {
            setCatalogItems((current) => (current.length > 0 ? current : buildLibraryCatalog([], periodicals)));
          }
          setCatalogError(includePeriodicals
            ? "馆藏目录暂时无法载入，请检查网络后重试。"
            : "书籍目录暂时无法载入，请稍后重试。");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [catalogRequest, includePeriodicals, periodicals]);

  useEffect(() => {
    setShelfItems([]);
    setShelfError("");
    if (!userId) return;
    let active = true;
    void loadBookshelf()
      .then((items) => {
        if (!active) return;
        setShelfItems(items);
        setShelfError("");
      })
      .catch(() => {
        if (active) setShelfError("书架暂时无法载入。");
      });
    return () => { active = false; };
  }, [userId]);

  const updateFilters = useCallback((patch: Partial<{
    type: LibraryTypeFilter;
    theme: string;
  }>) => {
    const next = new URLSearchParams(searchParams);
    const nextType = patch.type ?? activeType;
    const nextTheme = patch.theme !== undefined
      ? patch.theme
      : (patch.type !== undefined && patch.type !== activeType ? "" : activeTheme);
    if (nextType === "all" || !includePeriodicals) next.delete("type");
    else next.set("type", nextType);
    if (!nextTheme || nextType === "all") next.delete("theme");
    else next.set("theme", nextTheme);
    setSearchParams(next);
  }, [activeTheme, activeType, includePeriodicals, searchParams, setSearchParams]);

  function dismissSearchKeyboard() {
    const input = searchInputRef.current;
    if (input && document.activeElement === input) input.blur();
  }

  function requireShelfAccess(): boolean {
    if (!userId) {
      const returnTo = `${location.pathname}${location.search}`;
      navigate(`/account?returnTo=${encodeURIComponent(returnTo)}`);
      return false;
    }
    return true;
  }

  async function updateShelf(entry: BookshelfEntry, added: boolean) {
    setShelfItems((items) => (added
      ? [entry, ...items.filter((item) => !(item.datasetId === entry.datasetId && item.itemId === entry.itemId))]
      : items.filter((item) => !(item.datasetId === entry.datasetId && item.itemId === entry.itemId))));
    setShelfError("");
    try {
      await setBookshelf({ ...entry, added });
    } catch {
      setShelfError("书架操作失败，请稍后重试。");
    } finally {
      setShelfBusyKey("");
    }
  }

  async function togglePeriodicalShelf(periodical: LibraryCatalogItem) {
    if (!requireShelfAccess()) return;
    const existing = shelfItems.find((item) => (
      item.datasetId === periodical.datasetId && item.itemId === PERIODICAL_BOOKSHELF_ITEM_ID
    ));
    setShelfBusyKey(`book:${periodical.datasetId}`);
    await updateShelf(
      existing ?? {
        datasetId: periodical.datasetId,
        itemId: PERIODICAL_BOOKSHELF_ITEM_ID,
        title: periodical.title || periodical.datasetId,
      },
      !existing,
    );
  }

  async function toggleSingleBookShelf(book: LibraryCatalogItem) {
    if (!requireShelfAccess()) return;
    const existing = shelfItems.find((item) => item.datasetId === book.datasetId);
    if (existing) {
      setShelfBusyKey(`book:${book.datasetId}`);
      await updateShelf(existing, false);
      return;
    }
    setShelfBusyKey(`book:${book.datasetId}`);
    setShelfError("");
    try {
      const detail = await loadLibraryDatasetDetail(book);
      if (detail.items.length !== 1) {
        setShelfBusyKey("");
        setShelfError("分册目录已更新，请在详情页选择要加入的分册。");
        return;
      }
      const source = detail.items[0]!;
      await updateShelf({
        datasetId: book.datasetId,
        itemId: source.itemKey || source.itemId,
        title: source.title || book.title || "未命名书籍",
      }, true);
    } catch {
      setShelfBusyKey("");
      setShelfError("书架操作失败，请稍后重试。");
    }
  }

  async function toggleDetailItemShelf(item: JojoDatasetItemSummary) {
    if (!datasetId || !requireShelfAccess()) return;
    const itemKey = item.itemKey || item.itemId;
    const existing = shelfItems.find((row) => (
      row.datasetId === datasetId && (row.itemId === itemKey || row.itemId === item.itemId)
    ));
    setShelfBusyKey(`source:${datasetId}:${itemKey}`);
    await updateShelf(
      existing ?? {
        datasetId,
        itemId: itemKey,
        title: item.title || "未命名书籍",
      },
      !existing,
    );
  }

  const visibleEntries = useMemo(() => {
    const needle = libraryQuery.trim().toLocaleLowerCase("zh-CN");
    return visibleByType.filter((item) => {
      if (activeTheme && !item.tags.themes.includes(activeTheme)) return false;
      if (!needle) return true;
      if (Number.isFinite(fuzzyBookTitleScore(item.title, libraryQuery))) return true;
      if (item.description && item.description.toLocaleLowerCase("zh-CN").includes(needle)) return true;
      if (item.authors?.some((author) => author.toLocaleLowerCase("zh-CN").includes(needle))) return true;
      if (item.tags.themes.some((theme) => theme.toLocaleLowerCase("zh-CN").includes(needle))) return true;
      if (item.tags.labels.some((label) => label.toLocaleLowerCase("zh-CN").includes(needle))) return true;
      return Boolean(item.publisher && item.publisher.toLocaleLowerCase("zh-CN").includes(needle));
    });
  }, [activeTheme, libraryQuery, visibleByType]);

  const selectedEntry = datasetId
    ? catalogItems.find((item) => item.datasetId === datasetId)
    : undefined;

  const typeButtons: Array<{ id: LibraryTypeFilter; label: string }> = includePeriodicals
    ? [
      { id: "all", label: "全部类型" },
      { id: "newspaper", label: "报纸" },
      { id: "magazine", label: "期刊" },
      { id: "book", label: "图书" },
    ]
    : [{ id: "book", label: "图书" }];

  const activeTypeLabel = activeType === "periodical"
    ? "报刊"
    : (typeButtons.find((item) => item.id === activeType)?.label ?? "全部馆藏");
  const headingTitle = activeTheme
    || (activeType === "all" ? "全部馆藏" : activeTypeLabel);

  return (
    <main className="app-library" onTouchMove={dismissSearchKeyboard}>
      <aside className={datasetId ? "library-types is-detail" : "library-types"} aria-label="馆藏分类">
        <div className="library-nav-section library-nav-types" role="group" aria-label="资料类型">
          <span className="library-nav-label">资料类型</span>
          {typeButtons.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={Boolean(datasetId)}
              aria-pressed={activeType === item.id}
              className={!datasetId && activeType === item.id ? "is-selected" : undefined}
              onClick={() => updateFilters({ type: item.id })}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {showThemeFilter && (
          <div className="library-nav-section library-nav-section-divider library-nav-categories" role="group" aria-label="分类">
            <span className="library-nav-label">分类</span>
            <button
              type="button"
              disabled={Boolean(datasetId)}
              aria-pressed={!activeTheme}
              className={!datasetId && !activeTheme ? "is-selected" : undefined}
              onClick={() => updateFilters({ theme: "" })}
            >
              <span>全部分类</span>
            </button>
            {availableThemes.map((theme) => (
              <button
                key={theme}
                type="button"
                disabled={Boolean(datasetId)}
                aria-pressed={activeTheme === theme}
                className={!datasetId && activeTheme === theme ? "is-selected" : undefined}
                onClick={() => updateFilters({ theme: activeTheme === theme ? "" : theme })}
              >
                <span>{theme}</span>
              </button>
            ))}
          </div>
        )}
      </aside>

      <section className="library-main" aria-label={selectedEntry?.title || "馆藏列表"}>
        {datasetId ? (
          <DatasetDetailView
            entry={selectedEntry}
            catalogLoading={loading}
            backHref={returnToBeforeDetail || "/library"}
            shelfItems={shelfItems}
            shelfBusyKey={shelfBusyKey}
            shelfError={shelfError}
            onToggleShelf={toggleDetailItemShelf}
            onTogglePeriodicalShelf={togglePeriodicalShelf}
          />
        ) : (
          <>
            <div className="library-toolbar-head">
              <div className="library-toolbar-title">
                <h1>{headingTitle}</h1>
              </div>

              <div className="library-toolbar-controls">
                {showThemeFilter && (
                  <div className="library-mobile-category">
                    <Select
                      ariaLabel="分类"
                      prefix="分类"
                      className="library-toolbar-select"
                      value={activeTheme}
                      options={[
                        { value: "", label: "全部分类" },
                        ...availableThemes.map((theme) => ({ value: theme, label: theme })),
                      ]}
                      onChange={(value) => updateFilters({ theme: value })}
                    />
                  </div>
                )}
                <form
                  className="app-search-box library-filter"
                  role="search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    dismissSearchKeyboard();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg>
                  <label className="sr-only" htmlFor="library-filter-input">搜索馆藏</label>
                  <input
                    ref={searchInputRef}
                    id="library-filter-input"
                    type="search"
                    value={libraryQuery}
                    onChange={(event) => setLibraryQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") dismissSearchKeyboard();
                    }}
                    placeholder={includePeriodicals ? "搜索报刊、书名或简介" : "搜索书名或简介"}
                  />
                  {libraryQuery && (
                    <button type="button" onClick={() => setLibraryQuery("")} aria-label="清空馆藏搜索">清除</button>
                  )}
                </form>
              </div>
            </div>

            {catalogError && (
              <div className="library-notice">
                <p role="alert">{catalogError}</p>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => setCatalogRequest((request) => request + 1)}
                >
                  重新载入
                </button>
              </div>
            )}
            {shelfError && <p className="library-notice" role="status">{shelfError}</p>}
            {loading && (
              <div className="library-loading" role="status">
                <LoadingSpinner text="正在整理馆藏" />
              </div>
            )}

            {(!loading || visibleEntries.length > 0) && (
              <div className="cover-grid">
                {visibleEntries.map((item) => {
                  const isPeriodical = item.type === "newspaper" || item.type === "magazine";
                  const itemCount = item.itemCount ?? 0;
                  const isSingleBook = !isPeriodical && itemCount === 1;
                  const onShelf = shelfItems.some((shelf) => shelf.datasetId === item.datasetId);
                  const currentListUrl = `${location.pathname}${location.search}`;
                  const cardHref = withReaderReturnTo(
                    `/library/${encodeURIComponent(item.datasetId)}`,
                    currentListUrl,
                  );
                  const metaLine = [
                    item.yearsLabel,
                    item.authors?.[0],
                    !isPeriodical && itemCount > 1 ? `${itemCount} 册` : "",
                  ].filter(Boolean).join(" · ");
                  const cardThemes = item.tags.themes;
                  const cardLabels = item.tags.labels;
                  const showTypeTag = activeType === "all"
                    && (isPeriodical || (cardThemes.length === 0 && cardLabels.length === 0));
                  const typeTag = showTypeTag
                    ? (item.tags.types[0] || (item.type === "newspaper" ? "报纸" : item.type === "magazine" ? "期刊" : "图书"))
                    : "";
                  const hasCardTags = cardThemes.length > 0 || cardLabels.length > 0 || Boolean(typeTag);

                  return (
                    <article key={item.datasetId} className="cover-card-shell">
                      <Link className="cover-card" to={cardHref}>
                        <BookCover
                          title={item.title}
                          tone={bookCoverTone(item.datasetId)}
                          datasetId={item.datasetId}
                          coverObject={item.coverObject}
                          coverSha256={item.coverSha256}
                          fallbackImage={item.fallbackImage}
                          disableBookCoverLookup={isPeriodical}
                        />
                        <strong>{item.title}</strong>
                        {metaLine ? <small className="library-card-meta">{metaLine}</small> : null}
                        {hasCardTags && (
                          <div className="library-card-tags">
                            {typeTag ? (
                              <span className="library-badge is-tone-neutral">{typeTag}</span>
                            ) : null}
                            {cardThemes.map((theme) => (
                              <span key={`theme:${theme}`} className={`library-badge ${themeBadgeToneClass(theme)}`}>{theme}</span>
                            ))}
                            {cardLabels.map((label) => (
                              <span key={`label:${label}`} className="library-badge is-tone-neutral">{label}</span>
                            ))}
                          </div>
                        )}
                      </Link>
                      {(isSingleBook || isPeriodical) ? (
                        <button
                          type="button"
                          className={`shelf-toggle${onShelf ? " is-shelved" : ""}`}
                          aria-label={`${onShelf ? "移出书架" : userId ? "加入书架" : "登录后加入书架"}：${item.title}`}
                          disabled={!accountInitialized || shelfBusyKey === `book:${item.datasetId}`}
                          onClick={() => void (isPeriodical ? togglePeriodicalShelf(item) : toggleSingleBookShelf(item))}
                        >
                          {!accountInitialized || shelfBusyKey === `book:${item.datasetId}`
                            ? "处理中…"
                            : onShelf
                              ? "已在书架"
                              : userId
                                ? "+ 书架"
                                : "登录后加入"}
                        </button>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}

            {!loading && !catalogError && visibleEntries.length === 0 && (
              <p className="library-empty">没有找到匹配的资料。</p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
