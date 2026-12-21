import { memo, useRef, useEffect, useState, type RefObject } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
import "./textLayer.css";
import { findPdfSearchRanges, paintPdfSearchRanges, pdfOutlineTitleCandidates, selectPdfOutlineTitleRanges, type PdfOutlineHighlightTarget, type PdfSearchTarget, type PdfSearchResult } from "./searchText";
import { bindPdfTextLayerSelection } from "./textLayerSelection";
import { bindPageImageContextMenu } from "./pageImageContextMenu";

import {
  isAppleWebKitCanvasConstrained,
  MAX_PDF_CANVAS_DIMENSION,
  MAX_PDF_CANVAS_PIXELS,
  MAX_PDF_TILE_CANVAS_PIXELS,
  WEBKIT_MAX_PDF_CANVAS_DIMENSION,
  WEBKIT_MAX_PDF_CANVAS_PIXELS,
} from "./canvasLimits";

export {
  isAppleWebKitCanvasConstrained,
  MAX_PDF_CANVAS_DIMENSION,
  MAX_PDF_CANVAS_PIXELS,
  MAX_PDF_TILE_CANVAS_PIXELS,
  WEBKIT_MAX_PDF_CANVAS_DIMENSION,
  WEBKIT_MAX_PDF_CANVAS_PIXELS,
};
const MAX_AUTO_DEVICE_PIXEL_RATIO = 2;
const TILE_SCALE_THRESHOLD = 1.06;
const TILE_OVERSCAN_RATIO = 0.2;
const TILE_SCROLL_SETTLE_MS = 120;

export interface PdfPageMetrics {
  width: number;
  height: number;
}

export interface PdfPageReferenceMetrics extends PdfPageMetrics {
  rotation: number;
}

interface PdfContentBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface PdfPageProps {
  id?: string;
  document: PDFDocumentProxy;
  pageNumber: number;
  viewerWidth?: number;
  scale?: number;
  quality?: number;
  renderZoom?: number;
  layoutZoom?: number;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  enableTextLayer?: boolean;
  showLoading?: boolean;
  searchTarget?: PdfSearchTarget;
  highlightTarget?: PdfOutlineHighlightTarget;
  onSearchResult?: (result: PdfSearchResult, active: HTMLElement | null) => void;
  className?: string;
  onRendered?: (pageNumber: number) => void;
  onPagePreview?: (pageNumber: number, previewUrl: string) => void;
  onPageMetrics?: (pageNumber: number, metrics: PdfPageMetrics) => void;
  onError?: (pageNumber: number, error: Error) => void;
}

interface RecordedPdfOperationBounds {
  length: number;
  isEmpty: (index: number) => boolean;
  minX: (index: number) => number;
  minY: (index: number) => number;
  maxX: (index: number) => number;
  maxY: (index: number) => number;
}

const OVERSIZED_PAGE_WIDTH_RATIO = 1.75;
const REFERENCE_PAGE_HEIGHT_TOLERANCE = 0.15;
const CONTENT_LEFT_EDGE_TOLERANCE = 0.08;
const CONTENT_RIGHT_EDGE_TOLERANCE = 0.08;
const CONTENT_BOUNDS_MAX_DIMENSION = 512;
const referencePageMetricsCache = new WeakMap<PDFDocumentProxy, Promise<PdfPageReferenceMetrics | null>>();

function getReferencePageMetrics(document: PDFDocumentProxy): Promise<PdfPageReferenceMetrics | null> {
  const cached = referencePageMetricsCache.get(document);
  if (cached) return cached;

  const metrics = document.getPage(1)
    .then((page) => {
      const viewport = page.getViewport({ scale: 1 });
      if (!(viewport.width > 0) || !(viewport.height > 0)) return null;
      return {
        width: viewport.width,
        height: viewport.height,
        rotation: viewport.rotation,
      };
    })
    .catch(() => null);
  referencePageMetricsCache.set(document, metrics);
  return metrics;
}

function getRecordedContentBounds(page: PDFPageProxy): PdfContentBounds | null {
  const bounds = page.recordedBBoxes as RecordedPdfOperationBounds | null;
  if (!bounds || !(bounds.length > 0)) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < bounds.length; index += 1) {
    if (bounds.isEmpty(index)) continue;
    minX = Math.min(minX, bounds.minX(index));
    minY = Math.min(minY, bounds.minY(index));
    maxX = Math.max(maxX, bounds.maxX(index));
    maxY = Math.max(maxY, bounds.maxY(index));
  }

  if (![minX, minY, maxX, maxY].every(Number.isFinite) || minX >= maxX || minY >= maxY) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

export function getOversizedPdfPageCrop({
  pageWidth,
  pageHeight,
  pageRotation,
  referencePage,
  contentBounds,
}: {
  pageWidth: number;
  pageHeight: number;
  pageRotation: number;
  referencePage?: PdfPageReferenceMetrics | null;
  contentBounds?: PdfContentBounds | null;
}): PdfPageMetrics | null {
  if (!referencePage || !contentBounds || pageRotation % 360 !== referencePage.rotation % 360) return null;
  if (!(referencePage.width > 0) || !(referencePage.height > 0)) return null;

  const widthRatio = pageWidth / referencePage.width;
  const heightRatio = pageHeight / referencePage.height;
  if (
    widthRatio < OVERSIZED_PAGE_WIDTH_RATIO
    || Math.abs(heightRatio - 1) > REFERENCE_PAGE_HEIGHT_TOLERANCE
  ) {
    return null;
  }

  const normalizedMinX = Math.max(0, contentBounds.minX);
  const normalizedMaxX = Math.min(1, contentBounds.maxX);
  const contentRight = normalizedMaxX * pageWidth;
  if (
    normalizedMinX > CONTENT_LEFT_EDGE_TOLERANCE
    || contentRight > referencePage.width * (1 + CONTENT_RIGHT_EDGE_TOLERANCE)
  ) {
    return null;
  }

  return {
    width: Math.min(Math.max(referencePage.width, contentRight), pageWidth),
    height: pageHeight,
  };
}

function isPotentiallyOversizedPdfPage(
  pageMetrics: PdfPageReferenceMetrics,
  referencePage?: PdfPageReferenceMetrics | null,
): boolean {
  if (!referencePage || pageMetrics.rotation % 360 !== referencePage.rotation % 360) return false;
  if (!(referencePage.width > 0) || !(referencePage.height > 0)) return false;
  return pageMetrics.width / referencePage.width >= OVERSIZED_PAGE_WIDTH_RATIO
    && Math.abs(pageMetrics.height / referencePage.height - 1) <= REFERENCE_PAGE_HEIGHT_TOLERANCE;
}

export function getDesiredPdfRenderScale({
  pageWidth,
  containerWidth,
  devicePixelRatio = 1,
  requestedScale,
  quality,
  renderZoom = 1,
}: {
  pageWidth: number;
  containerWidth: number;
  devicePixelRatio?: number;
  requestedScale?: number;
  quality?: number;
  renderZoom?: number;
}): number {
  const safePageWidth = Math.max(pageWidth, 1);
  const fitScale = containerWidth > 0 ? containerWidth / safePageWidth : 1;
  const outputPixelRatio = quality && quality > 0
    ? quality
    : Math.min(Math.max(devicePixelRatio, 1), MAX_AUTO_DEVICE_PIXEL_RATIO);
  const outputZoom = Math.max(renderZoom, 1);
  return requestedScale && requestedScale > 0
    ? requestedScale
    : fitScale * outputPixelRatio * outputZoom;
}

export function getSafePdfRenderScale({
  pageWidth,
  pageHeight,
  containerWidth,
  devicePixelRatio = 1,
  requestedScale,
  quality,
  renderZoom = 1,
  appleWebKitConstrained = isAppleWebKitCanvasConstrained(),
  maxCanvasPixels,
  maxCanvasDimension,
}: {
  pageWidth: number;
  pageHeight: number;
  containerWidth: number;
  devicePixelRatio?: number;
  requestedScale?: number;
  quality?: number;
  renderZoom?: number;
  appleWebKitConstrained?: boolean;
  maxCanvasPixels?: number;
  maxCanvasDimension?: number;
}): number {
  const safePageWidth = Math.max(pageWidth, 1);
  const safePageHeight = Math.max(pageHeight, 1);
  const targetScale = getDesiredPdfRenderScale({
    pageWidth: safePageWidth,
    containerWidth,
    devicePixelRatio,
    requestedScale,
    quality,
    renderZoom,
  });
  const effectiveMaxPixels = maxCanvasPixels ?? (
    appleWebKitConstrained ? WEBKIT_MAX_PDF_CANVAS_PIXELS : MAX_PDF_CANVAS_PIXELS
  );
  const effectiveMaxDimension = maxCanvasDimension ?? (
    appleWebKitConstrained ? WEBKIT_MAX_PDF_CANVAS_DIMENSION : MAX_PDF_CANVAS_DIMENSION
  );
  const pixelLimitScale = Math.sqrt(effectiveMaxPixels / (safePageWidth * safePageHeight));
  const dimensionLimitScale = Math.min(
    effectiveMaxDimension / safePageWidth,
    effectiveMaxDimension / safePageHeight,
  );

  return Math.max(0.1, Math.min(targetScale, pixelLimitScale, dimensionLimitScale));
}

export interface PdfViewportTileSpec {
  scale: number;
  offsetX: number;
  offsetY: number;
  canvasWidth: number;
  canvasHeight: number;
  leftPercent: number;
  topPercent: number;
  widthPercent: number;
  heightPercent: number;
  visibleLeftPercent: number;
  visibleTopPercent: number;
  visibleRightPercent: number;
  visibleBottomPercent: number;
}

export function computePdfViewportTile({
  pageMetrics,
  pageRect,
  viewportRect,
  desiredScale,
  baseScale,
  appleWebKitConstrained = isAppleWebKitCanvasConstrained(),
  maxTilePixels = MAX_PDF_TILE_CANVAS_PIXELS,
  maxDimension,
}: {
  pageMetrics: PdfPageMetrics;
  pageRect: { left: number; top: number; width: number; height: number };
  viewportRect: { left: number; top: number; width: number; height: number };
  desiredScale: number;
  baseScale: number;
  appleWebKitConstrained?: boolean;
  maxTilePixels?: number;
  maxDimension?: number;
}): PdfViewportTileSpec | null {
  if (
    desiredScale <= baseScale * TILE_SCALE_THRESHOLD
    || !(pageMetrics.width > 0)
    || !(pageMetrics.height > 0)
    || !(pageRect.width > 0)
    || !(pageRect.height > 0)
    || !(viewportRect.width > 0)
    || !(viewportRect.height > 0)
  ) {
    return null;
  }

  const visLeft = Math.max(0, viewportRect.left - pageRect.left);
  const visTop = Math.max(0, viewportRect.top - pageRect.top);
  const visRight = Math.min(pageRect.width, viewportRect.left + viewportRect.width - pageRect.left);
  const visBottom = Math.min(pageRect.height, viewportRect.top + viewportRect.height - pageRect.top);
  if (visRight - visLeft < 8 || visBottom - visTop < 8) return null;

  const overscanX = viewportRect.width * TILE_OVERSCAN_RATIO;
  const overscanY = viewportRect.height * TILE_OVERSCAN_RATIO;
  const leftCss = Math.max(0, visLeft - overscanX);
  const topCss = Math.max(0, visTop - overscanY);
  const rightCss = Math.min(pageRect.width, visRight + overscanX);
  const bottomCss = Math.min(pageRect.height, visBottom + overscanY);

  const pdfLeft = (leftCss / pageRect.width) * pageMetrics.width;
  const pdfTop = (topCss / pageRect.height) * pageMetrics.height;
  const pdfRight = (rightCss / pageRect.width) * pageMetrics.width;
  const pdfBottom = (bottomCss / pageRect.height) * pageMetrics.height;
  const pdfRegionWidth = Math.max(1, pdfRight - pdfLeft);
  const pdfRegionHeight = Math.max(1, pdfBottom - pdfTop);

  const effectiveMaxDimension = maxDimension ?? (
    appleWebKitConstrained ? WEBKIT_MAX_PDF_CANVAS_DIMENSION : MAX_PDF_CANVAS_DIMENSION
  );
  const pixelLimitScale = Math.sqrt(maxTilePixels / (pdfRegionWidth * pdfRegionHeight));
  const dimensionLimitScale = Math.min(
    effectiveMaxDimension / pdfRegionWidth,
    effectiveMaxDimension / pdfRegionHeight,
  );
  const tileScale = Math.min(desiredScale, pixelLimitScale, dimensionLimitScale);
  if (tileScale <= baseScale * TILE_SCALE_THRESHOLD) return null;

  const offsetX = Math.max(0, Math.floor(pdfLeft * tileScale));
  const offsetY = Math.max(0, Math.floor(pdfTop * tileScale));
  const maxPagePixelsX = Math.max(1, Math.ceil(pageMetrics.width * tileScale));
  const maxPagePixelsY = Math.max(1, Math.ceil(pageMetrics.height * tileScale));
  const canvasWidth = Math.max(
    1,
    Math.min(effectiveMaxDimension, maxPagePixelsX - offsetX, Math.ceil(pdfRight * tileScale) - offsetX),
  );
  const canvasHeight = Math.max(
    1,
    Math.min(effectiveMaxDimension, maxPagePixelsY - offsetY, Math.ceil(pdfBottom * tileScale) - offsetY),
  );

  return {
    scale: tileScale,
    offsetX,
    offsetY,
    canvasWidth,
    canvasHeight,
    leftPercent: ((offsetX / tileScale) / pageMetrics.width) * 100,
    topPercent: ((offsetY / tileScale) / pageMetrics.height) * 100,
    widthPercent: ((canvasWidth / tileScale) / pageMetrics.width) * 100,
    heightPercent: ((canvasHeight / tileScale) / pageMetrics.height) * 100,
    visibleLeftPercent: (visLeft / pageRect.width) * 100,
    visibleTopPercent: (visTop / pageRect.height) * 100,
    visibleRightPercent: (visRight / pageRect.width) * 100,
    visibleBottomPercent: (visBottom / pageRect.height) * 100,
  };
}

function blobToTileUrl(blob: Blob): Promise<string | null> {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return Promise.resolve(URL.createObjectURL(blob));
  }
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  }
  return Promise.resolve(null);
}

async function encodeTileCanvasToUrl(scratch: HTMLCanvasElement): Promise<string | null> {
  if (typeof OffscreenCanvas !== "undefined" && scratch.width > 0 && scratch.height > 0) {
    try {
      const offscreen = new OffscreenCanvas(scratch.width, scratch.height);
      const context = offscreen.getContext("2d");
      if (context && typeof offscreen.convertToBlob === "function") {
        context.drawImage(scratch, 0, 0);
        const blob = await offscreen.convertToBlob({ type: "image/png" });
        return blobToTileUrl(blob);
      }
    } catch {
      // Fall back to HTMLCanvasElement.toBlob on older WebKit builds.
    }
  }
  if (typeof scratch.toBlob === "function") {
    return new Promise((resolve) => {
      try {
        scratch.toBlob((blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          void blobToTileUrl(blob).then(resolve);
        }, "image/png");
      } catch {
        resolve(null);
      }
    });
  }
  return null;
}

function revokeTileUrl(url: string | null | undefined): void {
  if (url && url.startsWith("blob:") && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

export const PdfPage = memo(function PdfPage({
  id,
  document,
  pageNumber,
  viewerWidth,
  scale,
  quality,
  renderZoom,
  layoutZoom = 1,
  scrollContainerRef,
  enableTextLayer = true,
  showLoading = true,
  searchTarget,
  highlightTarget,
  onSearchResult,
  className = "",
  onRendered,
  onPagePreview,
  onPageMetrics,
  onError,
}: PdfPageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tileBlobUrlRef = useRef<string | null>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const textLayerOverlayRef = useRef<HTMLDivElement>(null);
  const [rendering, setRendering] = useState(true);
  const [canvasReady, setCanvasReady] = useState(false);
  const [renderedBaseScale, setRenderedBaseScale] = useState(0);
  const [tileOverlay, setTileOverlay] = useState<{
    src: string;
    leftPercent: number;
    topPercent: number;
    widthPercent: number;
    heightPercent: number;
  } | null>(null);
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const containerWidth = viewerWidth && viewerWidth > 0 ? viewerWidth : measuredWidth;
  const [displayMetrics, setDisplayMetrics] = useState<PdfPageMetrics | null>(null);
  const renderTask = useRef<RenderTask | null>(null);
  const tileRenderTask = useRef<RenderTask | null>(null);
  const activeTileRef = useRef<{
    scale: number;
    leftPercent: number;
    topPercent: number;
    rightPercent: number;
    bottomPercent: number;
  } | null>(null);
  const textLayerTask = useRef<{ cancel: () => void } | null>(null);
  const textLayerSelectionCleanup = useRef<(() => void) | null>(null);
  const hasRenderedRef = useRef(false);
  const previewCapturedRef = useRef(false);
  const layoutZoomRef = useRef(Math.max(layoutZoom, 1));
  const callbacksRef = useRef({ onRendered, onPagePreview, onPageMetrics, onError, onSearchResult });
  layoutZoomRef.current = Math.max(layoutZoom, 1);

  useEffect(() => {
    const container = containerRef.current;
    const overlay = textLayerOverlayRef.current;
    if (!enableTextLayer || !canvasReady || !container || !overlay) return;
    return bindPageImageContextMenu(container, overlay);
  }, [canvasReady, enableTextLayer]);

  useEffect(() => {
    callbacksRef.current = { onRendered, onPagePreview, onPageMetrics, onError, onSearchResult };
  }, [onError, onPageMetrics, onPagePreview, onRendered, onSearchResult]);

  useEffect(() => () => {
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    revokeTileUrl(tileBlobUrlRef.current);
    tileBlobUrlRef.current = null;
    activeTileRef.current = null;
    hasRenderedRef.current = false;
    previewCapturedRef.current = false;
  }, []);

  useEffect(() => {
    if (viewerWidth && viewerWidth > 0) return;
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      // The viewer expands layout width so WebKit exposes the full scroll area.
      // Normalize it back to the fit width so zoom never retriggers PDF.js.
      const width = container.clientWidth / layoutZoomRef.current;
      setMeasuredWidth((previous) => (
        previous > 0 && Math.abs(previous - width) < 1 ? previous : width > 0 ? width : -1
      ));
    };
    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [viewerWidth]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !document || containerWidth === 0) return;

    let disposed = false;
    let page: PDFPageProxy | null = null;
    let renderCanvas: HTMLCanvasElement | null = null;
    if (!hasRenderedRef.current) setRendering(true);

    const render = async () => {
      try {
        const [loadedPage, referencePageMetrics] = await Promise.all([
          document.getPage(pageNumber),
          getReferencePageMetrics(document),
        ]);
        page = loadedPage;
        if (disposed) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const pageMetrics: PdfPageReferenceMetrics = {
          width: baseViewport.width,
          height: baseViewport.height,
          rotation: baseViewport.rotation,
        };
        let nextDisplayMetrics: PdfPageMetrics = pageMetrics;

        if (isPotentiallyOversizedPdfPage(pageMetrics, referencePageMetrics)) {
          const analysisScale = Math.min(
            1,
            CONTENT_BOUNDS_MAX_DIMENSION / Math.max(baseViewport.width, baseViewport.height, 1),
          );
          const analysisViewport = page.getViewport({ scale: analysisScale });
          const analysisCanvas = window.document.createElement("canvas");
          analysisCanvas.width = Math.max(1, Math.ceil(analysisViewport.width));
          analysisCanvas.height = Math.max(1, Math.ceil(analysisViewport.height));
          const analysisContext = analysisCanvas.getContext("2d");
          let contentBounds: PdfContentBounds | null = null;
          let analysisTask: RenderTask | null = null;

          if (analysisContext) {
            try {
              analysisTask = page.render({
                canvas: analysisCanvas,
                canvasContext: analysisContext,
                viewport: analysisViewport,
                recordOperations: true,
              });
              renderTask.current = analysisTask;
              await analysisTask.promise;
              if (disposed) return;
              contentBounds = getRecordedContentBounds(page);
            } catch (error) {
              if (disposed || (error as { name?: string })?.name === "RenderingCancelledException") return;
              // Content-bound analysis is an enhancement. If PDF.js cannot
              // record one page, render its original dimensions instead.
            } finally {
              if (renderTask.current === analysisTask) renderTask.current = null;
              analysisCanvas.width = 0;
              analysisCanvas.height = 0;
            }
          } else {
            analysisCanvas.width = 0;
            analysisCanvas.height = 0;
          }

          nextDisplayMetrics = getOversizedPdfPageCrop({
            pageWidth: baseViewport.width,
            pageHeight: baseViewport.height,
            pageRotation: baseViewport.rotation,
            referencePage: referencePageMetrics,
            contentBounds,
          }) ?? pageMetrics;
        }

        setDisplayMetrics((previous) => (
          previous?.width === nextDisplayMetrics.width && previous.height === nextDisplayMetrics.height
            ? previous
            : nextDisplayMetrics
        ));
        callbacksRef.current.onPageMetrics?.(pageNumber, nextDisplayMetrics);
        const renderScale = getSafePdfRenderScale({
          pageWidth: nextDisplayMetrics.width,
          pageHeight: nextDisplayMetrics.height,
          containerWidth,
          devicePixelRatio: window.devicePixelRatio,
          requestedScale: scale,
          quality,
          renderZoom,
        });
        const viewport = page.getViewport({ scale: renderScale });
        const targetWidth = Math.max(1, Math.floor(nextDisplayMetrics.width * renderScale));
        const targetHeight = Math.max(1, Math.floor(nextDisplayMetrics.height * renderScale));

        if (!hasRenderedRef.current) {
          const visibleContext = canvas.getContext("2d");
          if (!visibleContext) throw new Error("Canvas 2D context is unavailable");
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          canvas.style.width = "100%";
          canvas.style.height = "auto";

          const task = page.render({ canvas, canvasContext: visibleContext, viewport });
          renderTask.current = task;
          await task.promise;
          if (disposed) return;
        } else {
          renderCanvas = window.document.createElement("canvas");
          renderCanvas.width = targetWidth;
          renderCanvas.height = targetHeight;
          const context = renderCanvas.getContext("2d");
          if (!context) throw new Error("Canvas 2D context is unavailable");

          const task = page.render({ canvas: renderCanvas, canvasContext: context, viewport });
          renderTask.current = task;
          await task.promise;
          if (disposed) return;

          const visibleContext = canvas.getContext("2d");
          if (!visibleContext) throw new Error("Canvas 2D context is unavailable");
          canvas.width = renderCanvas.width;
          canvas.height = renderCanvas.height;
          canvas.style.width = "100%";
          canvas.style.height = "auto";
          visibleContext.drawImage(renderCanvas, 0, 0);
          renderCanvas.width = 0;
          renderCanvas.height = 0;
        }

        hasRenderedRef.current = true;
        setRenderedBaseScale(renderScale);
        setCanvasReady(true);
        setRendering(false);
        callbacksRef.current.onRendered?.(pageNumber);

        if (
          !previewCapturedRef.current
          && (renderZoom ?? 1) <= 1
          && callbacksRef.current.onPagePreview
          && typeof OffscreenCanvas !== "undefined"
          && canvas.width > 0
          && canvas.height > 0
        ) {
          previewCapturedRef.current = true;
          try {
            const thumbWidth = Math.min(320, canvas.width);
            const thumbHeight = Math.max(1, Math.round(canvas.height * (thumbWidth / canvas.width)));
            const offscreen = new OffscreenCanvas(thumbWidth, thumbHeight);
            const thumbContext = offscreen.getContext("2d");
            if (thumbContext && typeof offscreen.convertToBlob === "function") {
              thumbContext.drawImage(canvas, 0, 0, thumbWidth, thumbHeight);
              void offscreen.convertToBlob({ type: "image/webp", quality: 0.68 }).then((blob) => {
                if (disposed) return;
                const previewUrl = URL.createObjectURL(blob);
                callbacksRef.current.onPagePreview?.(pageNumber, previewUrl);
              }).catch(() => {});
            }
          } catch {
            // Preview snapshots are purely progressive; ignore unsupported WebViews.
          }
        }
      } catch (error) {
        if (disposed || (error as { name?: string })?.name === "RenderingCancelledException") return;
        setRendering(false);
        if (!hasRenderedRef.current) {
          callbacksRef.current.onError?.(pageNumber, error instanceof Error ? error : new Error(String(error)));
        }
      }
    };

    void render();

    return () => {
      disposed = true;
      renderTask.current?.cancel();
      renderTask.current = null;
      if (renderCanvas) {
        renderCanvas.width = 0;
        renderCanvas.height = 0;
      }
      page?.cleanup();
    };
  }, [containerWidth, document, pageNumber, quality, renderZoom, scale]);

  useEffect(() => {
    const container = containerRef.current;
    const textLayerContainer = textLayerRef.current;
    if (!enableTextLayer || !canvasReady || !container || !textLayerContainer || !document || containerWidth === 0) {
      textLayerTask.current?.cancel();
      textLayerTask.current = null;
      textLayerSelectionCleanup.current?.();
      textLayerSelectionCleanup.current = null;
      // replaceChildren 需要 Chrome 86；用 textContent 清空以兼容更旧的 Android WebView。
      if (textLayerContainer) textLayerContainer.textContent = "";
      return;
    }

    let disposed = false;

    const renderText = async () => {
      try {
        const page = await document.getPage(pageNumber);
        if (disposed) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: containerWidth / Math.max(displayMetrics?.width ?? baseViewport.width, 1),
        });
        textLayerTask.current?.cancel();
        textLayerSelectionCleanup.current?.();
        textLayerSelectionCleanup.current = null;
        textLayerContainer.textContent = "";
        // PDF.js positions spans as percentages but sizes their fonts and layer
        // dimensions through these page-level variables. Without the viewport
        // scale, selectable text collapses into the wrong columns even though
        // the canvas itself remains visually correct.
        textLayerContainer.style.setProperty("--total-scale-factor", String(viewport.scale));
        textLayerContainer.style.setProperty("--scale-round-x", "1px");
        textLayerContainer.style.setProperty("--scale-round-y", "1px");
        const task = new TextLayer({
          textContentSource: page.streamTextContent({
            includeMarkedContent: true,
            disableNormalization: true,
          }),
          container: textLayerContainer,
          viewport,
        });
        textLayerTask.current = task;
        await task.render();
        if (disposed) return;

        const endOfContent = window.document.createElement("div");
        endOfContent.className = "endOfContent";
        textLayerContainer.append(endOfContent);
        textLayerSelectionCleanup.current = bindPdfTextLayerSelection(textLayerContainer, endOfContent);
        setTextLayerVersion((version) => version + 1);
      } catch (error) {
        if (disposed || (error as { name?: string })?.name === "AbortException") return;
        textLayerContainer.textContent = "";
        if (searchTarget) callbacksRef.current.onSearchResult?.({ status: "unavailable", matches: 0 }, null);
      }
    };

    void renderText();
    return () => {
      disposed = true;
      textLayerTask.current?.cancel();
      textLayerTask.current = null;
      textLayerSelectionCleanup.current?.();
      textLayerSelectionCleanup.current = null;
      textLayerContainer.textContent = "";
      textLayerContainer.style.removeProperty("--total-scale-factor");
      textLayerContainer.style.removeProperty("--scale-round-x");
      textLayerContainer.style.removeProperty("--scale-round-y");
    };
  }, [canvasReady, containerWidth, displayMetrics, document, enableTextLayer, pageNumber]);

  useEffect(() => {
    const layer = textLayerRef.current;
    const container = containerRef.current;
    if (!searchTarget || !layer || !container || !textLayerVersion || !enableTextLayer) return;
    const found = findPdfSearchRanges(layer, searchTarget.query, searchTarget.quote);
    const ranges = searchTarget.outline
      ? selectPdfOutlineTitleRanges(container, found.ranges, searchTarget.outline, layer)
      : found.ranges;
    const activeIndex = Math.max(0, Math.min(searchTarget.activeIndex ?? 0, ranges.length - 1));
    const { active, cleanup } = paintPdfSearchRanges(container, ranges, activeIndex);
    if (!searchTarget.outline) callbacksRef.current.onSearchResult?.(found.result, active);
    return cleanup;
  }, [textLayerVersion, enableTextLayer, layoutZoom, searchTarget?.query, searchTarget?.quote, searchTarget?.activeIndex, searchTarget?.focusToken, searchTarget?.outline?.top, searchTarget?.outline?.left, searchTarget?.outline?.right, searchTarget?.outline?.bottom]);

  useEffect(() => {
    const layer = textLayerRef.current;
    const container = containerRef.current;
    if (!highlightTarget || !layer || !container || !textLayerVersion || !enableTextLayer) return;
    let found = { ranges: [] as Range[] };
    for (const candidate of pdfOutlineTitleCandidates(highlightTarget.title)) {
      found = findPdfSearchRanges(layer, "", candidate);
      if (found.ranges.length) break;
    }
    const precise = selectPdfOutlineTitleRanges(container, found.ranges, highlightTarget.outline, layer);
    // Image-map bookmark boxes frame the article body, so a vertical headline can
    // sit outside the box. Fall back only when the title occurs exactly once.
    const ranges = precise.length ? precise : found.ranges.length === 1 ? found.ranges : [];
    if (!ranges.length) return;
    const { cleanup } = paintPdfSearchRanges(container, ranges, 0);
    return cleanup;
  }, [textLayerVersion, enableTextLayer, layoutZoom, highlightTarget?.title, highlightTarget?.token, highlightTarget?.outline?.top, highlightTarget?.outline?.left, highlightTarget?.outline?.right, highlightTarget?.outline?.bottom]);

  useEffect(() => {
    activeTileRef.current = null;
    revokeTileUrl(tileBlobUrlRef.current);
    tileBlobUrlRef.current = null;
    setTileOverlay(null);
  }, [document, pageNumber]);

  useEffect(() => {
    const clearTile = () => {
      tileRenderTask.current?.cancel();
      tileRenderTask.current = null;
      activeTileRef.current = null;
      if (tileBlobUrlRef.current) {
        revokeTileUrl(tileBlobUrlRef.current);
        tileBlobUrlRef.current = null;
      }
      setTileOverlay((previous) => (previous === null ? previous : null));
    };

    const effectiveRenderZoom = renderZoom ?? 1;
    const container = containerRef.current;
    if (
      !canvasReady
      || !container
      || !document
      || !displayMetrics
      || !(containerWidth > 0)
      || !(renderedBaseScale > 0)
      || effectiveRenderZoom <= 1.01
      || Math.abs(effectiveRenderZoom - layoutZoom) > 0.01
    ) {
      clearTile();
      return;
    }

    const desiredScale = getDesiredPdfRenderScale({
      pageWidth: displayMetrics.width,
      containerWidth,
      devicePixelRatio: window.devicePixelRatio,
      requestedScale: scale,
      quality,
      renderZoom: effectiveRenderZoom,
    });
    if (desiredScale <= renderedBaseScale * TILE_SCALE_THRESHOLD) {
      clearTile();
      return;
    }

    let disposed = false;
    let settleTimer: number | null = null;
    let offscreenCanvas: HTMLCanvasElement | null = null;
    let loadedPage: PDFPageProxy | null = null;

    const releaseOffscreen = () => {
      if (offscreenCanvas) {
        offscreenCanvas.width = 0;
        offscreenCanvas.height = 0;
        offscreenCanvas = null;
      }
    };

    const renderVisibleTile = async () => {
      if (disposed || !container.isConnected) return;
      const pageRect = container.getBoundingClientRect();
      const scrollHost = scrollContainerRef?.current;
      const viewportRect = scrollHost
        ? scrollHost.getBoundingClientRect()
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };

      const spec = computePdfViewportTile({
        pageMetrics: displayMetrics,
        pageRect,
        viewportRect,
        desiredScale,
        baseScale: renderedBaseScale,
      });
      if (!spec) {
        clearTile();
        return;
      }

      const active = activeTileRef.current;
      if (
        active
        && Math.abs(active.scale - spec.scale) < 0.02
        && spec.visibleLeftPercent >= active.leftPercent - 0.5
        && spec.visibleTopPercent >= active.topPercent - 0.5
        && spec.visibleRightPercent <= active.rightPercent + 0.5
        && spec.visibleBottomPercent <= active.bottomPercent + 0.5
      ) {
        return;
      }

      tileRenderTask.current?.cancel();
      tileRenderTask.current = null;
      releaseOffscreen();

      try {
        loadedPage ??= await document.getPage(pageNumber);
        if (disposed) return;

        const viewport = loadedPage.getViewport({
          scale: spec.scale,
          offsetX: -spec.offsetX,
          offsetY: -spec.offsetY,
        });
        const scratch = window.document.createElement("canvas");
        scratch.width = spec.canvasWidth;
        scratch.height = spec.canvasHeight;
        offscreenCanvas = scratch;
        const context = scratch.getContext("2d");
        if (!context) return;

        const task = loadedPage.render({ canvas: scratch, canvasContext: context, viewport });
        tileRenderTask.current = task;
        await task.promise;
        if (disposed || tileRenderTask.current !== task) return;
        tileRenderTask.current = null;

        const nextUrl = await encodeTileCanvasToUrl(scratch);
        releaseOffscreen();
        if (!nextUrl) return;
        if (disposed) {
          revokeTileUrl(nextUrl);
          return;
        }

        const previousUrl = tileBlobUrlRef.current;
        tileBlobUrlRef.current = nextUrl;
        setTileOverlay({
          src: nextUrl,
          leftPercent: spec.leftPercent,
          topPercent: spec.topPercent,
          widthPercent: spec.widthPercent,
          heightPercent: spec.heightPercent,
        });
        if (previousUrl && previousUrl !== nextUrl) {
          revokeTileUrl(previousUrl);
        }

        activeTileRef.current = {
          scale: spec.scale,
          leftPercent: spec.leftPercent,
          topPercent: spec.topPercent,
          rightPercent: spec.leftPercent + spec.widthPercent,
          bottomPercent: spec.topPercent + spec.heightPercent,
        };
      } catch (error) {
        if (disposed || (error as { name?: string })?.name === "RenderingCancelledException") return;
      } finally {
        releaseOffscreen();
      }
    };

    const scheduleRender = () => {
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        void renderVisibleTile();
      }, TILE_SCROLL_SETTLE_MS);
    };

    void renderVisibleTile();
    const scrollTarget: EventTarget = scrollContainerRef?.current ?? window;
    scrollTarget.addEventListener("scroll", scheduleRender, { passive: true });
    window.addEventListener("resize", scheduleRender);

    return () => {
      disposed = true;
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      scrollTarget.removeEventListener("scroll", scheduleRender);
      window.removeEventListener("resize", scheduleRender);
      tileRenderTask.current?.cancel();
      tileRenderTask.current = null;
      releaseOffscreen();
    };
  }, [
    canvasReady,
    containerWidth,
    displayMetrics,
    document,
    layoutZoom,
    pageNumber,
    quality,
    renderZoom,
    renderedBaseScale,
    scale,
    scrollContainerRef,
  ]);

  return (
    <div ref={containerRef} id={id} data-pdf-page-content className={`relative h-full overflow-hidden ${className}`}>
      <canvas ref={canvasRef} className="block w-full h-auto" data-pdf-render-zoom={renderZoom ?? 1} />
      {tileOverlay ? (
        <img
          src={tileOverlay.src}
          alt=""
          aria-hidden="true"
          data-pdf-tile-canvas
          className="pointer-events-none absolute block select-none"
          style={{
            left: `${tileOverlay.leftPercent}%`,
            top: `${tileOverlay.topPercent}%`,
            width: `${tileOverlay.widthPercent}%`,
            height: `${tileOverlay.heightPercent}%`,
          }}
        />
      ) : null}
      {enableTextLayer ? (
        <div
          ref={textLayerOverlayRef}
          className="absolute left-0 top-0 z-[2] origin-top-left will-change-transform"
          style={{
            width: `${100 / Math.max(layoutZoom, 1)}%`,
            height: `${100 / Math.max(layoutZoom, 1)}%`,
            transform: `scale(${Math.max(layoutZoom, 1)})`,
          }}
          data-pdf-text-layer-scale
        >
          <div ref={textLayerRef} className="textLayer" data-pdf-text-layer />
        </div>
      ) : null}
      {rendering && showLoading && (
        <div className="absolute inset-0 z-10 bg-paper/85" data-pdf-page-loading>
          <div
            className="sticky left-0 top-[50vh] flex -translate-y-1/2 items-center justify-center gap-2.5 py-6"
            style={{ width: `${100 / Math.max(layoutZoom, 1)}%` }}
            data-pdf-page-loading-message
          >
            <div className="w-4 h-4 border-2 border-red border-t-transparent rounded-full animate-spin" />
            <span className="text-sm text-ink">正在加载第 {pageNumber} 页</span>
          </div>
        </div>
      )}
    </div>
  );
});
