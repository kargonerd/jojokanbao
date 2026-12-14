import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  JOJO_PERIOD_DEFINITIONS,
  JOJO_THEME_TAGS,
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
  buildLibraryCatalog,
  formatCardSecondaryTag,
  loadLibraryCatalog,
  loadLibraryDatasetDetail,
  themeBadgeToneClass,
  type LibraryCatalogItem,
} from "./libraryApi";

type LibraryTypeFilter = "all" | "periodical" | "newspaper" | "magazine" | "book";
type LibrarySortMode = "default" | "yearAsc" | "yearDesc" | "title";

function normalizedTypeFilter(value: string | null): LibraryTypeFilter {
  if (value === "newspaper" || value === "magazine" || value === "book" || value === "periodical") {
    return value;
  }
  return "all";
}

function normalizedTheme(value: string | null): string {
  return value && JOJO_THEME_TAGS.includes(value as (typeof JOJO_THEME_TAGS)[number]) ? value : "";
}

function normalizedPeriod(value: string | null): string {
  return value && JOJO_PERIOD_DEFINITIONS.some((item) => item.id === value) ? value : "";
}

function normalizedSort(value: string | null): LibrarySortMode {
  return value === "yearAsc" || value === "yearDesc" || value === "title" ? value : "default";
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
  return item.tags.types.includes("图书文献") || item.type === "book" || item.type === "book-series";
}

function startYearOf(item: LibraryCatalogItem): number {
  return item.yearRange?.[0] ?? Number.POSITIVE_INFINITY;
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
  const activeTheme = normalizedTheme(searchParams.get("theme"));
  const activePeriod = normalizedPeriod(searchParams.get("period"));
  const activeSort = normalizedSort(searchParams.get("sort"));
  const returnToBeforeDetail = safeReaderReturnPath(searchParams.get("returnTo"));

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
    period: string;
    sort: LibrarySortMode;
  }>) => {
    const next = new URLSearchParams(searchParams);
    const nextType = patch.type ?? activeType;
    const nextTheme = patch.theme ?? activeTheme;
    const nextPeriod = patch.period ?? activePeriod;
    const nextSort = patch.sort ?? activeSort;
    if (nextType === "all" || !includePeriodicals) next.delete("type");
    else next.set("type", nextType);
    if (!nextTheme) next.delete("theme");
    else next.set("theme", nextTheme);
    if (!nextPeriod) next.delete("period");
    else next.set("period", nextPeriod);
    if (nextSort === "default") next.delete("sort");
    else next.set("sort", nextSort);
    setSearchParams(next);
  }, [activePeriod, activeSort, activeTheme, activeType, includePeriodicals, searchParams, setSearchParams]);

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
    const filtered = catalogItems.filter((item) => {
      if (!bookVisible(item)) return false;
      if (!matchesTypeFilter(item, activeType)) return false;
      if (activeTheme && !item.tags.themes.includes(activeTheme)) return false;
      if (activePeriod && !item.tags.periods.includes(activePeriod)) return false;
      if (!needle) return true;
      if (Number.isFinite(fuzzyBookTitleScore(item.title, libraryQuery))) return true;
      if (item.description && item.description.toLocaleLowerCase("zh-CN").includes(needle)) return true;
      if (item.authors?.some((author) => author.toLocaleLowerCase("zh-CN").includes(needle))) return true;
      return Boolean(item.publisher && item.publisher.toLocaleLowerCase("zh-CN").includes(needle));
    });

    if (activeSort === "title") {
      return [...filtered].sort((left, right) => left.title.localeCompare(right.title, "zh-CN"));
    }
    if (activeSort === "yearAsc") {
      return [...filtered].sort((left, right) => {
        const diff = startYearOf(left) - startYearOf(right);
        return diff !== 0 ? diff : left.title.localeCompare(right.title, "zh-CN");
      });
    }
    if (activeSort === "yearDesc") {
      return [...filtered].sort((left, right) => {
        const leftYear = itemYearForDesc(left);
        const rightYear = itemYearForDesc(right);
        const diff = rightYear - leftYear;
        return diff !== 0 ? diff : left.title.localeCompare(right.title, "zh-CN");
      });
    }
    return filtered;
  }, [activePeriod, activeSort, activeTheme, activeType, bookVisible, catalogItems, libraryQuery]);

  const selectedEntry = datasetId
    ? catalogItems.find((item) => item.datasetId === datasetId)
    : undefined;

  const typeButtons: Array<{ id: LibraryTypeFilter; label: string }> = includePeriodicals
    ? [
      { id: "all", label: "全部类型" },
      { id: "newspaper", label: "报纸" },
      { id: "magazine", label: "期刊" },
      { id: "book", label: "图书文献" },
    ]
    : [{ id: "book", label: "图书文献" }];

  return (
    <main className="app-library" onTouchMove={dismissSearchKeyboard}>
      <aside className="library-types" aria-label="馆藏分类">
        <div className="library-nav-section" role="group" aria-label="主题分类">
          <span className="library-nav-label">主题领域</span>
          <button
            type="button"
            disabled={Boolean(datasetId)}
            aria-pressed={!activeTheme}
            className={!datasetId && !activeTheme ? "is-selected" : undefined}
            onClick={() => updateFilters({ theme: "" })}
          >
            <span>全部馆藏</span>
          </button>
          {JOJO_THEME_TAGS.map((theme) => (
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

        <div className="library-nav-section library-nav-section-divider" role="group" aria-label="资料类型">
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
          />
        ) : (
          <>
            <div className="library-toolbar-head">
              <div className="library-toolbar-title">
                <h1>{activeTheme || "全部馆藏"}</h1>
                {!loading && <small>共 {visibleEntries.length} 种</small>}
              </div>

              <div className="library-toolbar-controls">
                <Select
                  ariaLabel="历史时期"
                  prefix="时期"
                  value={activePeriod}
                  options={[
                    { value: "", label: "全部时期" },
                    ...JOJO_PERIOD_DEFINITIONS.map((period) => ({ value: period.id, label: period.id })),
                  ]}
                  onChange={(value) => updateFilters({ period: value })}
                  className="library-toolbar-select"
                  menuClassName="min-w-full w-max max-w-[260px]"
                />

                <Select
                  ariaLabel="排序"
                  prefix="排序"
                  value={activeSort}
                  options={[
                    { value: "default", label: "推荐排序" },
                    { value: "yearAsc", label: "年代升序" },
                    { value: "yearDesc", label: "年代降序" },
                    { value: "title", label: "按标题排序" },
                  ]}
                  onChange={(value) => updateFilters({ sort: normalizedSort(value) })}
                  className="library-toolbar-select"
                />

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
                  const primaryTheme = activeTheme && item.tags.themes.includes(activeTheme)
                    ? activeTheme
                    : (item.tags.themes[0] || "");
                  const secondaryTag = formatCardSecondaryTag(item.capabilities, item.type, item.tags.types);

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
                        />
                        <strong>{item.title}</strong>
                        {metaLine ? <small className="library-card-meta">{metaLine}</small> : null}
                        {(primaryTheme || secondaryTag) && (
                          <div className="library-card-tags">
                            {primaryTheme ? (
                              <span className={`library-badge ${themeBadgeToneClass(primaryTheme)}`}>{primaryTheme}</span>
                            ) : null}
                            {secondaryTag ? (
                              <span className="library-badge is-tone-neutral">{secondaryTag}</span>
                            ) : null}
                          </div>
                        )}
                      </Link>
                      {isSingleBook ? (
                        <button
                          type="button"
                          className={`shelf-toggle${onShelf ? " is-shelved" : ""}`}
                          aria-label={`${onShelf ? "移出书架" : userId ? "加入书架" : "登录后加入书架"}：${item.title}`}
                          disabled={!accountInitialized || shelfBusyKey === `book:${item.datasetId}`}
                          onClick={() => void toggleSingleBookShelf(item)}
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

function itemYearForDesc(item: LibraryCatalogItem): number {
  if (item.yearRange?.[0] !== undefined) return item.yearRange[0];
  return Number.NEGATIVE_INFINITY;
}
