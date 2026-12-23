import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { PdfPage } from "./PdfPage";
import { isAppleWebKitCanvasConstrained } from "./canvasLimits";
import type { PdfOutlineHighlightTarget, PdfSearchTarget, PdfSearchResult } from "./searchText";

interface PdfViewerProps {
  document: PDFDocumentProxy;
  initialPage?: number;
  scale?: number;
  quality?: number;
  zoomEnabled?: boolean;
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
  onZoomEnabledChange?: (enabled: boolean) => void;
  className?: string;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  onPageChange?: (page: number) => void;
  onPageRendered?: (page: number) => void;
  onPageError?: (page: number, error: Error) => void;
  enableTextLayer?: boolean;
  suppressPageLoading?: boolean;
  searchTarget?: PdfSearchTarget;
  highlightTarget?: PdfOutlineHighlightTarget;
  onSearchResult?: (result: PdfSearchResult) => void;
}

interface VisiblePage {
  top: number;
  bottom: number;
}

const DEFAULT_PAGE_ASPECT_RATIO = 210 / 297;
const PAGE_PRELOAD_MARGIN = "25% 0px";
const PAGE_GAP_CLASS = "mb-6";
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const CLICK_ZOOM_STEP = 0.5;
const WHEEL_ZOOM_STEP = 0.25;
const RENDER_ZOOM_SETTLE_MS = 180;
const TEXT_LAYER_SETTLE_MS = 220;
const TEXT_ZOOM_DELAY_MS = 350;
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_SLOP_PX = 24;
const MAX_CONSTRAINED_RESIDENT_PAGES = 3;
const MAX_WEBKIT_ZOOMED_RESIDENT_PAGES = 2;
const MAX_PAGE_PREVIEWS = 16;
const PINCH_ZOOM_EPSILON = 0.005;

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  scrollLeft: number;
  scrollTop: number;
  moved: boolean;
  selectingText: boolean;
  hadSelection: boolean;
}

interface PointerPosition {
  clientX: number;
  clientY: number;
}

interface PinchState {
  pointerIds: [number, number];
  startDistance: number;
  startZoom: number;
  lastZoom: number;
}

function clampPage(page: number, numPages: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(Math.trunc(page), 1), Math.max(numPages, 1));
}

function clampZoom(zoom: number): number {
  return Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM);
}

function hasActiveTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && selection.rangeCount > 0 && !selection.isCollapsed);
}

function hasTouchInput(): boolean {
  return window.navigator.maxTouchPoints > 0 || (
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches
  );
}

function shouldConstrainPageResidency(touchInput: boolean): boolean {
  const deviceMemory = (window.navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const narrowViewport = typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 767px)").matches;
  return touchInput || narrowViewport || (typeof deviceMemory === "number" && deviceMemory <= 4);
}

export function selectResidentPages(
  pages: Iterable<number>,
  currentPage: number,
  constrained: boolean,
  pendingSearchPage: number | null = null,
  maxConstrainedPages: number = MAX_CONSTRAINED_RESIDENT_PAGES,
): Set<number> {
  const candidates = [...new Set([...pages, currentPage, pendingSearchPage ?? 0])].filter((page) => page > 0);
  if (!constrained || candidates.length <= maxConstrainedPages) return new Set(candidates);

  candidates.sort((left, right) => (
    Number(right === pendingSearchPage) - Number(left === pendingSearchPage)
    || Math.abs(left - currentPage) - Math.abs(right - currentPage) || left - right
  ));
  return new Set(candidates.slice(0, maxConstrainedPages));
}

export function PdfViewer({
  document,
  initialPage = 1,
  scale,
  quality,
  zoomEnabled = false,
  zoom = 1,
  onZoomChange,
  onZoomEnabledChange,
  className = "",
  scrollContainerRef,
  onPageChange,
  onPageRendered,
  onPageError,
  enableTextLayer = true,
  suppressPageLoading = false,
  searchTarget,
  highlightTarget,
  onSearchResult,
}: PdfViewerProps) {
  const normalizedInitialPage = clampPage(initialPage, document.numPages);
  const [loadedPages, setLoadedPages] = useState<Set<number>>(() => new Set([normalizedInitialPage]));
  const [failedPages, setFailedPages] = useState<Set<number>>(new Set());
  const [pageAspectRatios, setPageAspectRatios] = useState<Map<number, number>>(new Map());
  const [pagePreviews, setPagePreviews] = useState<Map<number, string>>(new Map());
  const [defaultPageAspectRatio, setDefaultPageAspectRatio] = useState(DEFAULT_PAGE_ASPECT_RATIO);
  const [viewerWidth, setViewerWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const zoomContentRef = useRef<HTMLDivElement>(null);
  const previewUrlsRef = useRef<Map<number, string>>(new Map());
  const currentPageRef = useRef(normalizedInitialPage);
  const pagesInLoadRangeRef = useRef<Set<number>>(new Set([normalizedInitialPage]));
  const previousZoomRef = useRef(1);
  const zoomAnchorRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const activeTouchPointersRef = useRef<Map<number, PointerPosition>>(new Map());
  const pinchRef = useRef<PinchState | null>(null);
  const textLayerSettleTimerRef = useRef<number | null>(null);
  const textZoomTimerRef = useRef<number | null>(null);
  const lastTextZoomClickRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const effectiveZoom = zoomEnabled ? clampZoom(zoom) : 1;
  const zoomEnabledRef = useRef(zoomEnabled);
  zoomEnabledRef.current = zoomEnabled;
  const [renderZoom, setRenderZoom] = useState(effectiveZoom);
  const [touchInput] = useState(hasTouchInput);
  const [appleWebKitConstrained] = useState(() => isAppleWebKitCanvasConstrained());
  const [constrainedResidency] = useState(() => shouldConstrainPageResidency(touchInput) || appleWebKitConstrained);
  const maxResidentPages = appleWebKitConstrained && effectiveZoom > 1.25
    ? MAX_WEBKIT_ZOOMED_RESIDENT_PAGES
    : MAX_CONSTRAINED_RESIDENT_PAGES;
  const maxResidentPagesRef = useRef(maxResidentPages);
  maxResidentPagesRef.current = maxResidentPages;

  useEffect(() => {
    if (!constrainedResidency) return;
    setLoadedPages((previous) => (
      previous.size <= maxResidentPages
        ? previous
        : selectResidentPages(previous, currentPageRef.current, true, pendingSearchPageRef.current, maxResidentPages)
    ));
  }, [constrainedResidency, maxResidentPages]);
  const [activeTextLayerPage, setActiveTextLayerPage] = useState<number | null>(normalizedInitialPage);
  const textLayerEnabled = enableTextLayer;
  const lastSearchFocusRef = useRef("");
  const pendingSearchPageRef = useRef<number | null>(null);
  const searchKey = searchTarget ? JSON.stringify([searchTarget.page, searchTarget.query, searchTarget.quote, searchTarget.activeIndex, searchTarget.focusToken, searchTarget.outline]) : "";

  useLayoutEffect(() => {
    const page = searchTarget?.page;
    pendingSearchPageRef.current = page && page >= 1 && page <= document.numPages ? page : null;
  }, [document, searchKey]);

  useEffect(() => { lastSearchFocusRef.current = ""; }, [document]);

  useEffect(() => {
    const position = searchTarget?.outline;
    if (!position || !pageAspectRatios.has(searchTarget.page) || lastSearchFocusRef.current === searchKey) return;
    const page = containerRef.current?.querySelector<HTMLElement>(`[data-page="${searchTarget.page}"]`);
    if (!page) return;
    const frame = window.requestAnimationFrame(() => {
      if (!page.isConnected || lastSearchFocusRef.current === searchKey) return;
      const root = scrollContainerRef?.current;
      const rect = page.getBoundingClientRect();
      const controlsHeight = root?.querySelector("[data-reader-controls]")?.getBoundingClientRect().height ?? 0;
      const top = rect.top + rect.height * position.top;
      if (root) {
        const bounds = root.getBoundingClientRect();
        root.scrollTo({
          top: Math.max(0, root.scrollTop + top - bounds.top - controlsHeight - 16),
          ...(position.left !== undefined ? { left: Math.max(0, root.scrollLeft + rect.left + rect.width * position.left - bounds.left - root.clientWidth / 2) } : {}),
        });
      } else {
        window.scrollTo({ top: Math.max(0, window.scrollY + top - 16) });
      }
      lastSearchFocusRef.current = searchKey;
      pendingSearchPageRef.current = null;
      onSearchResult?.({ status: "outline", matches: 0 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [document, searchKey, pageAspectRatios, onSearchResult, scrollContainerRef]);

  const handleSearchResult = useCallback((result: PdfSearchResult, active: HTMLElement | null) => {
    if (searchTarget?.outline) return;
    pendingSearchPageRef.current = null;
    onSearchResult?.(result);
    if (!active || lastSearchFocusRef.current === searchKey) return;
    lastSearchFocusRef.current = searchKey;
    window.requestAnimationFrame(() => {
      if (!active.isConnected) return;
      const root = scrollContainerRef?.current;
      if (!root) { active.scrollIntoView({ block: "center", inline: "center" }); return; }
      const rect = active.getBoundingClientRect();
      const bounds = root.getBoundingClientRect();
      root.scrollTo({
        top: Math.max(0, root.scrollTop + rect.top - bounds.top - root.clientHeight / 2),
        left: Math.max(0, root.scrollLeft + rect.left - bounds.left - root.clientWidth / 2),
      });
    });
  }, [onSearchResult, scrollContainerRef, searchKey, searchTarget?.outline]);

  const scheduleTextLayerForPage = useCallback((pageNumber: number) => {
    if (!textLayerEnabled || !constrainedResidency) return;
    if (textLayerSettleTimerRef.current !== null) {
      window.clearTimeout(textLayerSettleTimerRef.current);
    }
    setActiveTextLayerPage(null);
    textLayerSettleTimerRef.current = window.setTimeout(() => {
      textLayerSettleTimerRef.current = null;
      setActiveTextLayerPage(pageNumber);
    }, TEXT_LAYER_SETTLE_MS);
  }, [constrainedResidency, textLayerEnabled]);

  useEffect(() => () => {
    if (textLayerSettleTimerRef.current !== null) {
      window.clearTimeout(textLayerSettleTimerRef.current);
    }
    if (textZoomTimerRef.current !== null) {
      window.clearTimeout(textZoomTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setRenderZoom((previous) => (previous === effectiveZoom ? previous : effectiveZoom));
    }, RENDER_ZOOM_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [effectiveZoom]);

  useLayoutEffect(() => {
    const previousZoom = previousZoomRef.current;
    if (previousZoom === effectiveZoom) return;

    const scrollContainer = scrollContainerRef?.current;
    const container = containerRef.current;
    if (scrollContainer && container) {
      const rootRect = scrollContainer.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const anchor = zoomAnchorRef.current;
      const focusX = anchor ? anchor.clientX - rootRect.left : scrollContainer.clientWidth / 2;
      const focusY = anchor ? anchor.clientY - rootRect.top : scrollContainer.clientHeight / 2;
      const containerLeft = scrollContainer.scrollLeft + containerRect.left - rootRect.left;
      const containerTop = scrollContainer.scrollTop + containerRect.top - rootRect.top;
      const localX = (scrollContainer.scrollLeft + focusX - containerLeft) / previousZoom;
      const localY = (scrollContainer.scrollTop + focusY - containerTop) / previousZoom;
      const ratio = effectiveZoom / previousZoom;

      scrollContainer.scrollLeft = effectiveZoom === 1
        ? 0
        : containerLeft + localX * effectiveZoom - focusX;
      scrollContainer.scrollTop = containerTop + localY * effectiveZoom - focusY;
      if (!Number.isFinite(ratio)) scrollContainer.scrollLeft = 0;
    }

    previousZoomRef.current = effectiveZoom;
    zoomAnchorRef.current = null;
  }, [effectiveZoom, scrollContainerRef]);

  const addPage = useCallback((pageNumber: number) => {
    if (pageNumber < 1 || pageNumber > document.numPages) return;
    setLoadedPages((previous) => {
      if (previous.has(pageNumber)) return previous;
      const next = new Set(previous);
      next.add(pageNumber);
      return next;
    });
  }, [document.numPages]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      const width = container.clientWidth;
      setViewerWidth((previous) => (
        previous > 0 && Math.abs(previous - width) < 1 ? previous : width > 0 ? width : 0
      ));
    };
    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    for (const url of previewUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    previewUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    for (const url of previewUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    previewUrlsRef.current.clear();
    const pageNumber = clampPage(initialPage, document.numPages);
    setLoadedPages(new Set([pageNumber]));
    setFailedPages(new Set());
    setPageAspectRatios(new Map());
    setPagePreviews(new Map());
    setDefaultPageAspectRatio(DEFAULT_PAGE_ASPECT_RATIO);
    currentPageRef.current = pageNumber;
    pagesInLoadRangeRef.current = new Set([pageNumber]);
    if (textLayerSettleTimerRef.current !== null) {
      window.clearTimeout(textLayerSettleTimerRef.current);
      textLayerSettleTimerRef.current = null;
    }
    setActiveTextLayerPage(pageNumber);
  }, [document, document.numPages, initialPage]);

  useEffect(() => {
    if (searchTarget && searchTarget.page >= 1 && searchTarget.page <= document.numPages) {
      addPage(searchTarget.page);
    }
  }, [addPage, document, document.numPages, initialPage, searchTarget?.page, searchTarget?.query, searchTarget?.quote, searchTarget?.activeIndex, searchTarget?.focusToken]);


  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const pagesInRange = pagesInLoadRangeRef.current;
        for (const entry of entries) {
          const pageNumber = Number(entry.target.getAttribute("data-page"));
          if (!pageNumber) continue;
          if (entry.isIntersecting) pagesInRange.add(pageNumber);
          else pagesInRange.delete(pageNumber);
        }
        setLoadedPages(() => selectResidentPages(
          pagesInRange,
          currentPageRef.current,
          constrainedResidency,
          pendingSearchPageRef.current,
          maxResidentPagesRef.current,
        ));
      },
      {
        root: scrollContainerRef?.current ?? null,
        rootMargin: constrainedResidency ? "5% 0px" : PAGE_PRELOAD_MARGIN,
      },
    );

    container.querySelectorAll("[data-pdf-page]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [addPage, constrainedResidency, document, scrollContainerRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !onPageChange) return;

    const visiblePages = new Map<number, VisiblePage>();
    const root = scrollContainerRef?.current ?? null;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageNumber = Number(entry.target.getAttribute("data-page"));
          if (!pageNumber) continue;
          if (entry.isIntersecting) {
            visiblePages.set(pageNumber, {
              top: entry.boundingClientRect.top,
              bottom: entry.boundingClientRect.bottom,
            });
          } else {
            visiblePages.delete(pageNumber);
          }
        }

        if (visiblePages.size === 0) return;
        const atDocumentEnd = root
          ? Math.ceil(root.scrollTop + root.clientHeight) >= root.scrollHeight - 1
          : Math.ceil(window.scrollY + window.innerHeight) >= window.document.documentElement.scrollHeight - 1;
        const lastPageIsVisible = visiblePages.has(document.numPages);
        const rootTop = root?.getBoundingClientRect().top ?? 0;
        const focusLine = rootTop + 72;
        const pageNumber = atDocumentEnd && lastPageIsVisible
          ? document.numPages
          : [...visiblePages.entries()].sort(([, a], [, b]) => {
              const aContainsFocus = a.top <= focusLine && a.bottom > focusLine;
              const bContainsFocus = b.top <= focusLine && b.bottom > focusLine;
              if (aContainsFocus !== bContainsFocus) return aContainsFocus ? -1 : 1;
              return Math.abs(a.top - focusLine) - Math.abs(b.top - focusLine);
            })[0]![0];

        if (pageNumber !== currentPageRef.current) {
          const previousPage = currentPageRef.current;
          currentPageRef.current = pageNumber;
          setLoadedPages((previous) => {
            const next = new Set(previous).add(pageNumber);
            if (!pagesInLoadRangeRef.current.has(previousPage)) next.delete(previousPage);
            return selectResidentPages(
              next,
              pageNumber,
              constrainedResidency,
              pendingSearchPageRef.current,
              maxResidentPagesRef.current,
            );
          });
          scheduleTextLayerForPage(pageNumber);
          onPageChange(pageNumber);
        }
      },
      {
        root,
        threshold: [0, 0.25, 0.5, 0.75, 1],
      },
    );

    container.querySelectorAll("[data-pdf-page]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [constrainedResidency, document, onPageChange, scheduleTextLayerForPage, scrollContainerRef]);

  const handlePageError = useCallback((pageNumber: number, error: Error) => {
    setLoadedPages((previous) => {
      const next = new Set(previous);
      next.delete(pageNumber);
      return next;
    });
    setFailedPages((previous) => new Set(previous).add(pageNumber));
    onPageError?.(pageNumber, error);
  }, [onPageError]);

  const handlePagePreview = useCallback((pageNumber: number, previewUrl: string) => {
    const existing = previewUrlsRef.current.get(pageNumber);
    if (existing && existing !== previewUrl) {
      URL.revokeObjectURL(existing);
    }
    previewUrlsRef.current.delete(pageNumber);
    previewUrlsRef.current.set(pageNumber, previewUrl);
    while (previewUrlsRef.current.size > MAX_PAGE_PREVIEWS) {
      const oldest = previewUrlsRef.current.entries().next().value as [number, string] | undefined;
      if (!oldest) break;
      previewUrlsRef.current.delete(oldest[0]);
      URL.revokeObjectURL(oldest[1]);
    }
    setPagePreviews(new Map(previewUrlsRef.current));
  }, []);

  const handleRetryPage = (pageNumber: number) => {
    setFailedPages((previous) => {
      const next = new Set(previous);
      next.delete(pageNumber);
      return next;
    });
    addPage(pageNumber);
  };

  const handlePageMetrics = useCallback((pageNumber: number, { width, height }: { width: number; height: number }) => {
    if (!(width > 0) || !(height > 0)) return;
    const aspectRatio = width / height;
    setPageAspectRatios((previous) => {
      if (previous.get(pageNumber) === aspectRatio) return previous;
      const next = new Map(previous);
      next.set(pageNumber, aspectRatio);
      return next;
    });
    if (pageNumber === normalizedInitialPage) setDefaultPageAspectRatio(aspectRatio);
  }, [normalizedInitialPage]);

  const pages = Array.from({ length: document.numPages }, (_, index) => index + 1);

  const capturePointer = (element: HTMLDivElement, pointerId: number) => {
    if (typeof element.setPointerCapture === "function") element.setPointerCapture(pointerId);
  };

  const releasePointer = (element: HTMLDivElement, pointerId: number) => {
    if (typeof element.hasPointerCapture === "function" && element.hasPointerCapture(pointerId)) {
      element.releasePointerCapture(pointerId);
    }
  };

  const cancelPendingTextZoom = () => {
    if (textZoomTimerRef.current !== null) {
      window.clearTimeout(textZoomTimerRef.current);
      textZoomTimerRef.current = null;
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if ((event.target as Element).closest("button")) return;
    const scrollContainer = scrollContainerRef?.current;
    if (!scrollContainer) return;
    if (zoomContentRef.current?.dataset.selfSelectionManipulating === "true") return;
    const selfSelectionActive = zoomContentRef.current?.dataset.selfSelectionActive === "true";
    // A desktop click that would disturb an existing text selection (clear it
    // or collapse it) is a selection gesture, not a request to zoom.
    const selectingText = event.pointerType === "mouse"
      && Boolean((event.target as Element).closest("[data-pdf-text-layer] span"));
    const hadSelection = event.pointerType === "mouse" && (hasActiveTextSelection() || selfSelectionActive);

    if (event.pointerType === "touch") {
      const activePointers = activeTouchPointersRef.current;
      activePointers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });

      if (activePointers.size >= 2 && onZoomChange) {
        const pointerEntries = [...activePointers.entries()];
        const firstEntry = pointerEntries[0];
        const secondEntry = pointerEntries[1];
        if (!firstEntry || !secondEntry) return;
        const [firstPointerId, first] = firstEntry;
        const [secondPointerId, second] = secondEntry;
        const startDistance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
        if (startDistance > 0) {
          event.preventDefault();
          capturePointer(event.currentTarget, firstPointerId);
          capturePointer(event.currentTarget, secondPointerId);
          dragRef.current = null;
          pinchRef.current = {
            pointerIds: [firstPointerId, secondPointerId],
            startDistance,
            startZoom: effectiveZoom,
            lastZoom: effectiveZoom,
          };
          if (!zoomEnabled) {
            onZoomChange(effectiveZoom);
            onZoomEnabledChange?.(true);
          }
          return;
        }
      }

      // Preserve native one-finger vertical scrolling until a pinch starts.
      if (!zoomEnabled) return;
    } else if (!zoomEnabled) {
      return;
    }

    if (event.pointerType !== "touch" && !selectingText && !selfSelectionActive) {
      event.preventDefault();
      capturePointer(event.currentTarget, event.pointerId);
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: scrollContainer.scrollLeft,
      scrollTop: scrollContainer.scrollTop,
      moved: false,
      selectingText,
      hadSelection,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      const activePointers = activeTouchPointersRef.current;
      if (activePointers.has(event.pointerId)) {
        activePointers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
      }

      const pinch = pinchRef.current;
      if (pinch?.pointerIds.includes(event.pointerId) && onZoomChange) {
        const first = activePointers.get(pinch.pointerIds[0]);
        const second = activePointers.get(pinch.pointerIds[1]);
        if (!first || !second) return;

        const distance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
        const nextZoom = clampZoom(pinch.startZoom * (distance / pinch.startDistance));
        if (
          Math.abs(nextZoom - pinch.lastZoom) >= PINCH_ZOOM_EPSILON
          || (nextZoom === MIN_ZOOM && pinch.lastZoom !== MIN_ZOOM)
          || (nextZoom === MAX_ZOOM && pinch.lastZoom !== MAX_ZOOM)
        ) {
          pinch.lastZoom = nextZoom;
          zoomAnchorRef.current = {
            clientX: (first.clientX + second.clientX) / 2,
            clientY: (first.clientY + second.clientY) / 2,
          };
          onZoomChange(nextZoom);
        }
        event.preventDefault();
        return;
      }
    }

    const drag = dragRef.current;
    const scrollContainer = scrollContainerRef?.current;
    if (!drag || drag.pointerId !== event.pointerId || !scrollContainer) return;
    if (zoomContentRef.current?.dataset.selfSelectionManipulating === "true") {
      dragRef.current = null;
      return;
    }
    if (event.pointerType === "touch" && window.getSelection()?.isCollapsed === false) return;

    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (drag.selectingText) {
      if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) drag.moved = true;
      return;
    }
    if (!drag.moved) {
      const dragSlop = event.pointerType === "touch" ? 10 : 4;
      if (Math.abs(deltaX) <= dragSlop && Math.abs(deltaY) <= dragSlop) return;
      drag.moved = true;
      capturePointer(event.currentTarget, event.pointerId);
    }
    scrollContainer.scrollLeft = drag.scrollLeft - deltaX;
    scrollContainer.scrollTop = drag.scrollTop - deltaY;
    event.preventDefault();
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      const activePointers = activeTouchPointersRef.current;
      activePointers.delete(event.pointerId);
      const pinch = pinchRef.current;
      if (pinch?.pointerIds.includes(event.pointerId)) {
        pinchRef.current = null;
        dragRef.current = null;
        releasePointer(event.currentTarget, event.pointerId);

        if (effectiveZoom <= MIN_ZOOM && onZoomEnabledChange) {
          for (const pointerId of activePointers.keys()) releasePointer(event.currentTarget, pointerId);
          activePointers.clear();
          onZoomEnabledChange(false);
          return;
        }

        const remainingPointer = activePointers.entries().next().value as [number, PointerPosition] | undefined;
        const scrollContainer = scrollContainerRef?.current;
        if (remainingPointer && scrollContainer) {
          const [pointerId, position] = remainingPointer;
          dragRef.current = {
            pointerId,
            startX: position.clientX,
            startY: position.clientY,
            scrollLeft: scrollContainer.scrollLeft,
            scrollTop: scrollContainer.scrollTop,
            moved: true,
            selectingText: false,
            hadSelection: false,
          };
        }
        return;
      }
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (
      !drag.moved
      && event.pointerType !== "touch"
      && event.type === "pointerup"
      && onZoomChange
      && !drag.hadSelection
    ) {
      // Blank-area clicks zoom immediately. Clicks on selectable text zoom
      // after a short delay so a double click can still select a word without
      // zooming; a second click near the first cancels the pending zoom.
      const zoomDelta = event.shiftKey ? -CLICK_ZOOM_STEP : CLICK_ZOOM_STEP;
      if (!drag.selectingText) {
        cancelPendingTextZoom();
        zoomAnchorRef.current = { clientX: event.clientX, clientY: event.clientY };
        onZoomChange(clampZoom(effectiveZoom + zoomDelta));
      } else {
        const now = performance.now();
        const last = lastTextZoomClickRef.current;
        const isDoubleClick = last !== null
          && now - last.time <= DOUBLE_CLICK_MS
          && Math.hypot(event.clientX - last.x, event.clientY - last.y) <= DOUBLE_CLICK_SLOP_PX;
        lastTextZoomClickRef.current = { time: now, x: event.clientX, y: event.clientY };
        cancelPendingTextZoom();
        if (!isDoubleClick) {
          zoomAnchorRef.current = { clientX: event.clientX, clientY: event.clientY };
          textZoomTimerRef.current = window.setTimeout(() => {
            textZoomTimerRef.current = null;
            if (!zoomEnabledRef.current) return;
            onZoomChange(clampZoom(effectiveZoom + zoomDelta));
          }, TEXT_ZOOM_DELAY_MS);
        }
      }
    }
    dragRef.current = null;
    releasePointer(event.currentTarget, event.pointerId);
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!zoomEnabled || !(event.ctrlKey || event.metaKey) || !onZoomChange) return;
    event.preventDefault();
    zoomAnchorRef.current = { clientX: event.clientX, clientY: event.clientY };
    onZoomChange(clampZoom(effectiveZoom + (event.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP)));
  };

  return (
    <div
      ref={containerRef}
      data-pdf-viewer
      data-zoom={effectiveZoom}
      data-render-zoom={renderZoom}
      data-search-location={searchTarget ? (searchTarget.outline ? "outline" : "text") : undefined}
      data-touch-input={touchInput}
      className={`relative w-full ${className}`}
    >
      <div
        ref={zoomContentRef}
        data-pdf-zoom-content
        className={`relative ${zoomEnabled ? "cursor-grab active:cursor-grabbing" : ""}`}
        style={{
          width: `${effectiveZoom * 100}%`,
          touchAction: zoomEnabled ? "none" : "pan-y",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onWheel={handleWheel}
        onDragStart={(event) => event.preventDefault()}
      >
        {pages.map((pageNumber) => {
        const failed = failedPages.has(pageNumber);
        const loaded = loadedPages.has(pageNumber);
        const aspectRatio = pageAspectRatios.get(pageNumber) ?? defaultPageAspectRatio;

        return (
          <section
            key={pageNumber}
            id={`page-${pageNumber}`}
            data-page={pageNumber}
            data-pdf-page
            data-page-state={failed ? "failed" : loaded ? "loaded" : "placeholder"}
            className={`relative ${PAGE_GAP_CLASS}`}
            style={{ aspectRatio: String(aspectRatio) }}
            aria-label={`第 ${pageNumber} 页`}
          >
            {failed ? (
              <div className="absolute inset-0 flex items-center justify-center border border-rule bg-paper">
                <div className="text-center">
                  <p className="text-lg text-ink mb-2">第 {pageNumber} 页加载失败</p>
                  <p className="text-sm text-muted mb-4">网络或渲染异常，可以单独重试本页</p>
                  <button className="btn btn-outline text-sm cursor-pointer" onClick={() => handleRetryPage(pageNumber)}>
                    重试本页
                  </button>
                </div>
              </div>
            ) : loaded ? (
              <PdfPage
                document={document}
                pageNumber={pageNumber}
                viewerWidth={viewerWidth > 0 ? viewerWidth : undefined}
                scale={scale}
                quality={quality}
                renderZoom={pageNumber === currentPageRef.current ? renderZoom : 1}
                layoutZoom={effectiveZoom}
                scrollContainerRef={scrollContainerRef}
                enableTextLayer={pageNumber === searchTarget?.page || pageNumber === highlightTarget?.page || (textLayerEnabled && (
                  !constrainedResidency || pageNumber === activeTextLayerPage
                ))}
                searchTarget={pageNumber === searchTarget?.page ? searchTarget : undefined}
                highlightTarget={pageNumber === highlightTarget?.page ? highlightTarget : undefined}
                onSearchResult={handleSearchResult}
                showLoading={!suppressPageLoading}
                onPageMetrics={handlePageMetrics}
                onPagePreview={constrainedResidency ? handlePagePreview : undefined}
                onRendered={onPageRendered}
                onError={handlePageError}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center border border-rule bg-paper overflow-hidden">
                {pagePreviews.get(pageNumber) ? (
                  <img
                    src={pagePreviews.get(pageNumber)}
                    alt=""
                    aria-hidden="true"
                    data-pdf-page-preview
                    className="absolute inset-0 h-full w-full object-contain pointer-events-none select-none"
                  />
                ) : (
                  <div className="text-center">
                    <p className="text-lg text-ink mb-2">第 {pageNumber} 页</p>
                    <p className="text-sm text-muted mb-4">滚动到此处时按需加载</p>
                    <button className="btn btn-outline text-sm cursor-pointer" onClick={() => addPage(pageNumber)}>
                      加载本页
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        );
        })}
      </div>
    </div>
  );
}
