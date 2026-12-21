import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import {
  isAdaptiveCalendarDateAvailable,
  resolveItemReadingModes,
  type JojoDatasetItemSummary,
} from "@jojo/content";
import { DatePicker, LoadingSpinner } from "@jojo/ui";
import { useAccountSessionStore } from "../account/session";
import { archiveIssuePath } from "../routes";
import type { LoadedItem } from "../rag/content";
import { readerReturnState } from "../rag/readerNavigation";
import type { BookshelfEntry } from "../rag/readerData";
import { useLibraryVisibility, useLibraryPreferencesStore } from "./preferencesStore";
import { useRecentReadingStore } from "./recentReadingStore";
import { BookCover } from "./BookCover";
import { bookCoverTone } from "./bookCatalog";
import { fuzzyBookTitleScore } from "./bookSearch";
import {
  PERIODICAL_BOOKSHELF_ITEM_ID,
  buildNewspaperDateShortcuts,
  downloadBookDetailExport,
  latestAvailableCalendarDate,
  loadBookDetailPreview,
  loadLibraryDatasetDetail,
  themeBadgeToneClass,
  type LibraryCatalogItem,
  type LoadedLibraryDetail,
} from "./libraryApi";

interface DatasetDetailViewProps {
  entry?: LibraryCatalogItem;
  catalogLoading: boolean;
  backHref: string;
  shelfItems: BookshelfEntry[];
  shelfBusyKey: string;
  shelfError: string;
  onToggleShelf: (item: JojoDatasetItemSummary) => Promise<void>;
  onTogglePeriodicalShelf?: (entry: LibraryCatalogItem) => Promise<void>;
}

interface GroupedIssueSection {
  groupLabel: string;
  items: JojoDatasetItemSummary[];
}

function groupPeriodicalItems(items: readonly JojoDatasetItemSummary[]): GroupedIssueSection[] {
  const byGroup = new Map<string, JojoDatasetItemSummary[]>();
  for (const item of items) {
    const legacy6 = /^\d{6}$/.test(item.itemKey);
    const dashedIssue = /^(\d{4})-(?:\d{1,3}|special-\d+)$/i.exec(item.itemKey);
    const groupLabel = item.groupLabel
      || (legacy6 ? `${item.itemKey.slice(0, 4)}年` : dashedIssue ? `${dashedIssue[1]}年` : item.publishedDate ? `${item.publishedDate.slice(0, 4)}年` : "")
      || "全部期次";
    const list = byGroup.get(groupLabel) ?? [];
    list.push(item);
    byGroup.set(groupLabel, list);
  }
  return Array.from(byGroup.entries()).map(([groupLabel, groupItems]) => ({
    groupLabel,
    items: groupItems,
  }));
}

function formatIssueChipLabel(item: JojoDatasetItemSummary): string {
  if (item.issueLabel) return item.issueLabel;
  if (/^\d{6}$/.test(item.itemKey)) {
    const seq = Number(item.itemKey.slice(4));
    return seq > 90 ? `增刊${seq % 90}` : `第${seq}期`;
  }
  const dashedIssue = /^\d{4}-(\d{1,3})$/.exec(item.itemKey);
  if (dashedIssue) {
    const seq = Number(dashedIssue[1]);
    return seq > 90 ? `增刊${seq % 90}` : `第${seq}期`;
  }
  const specialIssue = /^\d{4}-special-(\d+)$/i.exec(item.itemKey);
  if (specialIssue) {
    return `增刊${Number(specialIssue[1])}`;
  }
  return item.title || item.itemKey;
}

export function DatasetDetailView({
  entry,
  catalogLoading,
  backHref,
  shelfItems,
  shelfBusyKey,
  shelfError,
  onToggleShelf,
  onTogglePeriodicalShelf,
}: DatasetDetailViewProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const accountInitialized = useAccountSessionStore((state) => state.initialized);
  const userId = useAccountSessionStore((state) => state.userId);
  const signedIn = Boolean(userId);
  const bookVisible = useLibraryVisibility(signedIn);
  const recentItems = useRecentReadingStore((state) => state.items);

  const [detail, setDetail] = useState<LoadedLibraryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailRetry, setDetailRetry] = useState(0);

  const [previewItem, setPreviewItem] = useState<LoadedItem | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [volumeQuery, setVolumeQuery] = useState("");
  const [selectedGroup, setSelectedGroup] = useState("");
  const [issuePickerOpen, setIssuePickerOpen] = useState(false);
  const issuePickerRef = useRef<HTMLDivElement>(null);
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const entryDatasetId = entry?.datasetId ?? "";
  const entryIndexObject = entry?.indexObject ?? "";
  const entryVisible = Boolean(entry && bookVisible(entry));

  useEffect(() => {
    setDetail(null);
    setDetailError("");
    setPreviewItem(null);
    setVolumeQuery("");
    setSelectedGroup("");
    setIssuePickerOpen(false);
    setDownloadError("");
    const currentEntry = entryRef.current;
    if (catalogLoading || !currentEntry || !accountInitialized || !entryVisible) {
      setDetailLoading(false);
      return;
    }
    let active = true;
    setDetailLoading(true);
    void loadLibraryDatasetDetail(currentEntry)
      .then((loaded) => {
        if (!active) return;
        setDetail(loaded);
      })
      .catch(() => {
        if (active) setDetailError("这份资料的目录暂时无法载入，请稍后重试。");
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => { active = false; };
  }, [accountInitialized, catalogLoading, detailRetry, entryDatasetId, entryIndexObject, entryVisible]);

  useEffect(() => {
    if (!issuePickerOpen) return;
    const handlePointer = (event: MouseEvent | TouchEvent) => {
      if (issuePickerRef.current && !issuePickerRef.current.contains(event.target as Node)) {
        setIssuePickerOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIssuePickerOpen(false);
    };
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("touchstart", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("touchstart", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [issuePickerOpen]);

  const visibleItems = useMemo(
    () => (detail?.items ?? []).filter((item) => bookVisible(item)),
    [bookVisible, detail?.items],
  );
  const isPeriodical = entry?.type === "newspaper" || entry?.type === "magazine";
  const singleBookItem = !isPeriodical && visibleItems.length === 1 ? visibleItems[0] : undefined;

  const singleBookItemKey = singleBookItem?.itemKey ?? "";
  useEffect(() => {
    setPreviewItem(null);
    if (!entryDatasetId || !singleBookItemKey) {
      setPreviewLoading(false);
      return;
    }
    let active = true;
    setPreviewLoading(true);
    void loadBookDetailPreview(entryDatasetId, singleBookItemKey)
      .then((loaded) => {
        if (active) setPreviewItem(loaded);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => { active = false; };
  }, [entryDatasetId, singleBookItemKey]);

  const issueGroups = useMemo(
    () => (isPeriodical ? groupPeriodicalItems(visibleItems) : []),
    [isPeriodical, visibleItems],
  );
  const activeIssueGroup = issueGroups.some((group) => group.groupLabel === selectedGroup)
    ? selectedGroup
    : (issueGroups[0]?.groupLabel ?? "");
  const activeGroupItems = issueGroups.find((group) => group.groupLabel === activeIssueGroup)?.items ?? [];
  const activeCalendar = isPeriodical ? (detail?.pdfCalendar ?? detail?.textCalendar ?? null) : null;
  const latestCalendarDate = useMemo(
    () => latestAvailableCalendarDate(activeCalendar),
    [activeCalendar],
  );
  const newspaperShortcuts = useMemo(
    () => buildNewspaperDateShortcuts(activeCalendar),
    [activeCalendar],
  );
  const filteredVolumes = useMemo(() => {
    if (isPeriodical) return [];
    if (!volumeQuery.trim()) return visibleItems;
    return visibleItems.filter((item) => Number.isFinite(fuzzyBookTitleScore(item.title, volumeQuery)));
  }, [isPeriodical, visibleItems, volumeQuery]);

  const backLabel = backHref.startsWith("/bookshelf")
    ? "← 返回书架"
    : backHref.startsWith("/library")
      ? "← 返回资料库"
      : "← 返回";

  if (catalogLoading || !accountInitialized) {
    return (
      <div className="library-loading" role="status">
        <LoadingSpinner text="正在载入资料详情" />
      </div>
    );
  }

  if (!entry) {
    return (
      <div className="library-detail-empty">
        <Link className="library-back" to={backHref}>{backLabel}</Link>
        <p>资料不存在或尚未发布。</p>
      </div>
    );
  }

  if (!bookVisible(entry)) {
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    if (!useLibraryPreferencesStore.getState().enabledSources.includes(entry.librarySource ?? "jojo")) {
      return (
        <div className="p-8 text-center">
          <p>这份资料的书源已关闭</p>
          <Link to="/account/library">前往资料库设置 →</Link>
        </div>
      );
    }
    return <Navigate to={`/account?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }

  const returnHref = `${location.pathname}${location.search}`;
  const recentMatch = recentItems.find((item) => (
    isPeriodical
      ? item.kind === "periodical" && item.publicationId === entry.datasetId
      : item.kind === "book" && item.datasetId === entry.datasetId
  ));
  const primaryReadHref = recentMatch?.href
    || (!isPeriodical && visibleItems[0]
      ? `/book/${encodeURIComponent(entry.datasetId)}/${encodeURIComponent(visibleItems[0].itemKey)}`
      : "");
  const primaryReadLabel = recentMatch
    ? "继续阅读"
    : !isPeriodical && visibleItems.length > 1
      ? "开始阅读（第一册）"
      : "开始阅读";

  const singleOnShelf = Boolean(
    singleBookItem && shelfItems.some((row) => (
      row.datasetId === entry.datasetId && (row.itemId === singleBookItem.itemKey || row.itemId === singleBookItem.itemId)
    )),
  );
  const singleBusy = Boolean(singleBookItem && shelfBusyKey === `source:${entry.datasetId}:${singleBookItem.itemKey}`);
  const periodicalOnShelf = Boolean(
    isPeriodical && shelfItems.some((row) => (
      row.datasetId === entry.datasetId && row.itemId === PERIODICAL_BOOKSHELF_ITEM_ID
    )),
  );
  const periodicalBusy = Boolean(isPeriodical && shelfBusyKey === `book:${entry.datasetId}`);

  const previewModes = previewItem ? resolveItemReadingModes(previewItem.manifest) : null;
  const hasEpubExport = Boolean(previewItem?.manifest.exports.some((item) => item.id === "export:epub"));
  const previewChapters = previewItem?.manifest.content?.chapters ?? [];
  const metaBits = [
    entry.authors?.length ? `编著：${entry.authors.join("、")}` : "",
    entry.publisher ? `出版：${entry.publisher}` : "",
    entry.yearsLabel || "",
    isPeriodical && recentMatch?.subtitle ? `上次读到：${recentMatch.subtitle}` : "",
  ].filter(Boolean);

  return (
    <div className="library-detail" data-dataset-detail={entry.datasetId}>
      <div className="library-detail-topbar">
        <Link className="library-back" to={backHref}>{backLabel}</Link>
      </div>

      <article className="library-detail-card">
        <BookCover
          className="library-detail-cover"
          title={entry.title}
          tone={bookCoverTone(entry.datasetId)}
          datasetId={entry.datasetId}
          coverObject={entry.coverObject}
          coverSha256={entry.coverSha256}
          fallbackImage={entry.fallbackImage}
          disableBookCoverLookup={isPeriodical}
          lazy={false}
        />
        <div className="library-detail-info">
          {(entry.tags.types.length > 0 || entry.tags.themes.length > 0 || entry.tags.labels.length > 0) && (
            <div className="library-detail-taxonomy">
              {entry.tags.types.map((typeTag) => (
                <span key={`type:${typeTag}`} className="library-badge is-tone-ink">{typeTag}</span>
              ))}
              {entry.tags.themes.map((themeTag) => (
                <span key={`theme:${themeTag}`} className={`library-badge ${themeBadgeToneClass(themeTag)}`}>{themeTag}</span>
              ))}
              {entry.tags.labels.map((label) => (
                <span key={`label:${label}`} className="library-badge is-tone-neutral">{label}</span>
              ))}
            </div>
          )}
          <h1>{entry.title}</h1>
          {metaBits.length > 0 && <p className="library-detail-meta">{metaBits.join("　|　")}</p>}
          {entry.description && <p className="library-detail-desc">{entry.description}</p>}

          <div className="library-detail-actions">
            {primaryReadHref && (
              <Link
                className="library-btn-primary"
                to={primaryReadHref}
                state={isPeriodical ? undefined : readerReturnState(returnHref)}
                title={recentMatch?.subtitle ? `继续阅读：${recentMatch.subtitle}` : undefined}
              >
                {primaryReadLabel}
              </Link>
            )}
            {isPeriodical && detailLoading && !detail && (
              <span className="library-detail-meta" role="status">正在载入期次…</span>
            )}
            {isPeriodical && detail && issueGroups.length > 0 && (
              <div ref={issuePickerRef} className="library-issue-picker">
                <button
                  type="button"
                  className={`${primaryReadHref ? "library-btn-secondary" : "library-btn-primary"} library-issue-trigger${issuePickerOpen ? " is-active" : ""}`}
                  aria-haspopup="listbox"
                  aria-expanded={issuePickerOpen}
                  aria-label="选择期次"
                  onClick={() => setIssuePickerOpen((open) => !open)}
                >
                  <span>选择期次</span>
                  <svg
                    className={`library-issue-caret${issuePickerOpen ? " is-open" : ""}`}
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    aria-hidden="true"
                  >
                    <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {issuePickerOpen && (
                  <div className={`library-issue-popover${issueGroups.length > 1 ? " has-groups" : ""}`}>
                    {issueGroups.length > 1 && (
                      <div className="library-issue-groups" role="listbox" aria-label="年份或卷次">
                        {issueGroups.map((group) => {
                          const active = group.groupLabel === activeIssueGroup;
                          return (
                            <button
                              key={group.groupLabel}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={`library-issue-option${active ? " is-selected" : ""}`}
                              onClick={() => setSelectedGroup(group.groupLabel)}
                            >
                              {group.groupLabel}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="library-issue-items" role="listbox" aria-label="期次">
                      {activeGroupItems.map((item) => (
                        <button
                          key={item.itemKey}
                          type="button"
                          role="option"
                          aria-selected={false}
                          className="library-issue-option"
                          onClick={() => {
                            setIssuePickerOpen(false);
                            navigate(archiveIssuePath(entry.datasetId, item.itemKey));
                          }}
                        >
                          {formatIssueChipLabel(item)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {isPeriodical && detail && issueGroups.length === 0 && activeCalendar && (
              <DatePicker
                editable
                size="md"
                placeholder="选择日期"
                commitOnBlur={false}
                value=""
                defaultViewDate={latestCalendarDate}
                shortcuts={newspaperShortcuts}
                ariaLabel="选择日期"
                unavailableLabel="暂无该期"
                disabledDate={(dateStr) => {
                  const pdfOk = detail.pdfCalendar ? isAdaptiveCalendarDateAvailable(detail.pdfCalendar, dateStr) : false;
                  const textOk = detail.textCalendar ? isAdaptiveCalendarDateAvailable(detail.textCalendar, dateStr) : false;
                  return !pdfOk && !textOk;
                }}
                onChange={(dateStr) => {
                  if (dateStr) navigate(archiveIssuePath(entry.datasetId, dateStr));
                }}
              />
            )}
            {isPeriodical && onTogglePeriodicalShelf && (
              <button
                type="button"
                className={`library-btn-secondary${periodicalOnShelf ? " is-active" : ""}`}
                disabled={periodicalBusy}
                onClick={() => void onTogglePeriodicalShelf(entry)}
              >
                {periodicalBusy ? "处理中…" : periodicalOnShelf ? "✓ 已在书架" : userId ? "+ 加入书架" : "登录后加入书架"}
              </button>
            )}
            {singleBookItem && (
              <button
                type="button"
                className={`library-btn-secondary${singleOnShelf ? " is-active" : ""}`}
                disabled={singleBusy}
                onClick={() => void onToggleShelf(singleBookItem)}
              >
                {singleBusy ? "处理中…" : singleOnShelf ? "✓ 已在书架" : userId ? "+ 加入书架" : "登录后加入书架"}
              </button>
            )}
            {entry.capabilities.search && (
              <Link
                className="library-btn-secondary"
                to={`/search?type=${isPeriodical ? "periodical" : "book"}&dataset=${encodeURIComponent(entry.datasetId)}`}
              >
                全文搜索
              </Link>
            )}
            {hasEpubExport && previewItem && (
              <button
                type="button"
                className="library-btn-secondary"
                disabled={downloadBusy}
                onClick={() => {
                  setDownloadBusy(true);
                  setDownloadError("");
                  void downloadBookDetailExport(previewItem, "export:epub")
                    .catch((reason: unknown) => setDownloadError(reason instanceof Error ? reason.message : "下载失败"))
                    .finally(() => setDownloadBusy(false));
                }}
              >
                {downloadBusy ? "正在准备 EPUB…" : "下载 EPUB"}
              </button>
            )}
          </div>
          {downloadError && <p className="library-detail-error" role="alert">{downloadError}</p>}
        </div>
      </article>

      {shelfError && <p className="library-notice" role="status">{shelfError}</p>}

      {detailLoading && !isPeriodical && (
        <div className="library-loading" role="status">
          <LoadingSpinner text="正在读取目录结构" />
        </div>
      )}

      {detailError && (
        <div className="library-notice">
          <p role="alert">{detailError}</p>
          <button type="button" onClick={() => setDetailRetry((value) => value + 1)}>重新载入</button>
        </div>
      )}

      {!detailLoading && !detailError && detail && !isPeriodical && visibleItems.length > 1 && (
        <section className="library-detail-nav" aria-label="分卷列表">
          <div className="library-detail-nav-head">
            <h2>全书分卷</h2>
            <input
              type="search"
              value={volumeQuery}
              onChange={(event) => setVolumeQuery(event.target.value)}
              placeholder="搜索本书分卷"
              aria-label="搜索本书分卷"
              className="library-inline-search"
            />
          </div>
          <div className="cover-grid">
            {filteredVolumes.map((item) => {
              const onShelf = shelfItems.some((row) => (
                row.datasetId === entry.datasetId && (row.itemId === item.itemKey || row.itemId === item.itemId)
              ));
              const busy = shelfBusyKey === `source:${entry.datasetId}:${item.itemKey}`;
              return (
                <article key={item.itemKey} className="cover-card-shell">
                  <Link
                    className="cover-card"
                    to={`/book/${encodeURIComponent(entry.datasetId)}/${encodeURIComponent(item.itemKey)}`}
                    state={readerReturnState(returnHref)}
                  >
                    <BookCover
                      title={item.title}
                      tone={bookCoverTone(`${entry.datasetId}:${item.itemKey}`)}
                      datasetId={entry.datasetId}
                      itemKey={item.itemKey}
                    />
                    <strong>{item.issueLabel || item.title}</strong>
                    <small>打开阅读</small>
                  </Link>
                  <button
                    type="button"
                    className={`shelf-toggle${onShelf ? " is-shelved" : ""}`}
                    aria-label={`${onShelf ? "移出书架" : userId ? "加入书架" : "登录后加入书架"}：${item.title}`}
                    disabled={!accountInitialized || busy}
                    onClick={() => void onToggleShelf(item)}
                  >
                    {!accountInitialized || busy ? "处理中…" : onShelf ? "已在书架" : userId ? "+ 书架" : "登录后加入"}
                  </button>
                </article>
              );
            })}
          </div>
          {filteredVolumes.length === 0 && <p className="library-empty">没有找到匹配的分卷。</p>}
        </section>
      )}

      {!detailLoading && !detailError && singleBookItem && (
        <section className="library-detail-nav" aria-label="章节目录">
          <h2>{previewModes?.pdf && !previewModes.ebook ? "影印阅读" : "章节目录"}</h2>
          {previewLoading ? (
            <p className="library-detail-meta">正在载入目录…</p>
          ) : previewChapters.length > 0 ? (
            <ol className="library-chapter-list">
              {previewChapters.map((chapter) => (
                <li key={chapter.id}>
                  <Link
                    to={`/book/${encodeURIComponent(entry.datasetId)}/${encodeURIComponent(singleBookItem.itemKey)}?chapter=${encodeURIComponent(chapter.id)}`}
                    state={readerReturnState(returnHref)}
                  >
                    <span>{chapter.title}</span>
                    <small>阅读本章 →</small>
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <p className="library-detail-meta">
              {previewModes?.pdf
                ? "本书为高清原版影印 PDF，点击上方“开始阅读”即可翻页浏览。"
                : "点击上方“开始阅读”进入全书阅读界面。"}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
