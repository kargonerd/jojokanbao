import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@jojo/ui";
import { useAccountSessionStore } from "../account/session";
import { BookCover } from "../library/BookCover";
import { bookCoverTone } from "../library/bookCatalog";
import { fuzzyBookTitleScore } from "../library/bookSearch";
import type { PeriodicalEntry } from "../library/catalog";
import { loadLibraryCatalog, type LibraryCatalogItem } from "../library/libraryApi";
import { useLibraryVisibility } from "../library/preferencesStore";
import { useRecentReadingStore, type RecentReadingItem } from "../library/recentReadingStore";
import { readerReturnState, withReaderReturnTo } from "../rag/readerNavigation";
import { dailyQuote } from "./dailyQuote";

function RecentCover({
  item,
  periodicals,
  catalogItems,
}: {
  item: RecentReadingItem;
  periodicals: readonly PeriodicalEntry[];
  catalogItems: readonly LibraryCatalogItem[];
}) {
  if (item.kind === "book") {
    const path = item.href.split("?")[0]?.split("/").filter(Boolean) ?? [];
    const datasetId = item.datasetId ?? (path[0] === "book" && path[1] ? decodeURIComponent(path[1]) : undefined);
    const itemKey = item.itemKey ?? (path[0] === "book" && path[2] ? decodeURIComponent(path[2]) : undefined);
    const catalogEntry = datasetId ? catalogItems.find((entry) => entry.datasetId === datasetId) : undefined;
    if (datasetId) {
      return (
        <BookCover
          className="recent-cover"
          title={item.title}
          tone={bookCoverTone(`${datasetId}:${itemKey ?? ""}`)}
          datasetId={datasetId}
          itemKey={itemKey}
          coverObject={catalogEntry?.coverObject}
          coverSha256={catalogEntry?.coverSha256}
          fallbackImage={catalogEntry?.fallbackImage}
        />
      );
    }
    return <div className="recent-cover recent-cover-book"><b>{item.title}</b></div>;
  }
  const publicationId = item.publicationId ?? item.id.replace(/^periodical:/, "");
  const publication = periodicals.find((entry) => entry.id === publicationId);
  const catalogEntry = catalogItems.find((entry) => entry.datasetId === publicationId);
  if (catalogEntry?.coverObject) {
    return (
      <BookCover
        className="recent-cover"
        title={item.title}
        tone={bookCoverTone(publicationId)}
        datasetId={publicationId}
        coverObject={catalogEntry.coverObject}
        coverSha256={catalogEntry.coverSha256}
        fallbackImage={publication?.image}
      />
    );
  }
  if (publication) {
    return (
      <div className="recent-cover recent-cover-image">
        <img src={publication.image} alt="" style={{ objectPosition: publication.imagePosition }} />
      </div>
    );
  }
  return (
    <div className="recent-cover recent-cover-paper">
      <b>{item.title}</b><small>{item.subtitle}</small><span /><span />
    </div>
  );
}

function recentReadingIdentity(item: RecentReadingItem): string {
  if (item.kind === "periodical") return `periodical:${item.publicationId ?? item.id}`;
  return `book:${item.title.normalize("NFKC").replaceAll(/\s+/gu, "").toLocaleLowerCase()}`;
}

function uniqueRecentReading(items: RecentReadingItem[]): RecentReadingItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const identity = recentReadingIdentity(item);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function recentBookDatasetId(item: RecentReadingItem): string | undefined {
  if (item.kind !== "book") return undefined;
  if (item.datasetId) return item.datasetId;
  const path = item.href.split("?")[0]?.split("/").filter(Boolean) ?? [];
  return path[0] === "book" && path[1] ? decodeURIComponent(path[1]) : undefined;
}

function entryKindBadge(item: LibraryCatalogItem): string {
  if (item.tags.types.includes("报纸") || item.type === "newspaper") return "报纸";
  if (item.tags.types.includes("期刊") || item.type === "magazine") return "期刊";
  return "图书";
}

export function HomePage({ periodicals = [] }: { periodicals?: readonly PeriodicalEntry[] }) {
  const location = useLocation();
  const [query, setQuery] = useState("");
  const [catalogItems, setCatalogItems] = useState<LibraryCatalogItem[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<"loading" | "ready" | "error">("loading");
  const [catalogRequest, setCatalogRequest] = useState(0);
  const [resultsOpen, setResultsOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const accountInitialized = useAccountSessionStore((state) => state.initialized);
  const userId = useAccountSessionStore((state) => state.userId);
  const signedIn = Boolean(userId);
  const bookVisible = useLibraryVisibility(signedIn);
  const storedRecentItems = useRecentReadingStore((state) => state.items);
  const includePeriodicals = periodicals.length > 0;

  const recentBooksPending = !signedIn
    && (!accountInitialized || catalogStatus !== "ready")
    && storedRecentItems.some((item) => item.kind === "book");
  const visibleCatalog = useMemo(
    () => catalogItems.filter((item) => bookVisible(item)),
    [bookVisible, catalogItems],
  );
  const recentItems = uniqueRecentReading(
    storedRecentItems.filter((item) => includePeriodicals || item.kind === "book"),
  ).filter((item) => {
    if (item.kind !== "book") return true;
    if (!accountInitialized || catalogStatus !== "ready") return false;
    const datasetId = recentBookDatasetId(item);
    if (!datasetId) return false;
    const book = catalogItems.find((candidate) => candidate.datasetId === datasetId);
    return Boolean(book && bookVisible(book));
  }).slice(0, 4);
  const quote = useMemo(() => dailyQuote(), []);

  useEffect(() => {
    let active = true;
    setCatalogStatus("loading");
    void loadLibraryCatalog(periodicals)
      .then((items) => {
        if (!active) return;
        setCatalogItems(items);
        setCatalogStatus("ready");
      })
      .catch(() => {
        if (active) setCatalogStatus("error");
      });
    return () => { active = false; };
  }, [catalogRequest, periodicals]);

  useEffect(() => {
    if (!resultsOpen) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !searchRef.current?.contains(event.target)) {
        setResultsOpen(false);
      }
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [resultsOpen]);

  const matches = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return [];
    return visibleCatalog
      .map((item) => ({ item, score: fuzzyBookTitleScore(item.title, trimmed) }))
      .filter((result) => Number.isFinite(result.score))
      .sort((left, right) => left.score - right.score)
      .slice(0, 8)
      .map((result) => result.item);
  }, [query, visibleCatalog]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResultsOpen(Boolean(query.trim()));
    searchRef.current?.querySelector("input")?.blur();
  }

  const trimmedQuery = query.trim();
  const searchPlaceholder = includePeriodicals ? "搜索报刊、书名" : "搜索书名";

  return (
    <main className="app-home">
      <section className="home-search" aria-labelledby="home-search-title">
        <h1 id="home-search-title">今天读什么？</h1>
        <div
          ref={searchRef}
          className="home-book-search"
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setResultsOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setResultsOpen(false);
              searchRef.current?.querySelector("input")?.blur();
            }
          }}
        >
          <form className="app-search-box" onSubmit={submitSearch} role="search">
            <label className="sr-only" htmlFor="app-home-search">搜索资料</label>
            <input
              id="app-home-search"
              type="search"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setResultsOpen(true); }}
              onFocus={() => setResultsOpen(true)}
              placeholder={searchPlaceholder}
              autoComplete="off"
              required
              aria-controls="home-book-results"
              aria-expanded={resultsOpen && Boolean(trimmedQuery || catalogStatus === "error")}
            />
          </form>
          {resultsOpen && (trimmedQuery || catalogStatus === "error") && (
            <div id="home-book-results" className="home-book-results" role="region" aria-label="馆藏匹配结果">
              {catalogStatus === "loading" ? <p role="status">正在载入馆藏目录…</p> : catalogStatus === "error" ? <>
                <p role="alert">馆藏目录暂时无法载入，请重试。</p>
                <button type="button" onClick={() => setCatalogRequest((request) => request + 1)}>重新载入</button>
              </> : <>
                {matches.map((entry) => (
                  <Link
                    key={entry.datasetId}
                    to={withReaderReturnTo(
                      `/library/${encodeURIComponent(entry.datasetId)}`,
                      `${location.pathname}${location.search}`,
                    )}
                  >
                    <span className="home-match-title">
                      <em className="home-match-kind">{entryKindBadge(entry)}</em>
                      {entry.title}
                    </span>
                    {entry.yearsLabel ? <small>{entry.yearsLabel}</small> : null}
                  </Link>
                ))}
                {matches.length === 0 && <p role="status">没有找到相近资料，请换个关键词或尝试全文检索。</p>}
                {trimmedQuery && (
                  <Link
                    className="home-match-fulltext"
                    to={`/search?keyword=${encodeURIComponent(trimmedQuery)}`}
                  >
                    <span>在全文检索中搜“{trimmedQuery}” →</span>
                  </Link>
                )}
              </>}
            </div>
          )}
        </div>
        <blockquote className="daily-quote daily-quote-footnote" aria-label="每日语录">
          <p>{quote.text}</p>
          <cite>—— {quote.source}</cite>
        </blockquote>
      </section>

      <section className="home-reading" aria-labelledby="recent-reading-title">
        <div className="section-heading">
          <h2 id="recent-reading-title">继续阅读</h2>
          <div className="section-heading-links">
            <Link to="/download">客户端</Link>
            <Link to="/bookshelf">我的书架</Link>
          </div>
        </div>
        {recentItems.length > 0 ? (
          <div className="recent-grid">
            {recentItems.map((item) => (
              <Link key={item.id} className={`recent-card${item.kind === "periodical" ? " recent-card-periodical" : ""}`} to={item.href} state={readerReturnState(`${location.pathname}${location.search}`)}>
                <RecentCover item={item} periodicals={periodicals} catalogItems={catalogItems} />
                <div className="recent-copy">
                  <strong>{item.title}</strong>
                  <div className="recent-meta">
                    <p>{item.kind === "book" && item.subtitle !== item.title ? `上次读到 · ${item.subtitle}` : item.subtitle}</p>
                    {item.kind === "book" ? <span>{Math.round(item.progress)}%</span> : null}
                  </div>
                  {item.kind === "book" ? <progress max="100" value={item.progress}>{item.progress}%</progress> : null}
                </div>
              </Link>
            ))}
          </div>
        ) : recentBooksPending ? (
          <div className="recent-empty" role="status">
            <span aria-hidden="true">阅</span>
            <div>
              <strong>{catalogStatus === "error" ? "暂时无法恢复阅读记录" : "正在恢复阅读记录…"}</strong>
              <p>{catalogStatus === "error" ? "馆藏目录暂时无法载入，重试后继续阅读。" : "正在确认馆藏目录，请稍候。"}</p>
            </div>
            {catalogStatus === "error" && <Button onClick={() => setCatalogRequest((request) => request + 1)}>重试恢复</Button>}
          </div>
        ) : (
          <div className="recent-empty">
            <span aria-hidden="true">阅</span>
            <div>
              <strong>还没有阅读记录</strong>
              <p>{includePeriodicals ? "从资料库打开一份报刊或书籍，下一次从这里接着读。" : "从资料库打开一本书，下一次从这里接着读。"}</p>
            </div>
            <Link to="/library">去资料库&nbsp;→</Link>
          </div>
        )}
      </section>

    </main>
  );
}
