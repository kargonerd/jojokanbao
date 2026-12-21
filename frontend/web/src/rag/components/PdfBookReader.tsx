import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { resolveArchivePdfSource } from "@jojo/content";
import { PdfViewer, usePdfDocument } from "@jojo/pdf-viewer";
import { EmptyState, Select, Toolbar } from "@jojo/ui";
import type { LoadedItem } from "../content";
import { useRecentReadingStore } from "../../library/recentReadingStore";
import { ReadingLoadingState } from "../../reading/ReadingLoadingState";
import { ReaderSelfSelection } from "../../reading/ReaderSelfSelection";
import { resolveDesktopArchivePdfSource } from "../../hostBridge";

const DEFAULT_ZOOM = 1.5;

function parseHashPage(hash: string): number {
  const match = /^#page-(\d+)$/.exec(hash);
  const page = match ? Number(match[1]) : 1;
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

interface PdfBookReaderProps {
  loaded: LoadedItem;
  datasetId: string;
  itemKey: string;
  backHref: string;
  modeSwitcher?: ReactNode;
  onStatusChange?: (ready: boolean, error?: string) => void;
}

export function PdfBookReader({
  loaded,
  datasetId,
  itemKey,
  backHref,
  modeSwitcher,
  onStatusChange,
}: PdfBookReaderProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const pdfSelectionHostRef = useRef<HTMLDivElement>(null);
  const rememberRecentReading = useRecentReadingStore((state) => state.remember);
  const pdfSource = useMemo(
    () => resolveArchivePdfSource(loaded.client, loaded.manifestObject, loaded.manifest),
    [loaded],
  );
  const resolvedPdfSource = useMemo(
    () => resolveDesktopArchivePdfSource(pdfSource?.url ?? "", pdfSource?.objectKey),
    [pdfSource],
  );
  const { document: pdfDoc, loading, error: pdfError, numPages } = usePdfDocument(resolvedPdfSource);

  const initialPage = useMemo(() => parseHashPage(location.hash), [location.hash]);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [zoomEnabled, setZoomEnabled] = useState(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const resolvedError = !pdfSource ? "本书暂无可阅读的 PDF 文件。" : pdfError;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    setCurrentPage(initialPage);
  }, [datasetId, initialPage, itemKey]);

  useEffect(() => {
    document.title = `${loaded.manifest.title} - JOJO看报`;
  }, [loaded.manifest.title]);

  useEffect(() => {
    onStatusChangeRef.current?.(Boolean(pdfDoc && !loading), resolvedError ?? undefined);
  }, [loading, pdfDoc, resolvedError]);

  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    const clampedPage = Math.min(Math.max(currentPage, 1), numPages);
    rememberRecentReading({
      id: `book:${datasetId}:${itemKey}`,
      kind: "book",
      datasetId,
      itemKey,
      title: loaded.entry.title || loaded.manifest.title,
      subtitle: `${loaded.item.title || "PDF 原版"} · 第 ${clampedPage} 页`,
      href: `/book/${encodeURIComponent(datasetId)}/${encodeURIComponent(itemKey)}#page-${clampedPage}`,
      progress: Math.round((clampedPage / numPages) * 100),
      totalPages: numPages,
    });
  }, [currentPage, datasetId, itemKey, loaded.entry.title, loaded.item.title, loaded.manifest.title, numPages, pdfDoc, rememberRecentReading]);

  const handlePageChange = useCallback((pageNumber: number) => {
    setCurrentPage(pageNumber);
  }, []);

  const volumeItems = useMemo(
    () => (loaded.index.items ?? []).filter((item) => item.publicationStatus !== "draft"),
    [loaded.index.items],
  );

  return (
    <div ref={containerRef} className="h-[var(--app-viewport-height)] overflow-y-auto bg-paper" data-pdf-book-reader>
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
          {numPages > 0 && (
            <span className="shrink-0 whitespace-nowrap text-xs text-muted" data-reader-page-status>
              {currentPage} / {numPages}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-2 sm:ml-auto">
            {modeSwitcher}
            <button
              type="button"
              onClick={() => setZoomEnabled((enabled) => !enabled)}
              aria-pressed={zoomEnabled}
              className={`inline-flex h-8 items-center border px-2.5 text-xs font-bold transition-colors ${
                zoomEnabled
                  ? "border-red bg-red text-paper"
                  : "border-rule-dark bg-paper text-ink hover:border-red hover:text-red"
              }`}
            >
              {zoomEnabled ? "关闭放大" : "放大"}
            </button>
          </div>
        </Toolbar>
      </div>

      <div className="px-4 py-4">
        {loading && <ReadingLoadingState kind="book" status="正在加载书籍 PDF" fullscreen />}
        {resolvedError && <EmptyState title="无法加载书籍 PDF" description={resolvedError} />}
        {pdfDoc && (
          <div ref={pdfSelectionHostRef}>
            <PdfViewer
              document={pdfDoc}
              initialPage={initialPage}
              zoomEnabled={zoomEnabled}
              zoom={zoom}
              onZoomChange={setZoom}
              onZoomEnabledChange={setZoomEnabled}
              scrollContainerRef={containerRef}
              onPageChange={handlePageChange}
              enableTextLayer
            />
            <ReaderSelfSelection
              hostRef={pdfSelectionHostRef}
              contentSelector="[data-pdf-zoom-content]"
              scrollerRef={containerRef}
              resetKey={`${datasetId}:${itemKey}:${Boolean(pdfDoc)}`}
              overlayZIndex={4}
              allowDesktopContextMenu
              correction={{
                contentType: "book",
                contentId: `${datasetId}:${itemKey}`,
                contentTitle: loaded.manifest.title,
                section: `第 ${currentPage} 页`,
                screen: "book_pdf",
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
