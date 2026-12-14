import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import {
  formatArchiveIssueLabel,
  resolveItemReadingModes,
  type JojoDatasetItemSummary,
} from "@jojo/content";
import { LoadingSpinner } from "@jojo/ui";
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
  calendarYearLinks,
  defaultPeriodicalRouteIssue,
  downloadBookDetailExport,
  formatCapabilitiesLabel,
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
}

interface GroupedIssueSection {
  groupLabel: string;
  items: JojoDatasetItemSummary[];
}

function groupPeriodicalItems(items: readonly JojoDatasetItemSummary[]): GroupedIssueSection[] {
  const byGroup = new Map<string, JojoDatasetItemSummary[]>();
  for (const item of items) {
    const legacy6 = /^\d{6}$/.test(item.itemKey);
    const groupLabel = item.groupLabel
      || (legacy6 ? `${item.itemKey.slice(0, 4)}年` : item.publishedDate?.slice(0, 4))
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
}: DatasetDetailViewProps) {
  const location = useLocation();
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

  useEffect(() => {
    setDetail(null);
    setDetailError("");
    setPreviewItem(null);
    setVolumeQuery("");
    setSelectedGroup("");
    setDownloadError("");
    if (!entry || !accountInitialized || !bookVisible(entry)) {
      setDetailLoading(false);
      return;
    }
    let active = true;
    setDetailLoading(true);
    void loadLibraryDatasetDetail(entry)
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
  }, [accountInitialized, bookVisible, detailRetry, entry]);

  const visibleItems = useMemo(
    () => (detail?.items ?? []).filter((item) => bookVisible(item)),
    [bookVisible, detail?.items],
  );
  const isPeriodical = entry?.type === "newspaper" || entry?.type === "magazine";
  const singleBookItem = !isPeriodical && visibleItems.length === 1 ? visibleItems[0] : undefined;

  useEffect(() => {
    setPreviewItem(null);
    if (!entry || !singleBookItem) {
      setPreviewLoading(false);
      return;
    }
    let active = true;
    setPreviewLoading(true);
    void loadBookDetailPreview(entry.datasetId, singleBookItem.itemKey)
      .then((loaded) => {
        if (active) setPreviewItem(loaded);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => { active = false; };
  }, [entry, singleBookItem]);

  const issueGroups = useMemo(
    () => (isPeriodical ? groupPeriodicalItems(visibleItems) : []),
    [isPeriodical, visibleItems],
  );
  const activeIssueGroup = issueGroups.some((group) => group.groupLabel === selectedGroup)
    ? selectedGroup
    : (issueGroups[0]?.groupLabel ?? "");
  const activeGroupItems = issueGroups.find((group) => group.groupLabel === activeIssueGroup)?.items ?? [];
  const calendarLinks = useMemo(
    () => (isPeriodical ? calendarYearLinks(detail?.pdfCalendar ?? detail?.textCalendar ?? null) : []),
    [detail?.pdfCalendar, detail?.textCalendar, isPeriodical],
  );
  const filteredVolumes = useMemo(() => {
    if (isPeriodical) return [];
    if (!volumeQuery.trim()) return visibleItems;
    return visibleItems.filter((item) => Number.isFinite(fuzzyBookTitleScore(item.title, volumeQuery)));
  }, [isPeriodical, visibleItems, volumeQuery]);

  const backLabel = backHref.startsWith("/library") ? "← 返回资料库" : "← 返回";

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
  const defaultIssue = isPeriodical ? defaultPeriodicalRouteIssue(entry, detail) : "";
  const primaryReadHref = recentMatch?.href
    || (isPeriodical
      ? (defaultIssue ? archiveIssuePath(entry.datasetId, defaultIssue) : `/archive/${encodeURIComponent(entry.datasetId)}`)
      : visibleItems[0]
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

  const previewModes = previewItem ? resolveItemReadingModes(previewItem.manifest) : null;
  const hasEpubExport = Boolean(previewItem?.manifest.exports.some((item) => item.id === "export:epub"));
  const previewChapters = previewItem?.manifest.content?.chapters ?? [];
  const metaBits = [
    entry.authors?.length ? `编著：${entry.authors.join("、")}` : "",
    entry.publisher ? `出版：${entry.publisher}` : "",
    entry.yearsLabel || "",
  ].filter(Boolean);
  const capabilityText = formatCapabilitiesLabel(entry.capabilities, entry.type);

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
          lazy={false}
        />
        <div className="library-detail-info">
          <div className="library-detail-taxonomy">
            {entry.tags.types.map((typeTag) => (
              <span key={`type:${typeTag}`} className="library-badge is-tone-ink">{typeTag}</span>
            ))}
            {entry.tags.themes.map((themeTag) => (
              <span key={`theme:${themeTag}`} className={`library-badge ${themeBadgeToneClass(themeTag)}`}>{themeTag}</span>
            ))}
            {entry.tags.periods.map((periodTag) => (
              <span key={`period:${periodTag}`} className="library-badge is-tone-neutral">{periodTag}</span>
            ))}
            <span className="library-badge is-tone-neutral">{capabilityText}</span>
          </div>
          <h1>{entry.title}</h1>
          {metaBits.length > 0 && <p className="library-detail-meta">{metaBits.join("　|　")}</p>}
          <p className="library-detail-desc">
            {entry.description || "已收录至 JOJO 革命文献资料库，支持在线阅读与目录导览。"}
          </p>

          <div className="library-detail-actions">
            {primaryReadHref && (
              <Link
                className="library-btn-primary"
                to={primaryReadHref}
                state={isPeriodical ? undefined : readerReturnState(returnHref)}
              >
                {primaryReadLabel}
              </Link>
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
                在本资料中全文检索 →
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

      {detailLoading && (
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

      {!detailLoading && !detailError && detail && isPeriodical && (
        <section className="library-detail-nav" aria-label="期次导览">
          <h2>收录期次导览</h2>
          {issueGroups.length > 0 ? (
            <>
              <div className="library-group-tabs" role="tablist" aria-label="按年份或卷次浏览">
                {issueGroups.map((group) => {
                  const active = group.groupLabel === activeIssueGroup;
                  return (
                    <button
                      key={group.groupLabel}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`library-group-tab${active ? " is-active" : ""}`}
                      onClick={() => setSelectedGroup(group.groupLabel)}
                    >
                      {group.groupLabel}（{group.items.length}）
                    </button>
                  );
                })}
              </div>
              <div className="library-issue-grid">
                {activeGroupItems.map((item) => (
                  <Link
                    key={item.itemKey}
                    className="library-issue-chip"
                    to={archiveIssuePath(entry.datasetId, item.itemKey)}
                  >
                    <strong>{formatIssueChipLabel(item)}</strong>
                    {item.availability && (
                      <small>
                        {item.availability.pdf === "available" && item.availability.text === "available"
                          ? "影印+全文"
                          : item.availability.text === "available"
                            ? "纯文本"
                            : "原版PDF"}
                      </small>
                    )}
                  </Link>
                ))}
              </div>
            </>
          ) : (detail.pdfCalendar || detail.textCalendar) ? (
            <>
              <p className="library-detail-meta">
                收录日期跨度：{(detail.pdfCalendar ?? detail.textCalendar)!.startDate} 至 {(detail.pdfCalendar ?? detail.textCalendar)!.endDate}
                {defaultIssue ? ` · 推荐入口：${formatArchiveIssueLabel(defaultIssue)}` : ""}
              </p>
              <div className="library-issue-grid">
                {calendarLinks.map((node) => (
                  <Link
                    key={node.year}
                    className="library-issue-chip"
                    to={archiveIssuePath(entry.datasetId, node.issueId)}
                  >
                    <strong>{node.year}年</strong>
                    <small>按日历浏览</small>
                  </Link>
                ))}
              </div>
            </>
          ) : (
            <p className="library-detail-meta">点击上方“开始阅读”即可进入报刊阅读器按期浏览。</p>
          )}
        </section>
      )}

      {!detailLoading && !detailError && detail && !isPeriodical && visibleItems.length > 1 && (
        <section className="library-detail-nav" aria-label="分卷列表">
          <div className="library-detail-nav-head">
            <h2>全书分卷（共 {visibleItems.length} 册）</h2>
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
