import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { analytics } from "@jojo/analytics";
import { bookReaderThemeColor, setDocumentThemeColor } from "../../pwa/themeColor";
import { copyPlainText, createSelfSelection, prefetchZhWordDictionary, wordRangeAtPoint, type SelectionBand, type SelfSelectionController } from "../../rag/selfSelection";
import { isEditableElement } from "../selection/domFilter";
import { subscribeDesktopCopyRequested, writeDesktopClipboardText } from "../../hostBridge";
import { IoBookOutline, IoCopyOutline, IoCreateOutline, IoDownloadOutline, IoFlagOutline, IoListOutline, IoRadioButtonOnOutline, IoSearchOutline, IoSparklesOutline, IoTextOutline } from "react-icons/io5";
import { bookProgressPercent, estimatedReadingMinutes, formatReadingTime, type SpeechLocation } from "@jojo/content";
import { createSpeechReader, SPEECH_EXCLUDED_ELEMENTS } from "@jojo/content/speech-dom";
import { createUseCursorPages } from "@jojo/ui/cursor-pages";
import type { ReaderSelectionRect } from "@jojo/ui/reader-selection";
import { AnnotationDiscussionPanel } from "../../annotations/AnnotationDiscussionPanel";
import { AnnotationMarkPopover } from "../../annotations/AnnotationMarkPopover";
import {
  clearTextAnchorMarks,
  renderAnnotationMarks,
  textAnchorFromRange,
  textAnchorOverlapsText,
} from "../../annotations/domAnchors";
import type { AnnotationVisibility, TextAnchor } from "../../annotations/types";
import { useAnnotationThreads } from "../../annotations/useAnnotationThreads";
import { useAccountSessionStore } from "../../account/session";
import { useRecentReadingStore } from "../../library/recentReadingStore";
import { ReadingBookshelfContext } from "../../reading/ReadingBookshelfContext";
import type { RagAnswerMetadata, RagFocusContext, RagReference, RagSearchHit } from "../types";
import { BookAiPanel } from "./BookAiPanel";
import { BookSearchPanel } from "./BookSearchPanel";
import { BookNavigationSheet } from "./BookNavigationSheet";
import { ContinuousBookContent, type ContinuousBookContentHandle } from "./ContinuousBookContent";
import { ReaderSelectionPopover } from "../../reading/ReaderSelectionPopover";
import { FeedbackDialog, type FeedbackCorrection } from "../../feedback/FeedbackDialog";
import { BookThoughtComposer } from "./BookThoughtComposer";
import { useBookReadingTime } from "../../reading/readingStats";
import { loadMyBookAnnotations, loadPublicBookAnnotations } from "../../annotations/api";
import type { AnnotationThread } from "../../annotations/types";
import "./BookReader.css";
import {
  bookshelfContains,
  reusableExplanation,
  saveExplanation,
  setBookshelf,
} from "../readerData";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const useCursorPages = createUseCursorPages({ useCallback, useEffect, useRef, useState } as any);

export type BookReaderPaperColor = "ivory" | "white" | "dark";
export type BookReaderMode = "paged" | "scroll";
type ReaderToolPopover = "display" | "progress" | "notes";
type ReaderToolIconName = "toc" | "search" | "ai" | "progress" | "display";

function ReaderToolIcon({ name }: { name: ReaderToolIconName }) {
  const Icon = { toc: IoListOutline, search: IoSearchOutline, ai: IoSparklesOutline, progress: IoRadioButtonOnOutline, display: IoTextOutline }[name];
  return <Icon aria-hidden="true" />;
}

const RANGE_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];

function rangeFill(percent: number): CSSProperties {
  return { "--reader-range-fill": `${Math.max(0, Math.min(100, percent))}%` } as CSSProperties;
}

function selectionRectFromBand(band: SelectionBand): ReaderSelectionRect {
  return { left: band.left, top: band.top, right: band.left + band.width, bottom: band.top + band.height };
}

function selectionRectFromDom(rect: DOMRect): ReaderSelectionRect {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

function scopedAnchor(root: HTMLElement | null | undefined, id: string): HTMLElement | undefined {
  if (!root || !id) return;
  const candidate = document.getElementById(id);
  return candidate && root.contains(candidate) ? candidate : Array.from(root.querySelectorAll<HTMLElement>("[id]")).find((element) => element.id === id);
}

/**
 * Imported section anchors are empty spans placed before a heading. CSS columns
 * can push the heading to the next spread while the span stays behind, so use
 * the heading itself as the page target when they are split.
 */
function anchorRevealTarget(anchor: HTMLElement): HTMLElement {
  if (anchor.textContent?.trim()) return anchor;
  const next = anchor.nextElementSibling;
  return next && /^h[1-6]$/i.test(next.tagName) ? next as HTMLElement : anchor;
}

export interface BookReaderChapter {
  id: string;
  title: string;
  characterCount?: number;
}

export interface BookReaderTocItem extends BookReaderChapter {
  targetId?: string;
  anchorId?: string;
  depth: number;
}

export interface BookReaderProps {
  bookTitle: string;
  datasetId: string;
  itemId: string;
  itemKey: string;
  manifestObject: string;
  characterCount: number;
  logicalChapterCount?: number;
  chapters: BookReaderChapter[];
  toc: BookReaderTocItem[];
  activeChapterId: string;
  chapterKey: string;
  focusAnchorId?: string;
  focusText?: { text: string; token: number };
  /** Synced chapter position used when the URL does not request one. */
  resumePosition?: { chapterId: string; position: number };
  contentLoading?: boolean;
  error?: string;
  backHref: string;
  onChapterChange: (chapterId: string) => void;
  onLocate: (chapterId: string, text?: string) => void;
  onInternalLink?: (chapterId: string, anchorId?: string) => void;
  onSearch: (query: string) => Promise<RagSearchHit[]>;
  onDownload?: () => void;
  loadChapter?: (chapterId: string, signal: AbortSignal) => Promise<ReactNode>;
  onVisibleChapterChange?: (chapterId: string) => void;
  speechControl?: ReactNode;
  modeSwitcher?: ReactNode;
  embedded?: boolean;
  children: ReactNode;
}

interface ExpandedImage {
  src: string;
  alt: string;
}

interface ReaderTextSelection {
  chapterId?: string;
  text: string;
  anchor: TextAnchor;
  rect: ReaderSelectionRect;
}

interface PageMetrics {
  page: number;
  spreads: number;
  physicalPages: number;
  columnsPerSpread: number;
  step: number;
}

const DEFAULT_PAGE_METRICS: PageMetrics = {
  page: 0,
  spreads: 1,
  physicalPages: 1,
  columnsPerSpread: 2,
  step: 0,
};

function storedPaperColor(): BookReaderPaperColor {
  const value = window.localStorage.getItem("jojo-reader-paper-color");
  if (value === "ivory" || value === "white" || value === "dark") return value;
  const legacy = window.localStorage.getItem("jojo-reader-theme");
  return legacy === "dark" ? "dark" : legacy === "light" ? "white" : "ivory";
}

function storedPaperTexture(): boolean {
  const value = window.localStorage.getItem("jojo-reader-paper-texture");
  if (value === "true" || value === "false") return value === "true";
  return window.localStorage.getItem("jojo-reader-theme") !== "light";
}

function isTouchDevice(): boolean {
  return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches)
    || (typeof navigator !== "undefined" && /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function isTouchReaderViewport(): boolean {
  return window.innerWidth < 768 || isTouchDevice();
}

function columnsForViewport(touchReader: boolean): number {
  if (touchReader) {
    return window.innerWidth >= 900 && window.innerWidth > window.innerHeight ? 2 : 1;
  }
  return window.innerWidth >= 900 ? 2 : 1;
}

function readStoredMode(): BookReaderMode | undefined {
  try {
    const value = window.localStorage.getItem("jojo-reader-mode");
    return value === "paged" || value === "scroll" ? value : undefined;
  } catch {
    return undefined;
  }
}

function defaultModeForViewport(): BookReaderMode {
  return window.innerWidth >= 900 ? "paged" : "scroll";
}

function storedMode(): BookReaderMode {
  return readStoredMode() ?? defaultModeForViewport();
}

function storedFontSize(): number {
  const value = Number(window.localStorage.getItem("jojo-reader-font-size"));
  return value >= 14 && value <= 24 ? value : 17;
}

export function BookReader({
  bookTitle,
  datasetId,
  itemId,
  itemKey,
  manifestObject,
  characterCount,
  logicalChapterCount,
  chapters,
  toc,
  activeChapterId,
  chapterKey,
  focusAnchorId,
  focusText,
  resumePosition,
  contentLoading: chapterLoading = false,
  error,
  backHref,
  onChapterChange,
  onLocate,
  onInternalLink,
  onSearch,
  onDownload,
  loadChapter,
  onVisibleChapterChange,
  speechControl,
  modeSwitcher,
  embedded = false,
  children,
}: BookReaderProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const rememberRecentReading = useRecentReadingStore((state) => state.remember);
  const currentUserId = useAccountSessionStore((state) => state.userId);
  const agentAccess = Boolean(currentUserId);
  const activeChapterTitle = chapters.find((chapter) => chapter.id === activeChapterId)?.title;
  const [fontSize, setFontSize] = useState(storedFontSize);
  const [paperColor, setPaperColor] = useState<BookReaderPaperColor>(storedPaperColor);
  const [paperTexture, setPaperTexture] = useState(storedPaperTexture);
  const [mode, setMode] = useState<BookReaderMode>(storedMode);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const continuous = mode === "scroll" && Boolean(loadChapter);
  const [continuousReady, setContinuousReady] = useState(false);
  const contentLoading = continuous ? !continuousReady : chapterLoading;
  const [tocOpen, setTocOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [tocQuery, setTocQuery] = useState("");
  const [toolPopover, setToolPopover] = useState<ReaderToolPopover>();
  const [textSelection, setTextSelection] = useState<ReaderTextSelection>();
  const [correction, setCorrection] = useState<FeedbackCorrection>();
  const [thoughtSelection, setThoughtSelection] = useState<ReaderTextSelection>();
  const [thought, setThought] = useState("");
  const [thoughtError, setThoughtError] = useState("");
  const [thoughtVisibility, setThoughtVisibility] = useState<AnnotationVisibility>("public");
  const [aiQuestion, setAiQuestion] = useState<string>();
  const [aiInitialAnswer, setAiInitialAnswer] = useState<string>();
  const [aiInitialReferences, setAiInitialReferences] = useState<RagReference[]>();
  const [aiPreparing, setAiPreparing] = useState(false);
  const [aiExplanationQuote, setAiExplanationQuote] = useState<string>();
  const [aiFocus, setAiFocus] = useState<RagFocusContext>();
  const [activeAnnotationId, setActiveAnnotationId] = useState<string>();
  const [discussionChapterId, setDiscussionChapterId] = useState<string>();
  const [selectedMark, setSelectedMark] = useState<{ id: string; rect: ReaderSelectionRect }>();
  const [annotationSaving, setAnnotationSaving] = useState(false);
  const [onBookshelf, setOnBookshelf] = useState(false);
  const [bookshelfBusy, setBookshelfBusy] = useState(false);
  const [readerNotice, setReaderNotice] = useState("");
  const [expandedImage, setExpandedImage] = useState<ExpandedImage>();
  const [readingProgress, setReadingProgress] = useState(0);
  const [bookNotes, setBookNotes] = useState<AnnotationThread[]>([]);
  const [notesError, setNotesError] = useState("");
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesRevision, setNotesRevision] = useState(0);
  const [notesView, setNotesView] = useState<"mine" | "public">("mine");
  const [activeTocId, setActiveTocId] = useState<string>();
  const [positionRevision, setPositionRevision] = useState(0);
  const [touchReader, setTouchReader] = useState(isTouchReaderViewport);
  const [columnsPerSpread, setColumnsPerSpread] = useState(() => columnsForViewport(isTouchReaderViewport()));
  const [chromeHidden, setChromeHidden] = useState(false);
  const mobileChromeHidden = touchReader && chromeHidden;
  const chromeProps = { "data-reader-chrome": true, "aria-hidden": mobileChromeHidden || undefined, inert: mobileChromeHidden };
  const readerTapRef = useRef<{ x: number; y: number; started: number; cancelled: boolean; canHideChrome: boolean } | null>(null);
  const [speechLauncherTarget, setSpeechLauncherTarget] = useState<HTMLDivElement | null>(null);
  const [pageMetrics, setPageMetrics] = useState<PageMetrics>(DEFAULT_PAGE_METRICS);
  const [trailingBlankPage, setTrailingBlankPage] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const continuousRef = useRef<ContinuousBookContentHandle>(null);
  const visibleChapterRef = useRef(activeChapterId);
  const requestedScrollChapterRef = useRef<string | undefined>(undefined);
  const tocPanelRef = useRef<HTMLDivElement>(null);
  const currentPageRef = useRef(0);
  const pendingPageRef = useRef<"start" | "end" | null>("start");
  const swipeRef = useRef<{ x: number; y: number; time: number; dragging: boolean; start: number; distance: number; maxMove: number }>(undefined);
  const pageAnimationRef = useRef<number | undefined>(undefined);
  const articleRef = useRef<HTMLElement>(null);
  const swipeEndedAtRef = useRef(0);
  const suppressSwipeClickRef = useRef(false);
  const tapHandledRef = useRef(false);
  const resumePositionRef = useRef((() => {
    const query = new URLSearchParams(location.search);
    const requestedChapter = query.get("chapter");
    if (requestedChapter) {
      const position = Number(query.get("position"));
      return query.has("position") && Number.isFinite(position)
        ? { chapterId: requestedChapter, progress: Math.max(0, Math.min(1, position)) } : null;
    }
    return resumePosition
      ? { chapterId: resumePosition.chapterId, progress: Math.max(0, Math.min(1, resumePosition.position)) }
      : null;
  })());
  const jumpTimerRef = useRef<number | undefined>(undefined);
  const dismissedFocusRef = useRef<string | undefined>(undefined);
  const focusRequestKey = focusText ? JSON.stringify([datasetId, itemId, activeChapterId, focusText.token]) : undefined;
  const aiPreparationRef = useRef(0);

  const activeChapterIndex = Math.max(0, chapters.findIndex((chapter) => chapter.id === activeChapterId));
  const annotationChapterId = thoughtSelection?.chapterId || textSelection?.chapterId || ((activeAnnotationId || selectedMark) && discussionChapterId) || activeChapterId;
  const annotationSubject = useMemo(() => ({
    contentType: "book" as const,
    contentId: `${datasetId}:${itemId}`,
    sectionId: annotationChapterId,
    contentTitle: `${bookTitle} · ${chapters.find((chapter) => chapter.id === annotationChapterId)?.title || "正文"}`,
    contentUrl: `${window.location.pathname}?${new URLSearchParams({ chapter: annotationChapterId })}`,
  }), [annotationChapterId, bookTitle, chapters, datasetId, itemId]);

  const chapterRoot = useCallback((id = activeChapterId): HTMLElement | null => continuous
    ? continuousRef.current?.getChapterRoot(id)?.querySelector<HTMLElement>("[data-speech-content]") ?? null
    : mode === "paged" ? flowRef.current : scrollRef.current, [activeChapterId, continuous, mode]);

  const continuousPosition = useCallback((id: string, progress: number) => {
    requestedScrollChapterRef.current = undefined;
    setReadingProgress(progress);
    if (visibleChapterRef.current !== id) {
      visibleChapterRef.current = id;
      onVisibleChapterChange?.(id);
    }
  }, [onVisibleChapterChange]);

  const continuousContentReady = useCallback(() => {
    setContinuousReady(true);
    setPositionRevision((revision) => revision + 1);
  }, []);

  useEffect(() => {
    if (!continuous) { setContinuousReady(false); return; }
    if (activeChapterId === visibleChapterRef.current || requestedScrollChapterRef.current === activeChapterId) return;
    requestedScrollChapterRef.current = activeChapterId;
    continuousRef.current?.seek(activeChapterId, 0);
  }, [activeChapterId, continuous]);
  const annotationAccess = Boolean(currentUserId);
  const annotations = useAnnotationThreads(annotationSubject, annotationAccess, currentUserId);

  // --- self-drawn selection (Web / Android / iOS / HarmonyOS) -------------
  // Touch browsers draw their own copy/share menu over a native selection and
  // Chromium paints ::selection across block indents and trailing justified
  // spaces. selfSelection.ts owns long-press, drag, word picking and handles,
  // handing the finished Range to textSelection so toolbar & anchoring stay unified.
  const selfSelectionRef = useRef<SelfSelectionController | undefined>(undefined);
  const selfSelectionRangeRef = useRef<Range | undefined>(undefined);
  const selfSelectionFinishHandler = useRef<(range: Range, rect?: SelectionBand) => void>(() => {});
  // Set whenever the engine dismisses or finishes a selection: the synthetic
  // click right after mouseup/touchend must not turn the page, toggle chrome,
  // or immediately dismiss the newly created selection.
  const selfSelectionDismissedAtRef = useRef(0);
  const selfSelectionFinishedAtRef = useRef(0);
  const lastTouchToolbarActionAtRef = useRef(0);

  const hasLiveSelection = useCallback((): boolean => {
    if (selfSelectionRef.current?.isActive()) return true;
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed && selection.toString());
  }, []);

  useEffect(() => {
    const paged = mode === "paged";
    const content = paged ? flowRef.current : contentRef.current;
    const scroller = paged ? flowRef.current : scrollRef.current;
    const mouseSurface = paged ? articleRef.current : scrollRef.current;
    if (!content || !scroller || selfSelectionRef.current) return;
    let reposition: (() => void) | undefined;
    let unsubscribeDesktopCopy: (() => void) | undefined;
    try {
      const controller = createSelfSelection(content, scroller, {
        onClear: () => {
          selfSelectionRangeRef.current = undefined;
          selfSelectionDismissedAtRef.current = Date.now();
          setTextSelection(undefined);
        },
        onDrag: (range) => {
          selfSelectionRangeRef.current = range ?? undefined;
        },
        onFinish: (range, rect) => {
          selfSelectionRangeRef.current = range;
          selfSelectionFinishedAtRef.current = Date.now();
          selfSelectionFinishHandler.current(range, rect);
        },
      }, { axis: paged ? "horizontal" : "vertical", edgeScroll: !paged, mouseSurface });
      selfSelectionRef.current = controller;
      unsubscribeDesktopCopy = subscribeDesktopCopyRequested(() => {
        if (isEditableElement(document.activeElement)) return;
        const nativeSelection = window.getSelection();
        if (nativeSelection && !nativeSelection.isCollapsed && nativeSelection.toString().length > 0) return;
        if (!controller.hasSelection()) return;
        const text = controller.getText();
        if (text) void writeDesktopClipboardText(text);
      });
      // The popover is position: fixed, so follow the live selection on scroll/resize.
      reposition = () => {
        const range = selfSelectionRangeRef.current;
        if (!range || !selfSelectionRef.current?.hasSelection()) return;
        const rect = selfSelectionRef.current.getBoundingRect();
        const nextRect = rect ? selectionRectFromBand(rect) : selectionRectFromDom(range.getBoundingClientRect());
        setTextSelection((current) => current ? { ...current, rect: nextRect } : undefined);
      };
      document.addEventListener("scroll", reposition, true);
      window.addEventListener("resize", reposition);
      window.visualViewport?.addEventListener("resize", reposition);
      window.visualViewport?.addEventListener("scroll", reposition);
    } catch { /* jsdom/unsupported environment */ }
    return () => {
      unsubscribeDesktopCopy?.();
      if (reposition) {
        document.removeEventListener("scroll", reposition, true);
        window.removeEventListener("resize", reposition);
        window.visualViewport?.removeEventListener("resize", reposition);
        window.visualViewport?.removeEventListener("scroll", reposition);
      }
      selfSelectionRef.current?.destroy();
      selfSelectionRef.current = undefined;
      selfSelectionRangeRef.current = undefined;
    };
  }, [mode]);

  // Repaint highlights/handles and update popover rect when typography or theme changes.
  useEffect(() => {
    if (!selfSelectionRef.current?.isActive()) return;
    selfSelectionRef.current.redraw();
    const rect = selfSelectionRef.current.getBoundingRect();
    if (rect) {
      setTextSelection((current) => current ? { ...current, rect: selectionRectFromBand(rect) } : undefined);
    }
  }, [fontSize, paperColor, paperTexture, columnsPerSpread]);

  selfSelectionFinishHandler.current = (range, measuredRect) => {
    const ancestor = range.commonAncestorContainer;
    const selectionElement = ancestor instanceof Element ? ancestor : ancestor.parentElement;
    const selectedChapter = selectionElement?.closest<HTMLElement>("[data-book-chapter-id]");
    const root = selectedChapter?.querySelector<HTMLElement>("[data-speech-content]") ?? chapterRoot();
    const anchor = root && textAnchorFromRange(root, range, 1_200);
    if (!anchor) { setTextSelection(undefined); return; }
    const rect = measuredRect ? selectionRectFromBand(measuredRect) : selectionRectFromDom(range.getBoundingClientRect());
    setTextSelection({
      chapterId: selectedChapter?.dataset.bookChapterId ?? activeChapterId,
      text: anchor.quote,
      anchor,
      rect,
    });
  };
  const readingMouseSurface = useCallback(
    () => (mode === "paged" ? (articleRef.current ?? flowRef.current) : (scrollRef.current ?? contentRef.current)),
    [mode],
  );

  // Mouse-first dismiss fallback: some engines do not collapse a selection on
  // a click inside it, which leaves the highlight and the toolbar stuck until
  // a second click. While a selection is shown, any mouse press outside the
  // toolbar clears it (and collapses any native range) immediately.
  const selectionClearRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!textSelection) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.pointerType !== "mouse") return;
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest(".book-selection-tools")) return;
      // The engine clears its own selection on mousedown inside its surface
      // (and needs that press to reach a handle); presses outside the reading
      // surface (outer margins, header) must dismiss immediately.
      const surface = readingMouseSurface();
      if (selfSelectionRef.current?.isActive() && target && surface?.contains(target)) return;
      selectionClearRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [textSelection, readingMouseSurface]);

  // The jieba dictionary serves every mode and device; desktop double-click
  // upgrades its native word pick with it. Prefetch once, shortly after mount.
  useEffect(() => {
    const warmup = window.setTimeout(() => { void prefetchZhWordDictionary(); }, 1_500);
    return () => window.clearTimeout(warmup);
  }, []);

  useEffect(() => {
    const onMouseDown = (event: MouseEvent): void => {
      // Mouse users: replace the browser's double-click word pick (Chromium's
      // CJK dictionary is per-character, e.g. 真 inside 认真) with the jieba
      // boundaries. preventDefault on the second mousedown suppresses the
      // native word selection, which would otherwise race our range and win.
      // Gate on the pointer type, not the viewport width: a mouse user in a
      // narrow window must keep the jieba word too.
      if (event.button !== 0 || event.detail < 2) return;
      // The self-drawn engine owns double-click word selection now; running
      // both paths would race a native range against the trimmed bands.
      if (selfSelectionRef.current) return;
      const content = mode === "paged" ? flowRef.current : contentRef.current;
      if (!content) return;
      if (!(event.target instanceof Node) || !content.contains(event.target)) return;
      const range = wordRangeAtPoint(content, event.clientX, event.clientY);
      if (!range) return;
      event.preventDefault();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      // captureTextSelection follows on selectionchange and opens the toolbar.
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [mode]);

  const loadPublicPage = useCallback(async (cursor: string | null, signal: AbortSignal) => {
    const page = await loadPublicBookAnnotations(datasetId + ":" + itemId, currentUserId ?? null, { afterId: cursor, signal });
    return { items: page.notes, nextCursor: page.nextCursor };
  }, [datasetId, itemId, currentUserId]);
  const publicNotes = useCursorPages({
    key: JSON.stringify([currentUserId, datasetId, itemId]),
    enabled: annotationAccess && toolPopover === "notes" && notesView === "public",
    loadPage: loadPublicPage,
  });
  const activeAnnotation = annotations.threads.find((thread) => thread.id === activeAnnotationId);
  const ownMark = annotations.threads.find((thread) => thread.id === selectedMark?.id && thread.underlinedByMe);
  const readerOverlayOpen = aiOpen || tocOpen || searchOpen || Boolean(toolPopover || thoughtSelection || activeAnnotation || ownMark || expandedImage);
  const previousChapter = chapters[activeChapterIndex - 1];
  const nextChapter = chapters[activeChapterIndex + 1];
  const exactBookProgress = bookProgressPercent(chapters, activeChapterId, readingProgress);
  const bookProgress = Math.round(exactBookProgress * 10) / 10;
  const readingSeconds = useBookReadingTime(`${currentUserId || "guest"}:${datasetId}:${itemId}`, !contentLoading && !error && !readerOverlayOpen);
  const remainingMinutes = estimatedReadingMinutes(characterCount, exactBookProgress);

  useEffect(() => { setBookNotes([]); setNotesError(""); }, [currentUserId, datasetId, itemId]);

  useEffect(() => {
    if ((toolPopover !== "notes" || notesView !== "mine") && toolPopover !== "progress") { setNotesLoading(false); return; }
    if (!annotationAccess) { setBookNotes([]); setNotesLoading(false); return; }
    let active = true;
    const controller = new AbortController();
    setNotesLoading(true); setNotesError("");
    void loadMyBookAnnotations(`${datasetId}:${itemId}`, currentUserId ?? null, {
      signal: controller.signal,
      onProgress: ({ notes }) => { if (active) setBookNotes(notes); },
    }).then((notes) => { if (active) setBookNotes(notes); })
      .catch(() => { if (active) setNotesError("笔记暂时无法读取，请重试。"); })
      .finally(() => { if (active) setNotesLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [annotationAccess, currentUserId, datasetId, itemId, toolPopover, annotations.threads, notesRevision, notesView]);

  useEffect(() => {
    setSelectedMark(undefined);
    setActiveAnnotationId(undefined);
  }, [chapterKey, currentUserId, mode]);

  useEffect(() => {
    if (embedded || contentLoading || !activeChapterId || resumePositionRef.current?.chapterId === activeChapterId) return;
    const query = new URLSearchParams({ chapter: activeChapterId });
    query.set("position", String(readingProgress / 100));
    const returnTo = new URLSearchParams(window.location.search).get("returnTo");
    if (returnTo) query.set("returnTo", returnTo);
    rememberRecentReading({
      id: `book:${datasetId}:${itemKey}`,
      kind: "book",
      datasetId,
      itemKey,
      title: bookTitle,
      subtitle: activeChapterTitle || "正文",
      href: `/book/${encodeURIComponent(datasetId)}/${encodeURIComponent(itemKey)}?${query}`,
      progress: bookProgress,
      chapterProgress: readingProgress / 100,
    });
  }, [activeChapterId, activeChapterTitle, bookProgress, bookTitle, contentLoading, datasetId, embedded, itemKey, readingProgress, rememberRecentReading]);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("discussion");
    if (requested && annotations.threads.some((thread) => thread.id === requested)) setActiveAnnotationId(requested);
  }, [annotations.threads]);
  const filteredToc = useMemo(() => {
    const query = tocQuery.normalize("NFKC").trim().toLocaleLowerCase();
    if (!query) return toc;
    return toc.filter((item) => item.title.normalize("NFKC").toLocaleLowerCase().includes(query));
  }, [toc, tocQuery]);

  const measurePages = useCallback(() => {
    const flow = flowRef.current;
    if (!flow || mode !== "paged" || swipeRef.current?.dragging) return;
    // The self-drawn selection mutates flow DOM on every paint (highlight
    // bands, handles) and drives scrollLeft itself while edge-following; a
    // re-measure here would snap the flow back to the current page mid-gesture.
    if (selfSelectionRef.current?.isActive()) return;
    const gap = Number.parseFloat(window.getComputedStyle(flow).columnGap) || 64;
    const columnStep = (flow.clientWidth + gap) / columnsPerSpread;
    const measuredPages = Math.max(1, Math.ceil((flow.scrollWidth + gap - 1) / columnStep));
    const physicalPages = Math.max(1, measuredPages - (trailingBlankPage ? 1 : 0));
    const needsTrailingBlankPage = columnsPerSpread === 2 && physicalPages % 2 === 1;
    if (needsTrailingBlankPage !== trailingBlankPage) setTrailingBlankPage(needsTrailingBlankPage);
    const spreads = Math.max(1, Math.ceil(physicalPages / columnsPerSpread));
    const step = flow.clientWidth + gap;
    const resume = resumePositionRef.current?.chapterId === activeChapterId ? resumePositionRef.current : null;
    const requestedPage = resume ? Math.round(resume.progress * (spreads - 1))
      : pendingPageRef.current === "end"
      ? spreads - 1
      : pendingPageRef.current === "start"
        ? 0
        : Math.min(currentPageRef.current, spreads - 1);
    pendingPageRef.current = null;
    if (resume) resumePositionRef.current = null;
    currentPageRef.current = requestedPage;
    if (Math.abs(flow.scrollLeft - requestedPage * step) >= 2) {
      flow.scrollLeft = requestedPage * step;
    }
    setPageMetrics({ page: requestedPage, spreads, physicalPages, columnsPerSpread, step });
    setReadingProgress(spreads <= 1 ? 100 : Math.round((requestedPage / (spreads - 1)) * 100));
  }, [activeChapterId, columnsPerSpread, mode, trailingBlankPage]);

  useEffect(() => {
    window.localStorage.setItem("jojo-reader-font-size", String(fontSize));
  }, [fontSize]);

  useEffect(() => { window.localStorage.setItem("jojo-reader-paper-color", paperColor); }, [paperColor]);

  useEffect(() => { window.localStorage.setItem("jojo-reader-paper-texture", String(paperTexture)); }, [paperTexture]);

  useEffect(() => () => {
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current);
    if (pageAnimationRef.current !== undefined) window.cancelAnimationFrame(pageAnimationRef.current);
  }, []);

  useEffect(() => {
    const element = articleRef.current;
    if (!element || mode !== "paged") return;
    // A page drag must not leave a synthesized click behind. Browsers may
    // deliver it after the finger has already tapped the new page, which
    // toggles the toolbar twice and makes the first tap look ignored.
    const suppressSyntheticClick = (event: TouchEvent): void => {
      if (!swipeRef.current?.dragging && !suppressSwipeClickRef.current) return;
      event.preventDefault();
      suppressSwipeClickRef.current = false;
      swipeEndedAtRef.current = 0;
    };
    element.addEventListener("touchend", suppressSyntheticClick, { passive: false });
    return () => element.removeEventListener("touchend", suppressSyntheticClick);
  }, [mode]);

  useEffect(() => {
    if (!tocOpen || tocQuery) return;
    const frame = window.requestAnimationFrame(() => {
      const panel = tocPanelRef.current;
      const active = panel?.querySelector<HTMLElement>("[data-toc-active='true']");
      if (!panel || !active) return;
      active.scrollIntoView({ block: "center" });
      let ancestor = panel.parentElement;
      while (ancestor && !ancestor.classList.contains("book-navigation-viewport")) {
        if (ancestor.scrollTop !== 0) ancestor.scrollTop = 0;
        ancestor = ancestor.parentElement;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [tocOpen, tocQuery, activeTocId]);

  useEffect(() => {
    const closePanels = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setTocOpen(false);
      setSearchOpen(false);
      setAiOpen(false);
      setToolPopover(undefined);
      selectionClearRef.current();
      setExpandedImage(undefined);
      setChromeHidden(false);
    };
    window.addEventListener("keydown", closePanels);
    return () => window.removeEventListener("keydown", closePanels);
  }, []);

  const switchMode = useCallback((value: BookReaderMode, persist: boolean): void => {
    if (persist) {
      // Persist in the click itself so leaving the reader immediately after
      // choosing a mode cannot race the post-render effect.
      try { window.localStorage.setItem("jojo-reader-mode", value); } catch { /* Storage can be unavailable in private contexts. */ }
    }
    if (value === modeRef.current) return;
    if (pageAnimationRef.current !== undefined) {
      window.cancelAnimationFrame(pageAnimationRef.current);
      pageAnimationRef.current = undefined;
    }
    pendingPageRef.current = "start";
    currentPageRef.current = 0;
    setReadingProgress(0);
    setPageMetrics((current) => ({ ...current, page: 0 }));
    modeRef.current = value;
    setMode(value);
  }, []);

  useEffect(() => {
    const pointerQuery = window.matchMedia?.("(pointer: coarse)");
    const updateViewport = (): void => {
      const touch = isTouchReaderViewport();
      setTouchReader(touch);
      setColumnsPerSpread(columnsForViewport(touch));
      if (!touch) setChromeHidden(false);
      if (!readStoredMode()) switchMode(defaultModeForViewport(), false);
    };
    updateViewport();
    window.addEventListener("resize", updateViewport);
    pointerQuery?.addEventListener?.("change", updateViewport);
    return () => {
      window.removeEventListener("resize", updateViewport);
      pointerQuery?.removeEventListener?.("change", updateViewport);
    };
  }, [switchMode]);

  useLayoutEffect(() => {
    if (continuous) return;
    scrollRef.current?.scrollTo({ top: 0 });
    flowRef.current?.scrollTo({ left: 0 });
    currentPageRef.current = 0;
    if (pendingPageRef.current === null) pendingPageRef.current = "start";
    setReadingProgress(0);
    setPageMetrics((current) => ({ ...current, page: 0 }));
    setExpandedImage(undefined);
    selectionClearRef.current();
  }, [chapterKey, continuous]);

  useLayoutEffect(() => {
    if (mode !== "scroll" || continuous || contentLoading) return;
    const reader = scrollRef.current;
    if (!reader) return;
    if (pendingPageRef.current) {
      const progress = pendingPageRef.current === "end" ? 100 : 0;
      reader.scrollTop = Math.max(0, reader.scrollHeight - reader.clientHeight) * progress / 100;
      setReadingProgress(progress);
      pendingPageRef.current = null;
    }
  }, [activeChapterId, contentLoading, continuous, mode]);

  useEffect(() => {
    if (contentLoading) return;
    const surface = mode === "paged" ? flowRef.current : scrollRef.current;
    if (!surface) return;
    const bounds = surface.getBoundingClientRect();
    const candidates = toc.filter((item) => item.targetId === activeChapterId);
    let current = candidates[0];
    for (const item of candidates) {
      if (!item.anchorId) continue;
      const element = scopedAnchor(chapterRoot(), item.anchorId);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (mode === "scroll" ? rect.top <= bounds.top + 60 : rect.left < bounds.right && rect.top <= bounds.bottom) current = item;
    }
    setActiveTocId(current?.id);
  }, [activeChapterId, contentLoading, mode, positionRevision, readingProgress, toc, chapterRoot]);

  useEffect(() => {
    const flow = flowRef.current;
    if (!flow || mode !== "paged") return;
    let timer: number | undefined;
    const settled = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setPositionRevision((value) => value + 1), 100);
    };
    flow.addEventListener("scroll", settled);
    return () => { flow.removeEventListener("scroll", settled); window.clearTimeout(timer); };
  }, [mode, chapterKey]);

  useEffect(() => {
    setOnBookshelf(false);
    if (!currentUserId) {
      return;
    }
    let cancelled = false;
    bookshelfContains(datasetId, itemId)
      .then((value) => { if (!cancelled) setOnBookshelf(value); })
      .catch(() => { if (!cancelled) setOnBookshelf(false); });
    return () => { cancelled = true; };
  }, [currentUserId, datasetId, itemId]);

  useEffect(() => {
    const root = chapterRoot(annotationChapterId);
    if (!root || contentLoading) return;
    renderAnnotationMarks(root, annotations.threads.filter((thread) => thread.sectionId === annotationChapterId), (id, rect) => {
      if (hasLiveSelection()) return;
      setDiscussionChapterId(annotationChapterId);
      selectionClearRef.current();
      if (annotations.threads.find((thread) => thread.id === id)?.underlinedByMe) {
        setActiveAnnotationId(undefined);
        setSelectedMark({ id, rect });
      } else {
        setSelectedMark(undefined);
        setActiveAnnotationId(id);
      }
    });
  }, [annotations.threads, annotationChapterId, contentLoading, chapterRoot, pageMetrics.step, positionRevision]);

  useLayoutEffect(() => {
    if (mode !== "paged" || contentLoading) return;
    const frame = window.requestAnimationFrame(measurePages);
    const timer = window.setTimeout(measurePages, 120);
    const flow = flowRef.current;
    const observer = flow ? new ResizeObserver(measurePages) : undefined;
    if (flow && observer) observer.observe(flow);
    const mutationObserver = flow ? new MutationObserver((records) => {
      const affectsContent = records.some((record) => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        return !target?.closest("[data-self-selection-layer]");
      });
      if (affectsContent) measurePages();
    }) : undefined;
    if (flow && mutationObserver) mutationObserver.observe(flow, { childList: true, subtree: true, attributes: true });
    flow?.querySelectorAll("img").forEach((image) => image.addEventListener("load", measurePages));
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      observer?.disconnect();
      mutationObserver?.disconnect();
      flow?.querySelectorAll("img").forEach((image) => image.removeEventListener("load", measurePages));
    };
  }, [children, contentLoading, fontSize, measurePages, paperColor, paperTexture]);

  useEffect(() => {
    if (mode !== "scroll" || contentLoading || resumePositionRef.current?.chapterId !== activeChapterId) return;
    if (continuous && !continuousReady) return;
    const frame = window.requestAnimationFrame(() => {
      const resume = resumePositionRef.current;
      const reader = scrollRef.current;
      if (!resume || !reader) return;
      if (continuous) continuousRef.current?.seek(activeChapterId, resume.progress * 100);
      else reader.scrollTo({ top: Math.max(0, reader.scrollHeight - reader.clientHeight) * resume.progress });
      setReadingProgress(resume.progress * 100);
      resumePositionRef.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeChapterId, contentLoading, continuous, continuousReady, mode]);

  const goToPage = useCallback((page: number, behavior: ScrollBehavior = "smooth") => {
    const bounded = Math.max(0, Math.min(page, pageMetrics.spreads - 1));
    if (pageAnimationRef.current !== undefined) {
      window.cancelAnimationFrame(pageAnimationRef.current);
      pageAnimationRef.current = undefined;
    }
    const flow = flowRef.current;
    const left = bounded * pageMetrics.step;
    if (flow) {
      if (behavior === "auto" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        flow.scrollLeft = left;
      } else {
        // Chrome's smooth scroll over a full column takes several hundred
        // milliseconds, which reads as lag after the finger lifts. Finish the
        // turn in a short, fixed duration instead.
        const from = flow.scrollLeft;
        const distance = left - from;
        if (Math.abs(distance) < 1) {
          flow.scrollLeft = left;
        } else {
          const started = performance.now();
          const tick = (now: number) => {
            const progress = Math.min(1, (now - started) / 150);
            flow.scrollLeft = from + distance * (1 - Math.pow(1 - progress, 3));
            pageAnimationRef.current = progress < 1 ? window.requestAnimationFrame(tick) : undefined;
          };
          pageAnimationRef.current = window.requestAnimationFrame(tick);
        }
      }
    }
    currentPageRef.current = bounded;
    setPageMetrics((current) => ({ ...current, page: bounded }));
    setReadingProgress(pageMetrics.spreads <= 1 ? 100 : Math.round((bounded / (pageMetrics.spreads - 1)) * 100));
    selectionClearRef.current();
  }, [pageMetrics.spreads, pageMetrics.step]);

  const chooseChapter = useCallback((chapterId: string | undefined, destination: "start" | "end" = "start"): void => {
    if (!chapterId) return;
    setTocOpen(false);
    selectionClearRef.current();
    if (continuous) {
      requestedScrollChapterRef.current = chapterId;
      continuousRef.current?.seek(chapterId, destination === "end" ? 100 : 0);
      if (chapterId !== activeChapterId) onChapterChange(chapterId);
      return;
    }
    if (chapterId === activeChapterId) return;
    pendingPageRef.current = destination;
    onChapterChange(chapterId);
  }, [activeChapterId, continuous, onChapterChange]);

  const speechReaderRef = useRef<ReturnType<typeof createSpeechReader> | null>(null);
  const [speechLocation, setSpeechLocation] = useState<SpeechLocation | null>(null);
  const revealSpeechRef = useRef(false);
  const getSpeechPosition = useCallback(() => speechReaderRef.current?.read() ?? null, []);
  const showSpeechLocation = useCallback((value: SpeechLocation | null, reveal = false) => {
    if (reveal || !value) revealSpeechRef.current = reveal;
    setSpeechLocation(value);
    if (value && reveal) chooseChapter(value.chapterId);
  }, [chooseChapter]);
  useEffect(() => {
    const surface = mode === "paged" ? flowRef.current : scrollRef.current;
    const root = continuous ? chapterRoot() : surface?.querySelector<HTMLElement>("[data-speech-content]");
    if (!surface || !root || contentLoading) return;
    const reader = createSpeechReader(root, () => surface.getBoundingClientRect(), SPEECH_EXCLUDED_ELEMENTS);
    speechReaderRef.current = reader;
    return () => { speechReaderRef.current = null; };
  }, [mode, contentLoading, chapterKey, chapterRoot, continuous, positionRevision]);
  useEffect(() => {
    const reader = speechReaderRef.current;
    if (!reader) return;
    if (!speechLocation || speechLocation.chapterId !== activeChapterId) return;
    const reveal = revealSpeechRef.current;
    reader.show(speechLocation.segments, speechLocation.index, reveal ? (range) => {
      const rect = range.getClientRects()[0];
      if (!rect) return;
      if (mode === "paged" && flowRef.current && pageMetrics.step > 0) {
        const flow = flowRef.current;
        goToPage(Math.floor((rect.left - flow.getBoundingClientRect().left + flow.scrollLeft + 1) / pageMetrics.step), "auto");
      } else if (scrollRef.current) {
        const scroll = scrollRef.current;
        const bounds = scroll.getBoundingClientRect();
        if (rect.top < bounds.top + 24 || rect.bottom > bounds.bottom - 80) {
          scroll.scrollTo({ top: scroll.scrollTop + rect.top - bounds.top - 24, behavior: "auto" });
        }
      }
      revealSpeechRef.current = false;
    } : undefined);
  }, [speechLocation, activeChapterId, chapterKey, mode, contentLoading, goToPage, pageMetrics.step, fontSize]);

  function changeMode(value: BookReaderMode): void {
    switchMode(value, true);
  }

  const previousPage = useCallback(() => {
    if (contentLoading) return;
    if (focusRequestKey) dismissedFocusRef.current = focusRequestKey;
    if (pageMetrics.page > 0) goToPage(pageMetrics.page - 1, "auto");
    else if (previousChapter) chooseChapter(previousChapter.id, "end");
  }, [contentLoading, chooseChapter, focusRequestKey, goToPage, pageMetrics.page, previousChapter]);

  const nextPage = useCallback(() => {
    if (contentLoading) return;
    if (focusRequestKey) dismissedFocusRef.current = focusRequestKey;
    if (pageMetrics.page < pageMetrics.spreads - 1) goToPage(pageMetrics.page + 1, "auto");
    else if (nextChapter) chooseChapter(nextChapter.id);
  }, [contentLoading, chooseChapter, focusRequestKey, goToPage, nextChapter, pageMetrics.page, pageMetrics.spreads]);

  useEffect(() => {
    if (mode !== "paged" || readerOverlayOpen) return;
    const turnWithKeyboard = (event: KeyboardEvent): void => {
      const target = event.target;
      if (target instanceof HTMLElement && target.matches("input, textarea, select, button")) return;
      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        previousPage();
      }
      if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") {
        event.preventDefault();
        nextPage();
      }
    };
    window.addEventListener("keydown", turnWithKeyboard);
    return () => window.removeEventListener("keydown", turnWithKeyboard);
  }, [mode, nextPage, previousPage, readerOverlayOpen]);

  const highlightJumpTarget = useCallback((target: HTMLElement): void => {
    document.querySelectorAll("[data-book-jump-target]").forEach((element) => {
      element.removeAttribute("data-book-jump-target");
    });
    target.setAttribute("data-book-jump-target", "true");
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (jumpTimerRef.current) window.clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = window.setTimeout(() => target.removeAttribute("data-book-jump-target"), 2200);
  }, []);

  const revealElement = useCallback((target: HTMLElement) => {
    if (mode === "scroll") {
      target.scrollIntoView({ behavior: "auto", block: "center" });
      highlightJumpTarget(target);
      return;
    }
    const flow = flowRef.current;
    if (!flow || !pageMetrics.step) return;
    const targetRect = target.getClientRects()[0] ?? target.getBoundingClientRect();
    const targetLeft = Math.max(0, targetRect.left - flow.getBoundingClientRect().left + flow.scrollLeft);
    const page = Math.floor((targetLeft + 1) / pageMetrics.step);
    goToPage(page, "auto");
    highlightJumpTarget(target);
    // Platform fonts change where columns break. If the target ended up outside
    // the visible spread, nudge one page in the matching direction.
    const settle = (current: number, attempt: number): void => {
      const surface = flowRef.current;
      if (!surface) return;
      const bounds = surface.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const visible = rect.bottom > bounds.top && rect.top < bounds.bottom
        && rect.right > bounds.left && rect.left < bounds.right;
      if (visible || attempt >= 2) return;
      const direction = rect.left >= bounds.right || rect.top >= bounds.bottom ? 1
        : rect.right <= bounds.left || rect.bottom <= bounds.top ? -1 : 0;
      if (!direction) return;
      const next = Math.max(0, Math.min(current + direction, pageMetrics.spreads - 1));
      if (next === current) return;
      goToPage(next, "auto");
      window.setTimeout(() => settle(next, attempt + 1), 60);
    };
    window.requestAnimationFrame(() => settle(page, 0));
  }, [goToPage, highlightJumpTarget, mode, pageMetrics.step, pageMetrics.spreads]);

  const revealAnchor = useCallback((anchorId: string): boolean => {
    const target = scopedAnchor(chapterRoot(), anchorId);
    if (!target) return false;
    revealElement(anchorRevealTarget(target));
    return true;
  }, [revealElement, chapterRoot]);

  // Chapter bodies load asynchronously, so the anchor may not be mounted yet
  // when the reader navigation closes. Retry briefly instead of dropping the jump.
  const anchorRetryRef = useRef<{ token: number; timer?: number }>({ token: 0 });
  const latestRevealAnchorRef = useRef(revealAnchor);
  useEffect(() => { latestRevealAnchorRef.current = revealAnchor; }, [revealAnchor]);
  useEffect(() => () => {
    if (anchorRetryRef.current.timer !== undefined) window.clearTimeout(anchorRetryRef.current.timer);
  }, []);
  const revealAnchorWhenReady = useCallback((anchorId: string) => {
    const token = anchorRetryRef.current.token + 1;
    anchorRetryRef.current.token = token;
    if (anchorRetryRef.current.timer !== undefined) window.clearTimeout(anchorRetryRef.current.timer);
    let attempt = 0;
    const tryReveal = () => {
      if (anchorRetryRef.current.token !== token) return;
      if (latestRevealAnchorRef.current(anchorId)) return;
      attempt += 1;
      if (attempt > 30) return;
      anchorRetryRef.current.timer = window.setTimeout(tryReveal, 100);
    };
    tryReveal();
  }, []);

  const handledAnchorRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!focusAnchorId || contentLoading) return;
    const anchorKey = `${chapterKey}:${focusAnchorId}`;
    if (handledAnchorRef.current === anchorKey) return;
    let attempt = 0;
    let timer: number | undefined;
    const tryReveal = () => {
      if (revealAnchor(focusAnchorId)) {
        handledAnchorRef.current = anchorKey;
        return;
      }
      attempt += 1;
      if (attempt <= 20) timer = window.setTimeout(tryReveal, 80);
    };
    timer = window.setTimeout(tryReveal, 80);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [contentLoading, focusAnchorId, chapterKey, pageMetrics.step, revealAnchor, positionRevision]);

  useEffect(() => {
    if (!focusText?.text || contentLoading) return;
    const timer = window.setTimeout(() => {
      if (dismissedFocusRef.current === focusRequestKey) return;
      const root = chapterRoot();
      if (!root) return;
      // A delayed layout/focus pass must not replace DOM nodes under an active selection.
      if (selfSelectionRef.current?.isActive()) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount && root.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
      root.querySelectorAll("mark[data-book-search-target]").forEach((mark) => mark.replaceWith(...mark.childNodes));
      root.normalize();
      const query = focusText.text.replace(/\s+/g, " ").trim();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const value = node.textContent || "";
        const index = value.indexOf(query);
        if (index >= 0) {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + query.length);
          const marker = document.createElement("mark");
          marker.setAttribute("data-book-search-target", "true");
          range.surroundContents(marker);
          revealElement(marker);
          dismissedFocusRef.current = focusRequestKey;
          return;
        }
        node = walker.nextNode();
      }
      const anchorTarget = focusAnchorId ? scopedAnchor(root, focusAnchorId) : null;
      if (anchorTarget) return;
      const title = root.querySelector<HTMLElement>("h1,h2,h3");
      if (title) {
        revealElement(title);
        dismissedFocusRef.current = focusRequestKey;
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [contentLoading, focusAnchorId, focusText, focusRequestKey, mode, pageMetrics.step, revealElement, chapterRoot, positionRevision]);

  function startReaderTap(event: ReactPointerEvent<HTMLElement>): void {
    suppressSwipeClickRef.current = false;
    tapHandledRef.current = false;
    if (mode === "paged" && pageAnimationRef.current !== undefined) {
      window.cancelAnimationFrame(pageAnimationRef.current);
      pageAnimationRef.current = undefined;
      if (flowRef.current) flowRef.current.scrollLeft = currentPageRef.current * pageMetrics.step;
    }
    if (mode === "paged" && !contentLoading && !readerOverlayOpen && event.pointerType !== "mouse" && event.isPrimary !== false
      && !(event.target as Element).closest("a,button,input,textarea,[role='button']") && !hasLiveSelection()) {
      swipeRef.current = { x: event.clientX, y: event.clientY, time: Date.now(), dragging: false, start: currentPageRef.current * pageMetrics.step, distance: 0, maxMove: 0 };
    }
    if (!touchReader) return;
    if (event.isPrimary === false) {
      cancelReaderTap();
      if (readerTapRef.current) readerTapRef.current.canHideChrome = false;
      return;
    }
    const selecting = hasLiveSelection();
    readerTapRef.current = {
      x: event.clientX, y: event.clientY, started: Date.now(),
      cancelled: selecting,
      canHideChrome: mode === "scroll" && event.pointerType !== "mouse" && !readerOverlayOpen && !textSelection
        && !selecting && !(event.target as Element).closest("button,input,textarea,select,label,[role='button'],[contenteditable='true']"),
    };
  }

  function trackReaderMovement(x: number, y: number): void {
    const tap = readerTapRef.current;
    if (!tap) return;
    const dx = Math.abs(x - tap.x);
    const dy = Math.abs(y - tap.y);
    if (Math.hypot(dx, dy) > 10) tap.cancelled = true;
    if (touchReader && mode === "scroll" && tap.canHideChrome && dy > 10 && dy > dx && !readerOverlayOpen && !textSelection && !hasLiveSelection()) {
      selfSelectionRef.current?.cancelPending();
      setChromeHidden(true);
    }
  }

  function moveReaderTap(event: ReactPointerEvent<HTMLElement>): void {
    trackReaderMovement(event.clientX, event.clientY);
    const swipe = swipeRef.current;
    if (!swipe || !flowRef.current) return;
    if (hasLiveSelection()) { swipeRef.current = undefined; return; }
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.dragging) {
      if (Math.abs(dy) > Math.abs(dx) + 8) { swipeRef.current = undefined; return; }
      const previousMaxMove = swipe.maxMove;
      swipe.maxMove = Math.max(previousMaxMove, Math.abs(dx), Math.abs(dy));
      // A still finger for 450ms is a long press for text selection; a finger
      // that was already moving keeps its drag even if the swipe is slow.
      if (Date.now() - swipe.time > 450 && previousMaxMove < 10) { swipeRef.current = undefined; return; }
      if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy) * 1.15) return;
      swipe.dragging = true;
      selfSelectionRef.current?.cancelPending();
      // A horizontal drag is never a text selection. Leaving a range behind
      // makes the next tap look like "dismiss the selection" and get ignored.
      window.getSelection()?.removeAllRanges();
      // Hide the mobile chrome as soon as the page follows the finger, the way
      // WeChat Reading does, so the listen button and tool tabs never sit on
      // top of the text being swiped.
      if (touchReader) setChromeHidden(true);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    swipe.distance = dx;
    const target = swipe.start - dx;
    const maximum = (pageMetrics.spreads - 1) * pageMetrics.step;
    flowRef.current.scrollLeft = Math.max(0, Math.min(maximum, target));
    const overshoot = target < 0 ? -target : target > maximum ? maximum - target : 0;
    flowRef.current.style.transform = overshoot ? `translateX(${overshoot * .3}px)` : "";
  }

  function finishReaderPointer(event: ReactPointerEvent<HTMLElement>): void {
    const swipe = swipeRef.current;
    swipeRef.current = undefined;
    if (!swipe?.dragging) {
      // With the chrome hidden after a swipe, show it on the first touch-up in
      // the middle of the page. Some mobile browsers drop the click for that
      // first tap, which used to require a second tap.
      if (mode === "paged" && touchReader && chromeHidden && event.pointerType !== "mouse"
        && readerTapRef.current && !readerTapRef.current.cancelled
        && !readerOverlayOpen && !textSelection && !hasLiveSelection()
        && Date.now() - selfSelectionDismissedAtRef.current >= 350
        && !(event.target as Element).closest("a,button,input,textarea,select,label,[role='button'],[contenteditable='true'],img,mark[data-annotation-id]")) {
        const bounds = event.currentTarget.getBoundingClientRect();
        const position = (event.clientX - bounds.left) / (bounds.width || window.innerWidth);
        if (position > 1 / 3 && position < 2 / 3) {
          setChromeHidden(false);
          tapHandledRef.current = true;
        }
      }
      capturePointerTextSelection();
      return;
    }
    suppressSwipeClickRef.current = true;
    swipeEndedAtRef.current = Date.now();
    if (flowRef.current) flowRef.current.style.transform = "";
    const distance = swipe.distance;
    const duration = Math.max(1, Date.now() - swipe.time);
    // A page turn should complete on a short pull or a flick, not only after a
    // long drag: the drag follows the finger, so the release distance is what
    // users compare with native novel readers.
    const turn = Math.abs(distance) > Math.min(56, pageMetrics.step * .12)
      || (Math.abs(distance) > 18 && Math.abs(distance) / duration > .3);
    if (turn && focusRequestKey) dismissedFocusRef.current = focusRequestKey;
    const target = pageMetrics.page + (turn ? (distance < 0 ? 1 : -1) : 0);
    if (target < 0 && previousChapter) chooseChapter(previousChapter.id, "end");
    else if (target >= pageMetrics.spreads && nextChapter) chooseChapter(nextChapter.id);
    else goToPage(target, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  }

  function cancelReaderTap(): void {
    if (readerTapRef.current) readerTapRef.current.cancelled = true;
    if (swipeRef.current?.dragging && flowRef.current) {
      flowRef.current.style.transform = "";
      flowRef.current.scrollLeft = currentPageRef.current * pageMetrics.step;
      suppressSwipeClickRef.current = true;
    }
    swipeRef.current = undefined;
  }

  function handleReaderClick(event: ReactMouseEvent<HTMLElement>): void {
    if (tapHandledRef.current) { tapHandledRef.current = false; event.preventDefault(); return; }
    const tap = readerTapRef.current;
    readerTapRef.current = null;
    if (suppressSwipeClickRef.current) {
      suppressSwipeClickRef.current = false;
      // The click generated by the swipe has the swipe's pointerdown behind it.
      // A tap that started after the swipe is a real tap and must toggle tools.
      if (!tap || tap.started <= swipeEndedAtRef.current) { event.preventDefault(); return; }
    }
    if (touchReader && (tap?.cancelled || (tap && Date.now() - tap.started > 450))) return;
    // Ignore the synthetic click emitted right after finishing a drag/long-press,
    // after a touch action button unmounts the toolbar at pointerdown, or when a
    // mobile tap just dismissed an active selection.
    const now = Date.now();
    if (
      now - lastTouchToolbarActionAtRef.current < 350
      || (selfSelectionRef.current?.hasSelection() && now - selfSelectionFinishedAtRef.current < 350)
      || (touchReader && now - selfSelectionDismissedAtRef.current < 350)
    ) {
      event.preventDefault();
      return;
    }
    const image = (event.target as Element).closest<HTMLImageElement>("img");
    if (image) {
      event.preventDefault();
      setExpandedImage({ src: image.currentSrc || image.src, alt: image.alt });
      return;
    }
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) {
      const surface = readingMouseSurface();
      const targetNode = event.target as Node | null;
      const outsideSurface = Boolean(surface && targetNode && !surface.contains(targetNode));
      if (
        selfSelectionRef.current?.hasSelection() &&
        outsideSurface &&
        Date.now() - selfSelectionFinishedAtRef.current >= 350
      ) {
        clearSelection();
        return;
      }
      if (touchReader && event.detail < 2 && !hasLiveSelection()
        && !(event.target as Element).closest("a,button,input,textarea,select,label,[role='button'],[contenteditable='true']")
        && !readerOverlayOpen && !textSelection
        && Date.now() - selfSelectionDismissedAtRef.current >= 350) {
        // Keyboard/assistive clicks have no pointer position and toggle tools.
        if (mode === "paged" && (tap || event.detail > 0)) {
          const bounds = event.currentTarget.getBoundingClientRect();
          const position = ((tap?.x ?? event.clientX) - bounds.left) / (bounds.width || window.innerWidth);
          if (position < 1 / 3) { previousPage(); return; }
          if (position > 2 / 3) { nextPage(); return; }
        }
        setChromeHidden((hidden) => !hidden);
      }
      return;
    }
    const targetId = link.dataset.targetId;
    const anchorId = link.dataset.anchorId
      || decodeURIComponent(link.getAttribute("href")?.slice(1) || "");
    if (targetId && targetId !== activeChapterId) {
      event.preventDefault();
      onInternalLink?.(targetId, anchorId || undefined);
      return;
    }
    const sourceChapter = link.closest<HTMLElement>("[data-book-chapter-id]");
    const target = scopedAnchor(sourceChapter ?? chapterRoot(), anchorId);
    if (!anchorId || !target) return;
    event.preventDefault();
    revealElement(target);
  }

  const captureTextSelection = useCallback((): void => {
    if (readerOverlayOpen) return;
    // While the self-drawn layer owns the selection (or a gesture is running),
    // native selectionchange events (always empty here) must not clear the
    // toolbar state.
    if (selfSelectionRef.current?.isActive()) return;
    if (document.activeElement?.closest(".book-selection-tools")) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      setTextSelection(undefined);
      return;
    }
    const range = selection.getRangeAt(0);
    const ancestor = range.commonAncestorContainer;
    const insideReader = Boolean(flowRef.current?.contains(ancestor) || scrollRef.current?.contains(ancestor));
    const selectionElement = ancestor instanceof Element ? ancestor : ancestor.parentElement;
    const selectedChapter = selectionElement?.closest<HTMLElement>("[data-book-chapter-id]");
    const root = selectedChapter?.querySelector<HTMLElement>("[data-speech-content]") ?? chapterRoot();
    if (selectedChapter && (!selectedChapter.contains(range.startContainer) || !selectedChapter.contains(range.endContainer))) { setTextSelection(undefined); return; }
    const anchor = root && textAnchorFromRange(root, range, 1_200);
    if (!insideReader || !anchor) { setTextSelection(undefined); return; }
    const rect = selectionRectFromDom(range.getBoundingClientRect());
    setTextSelection({
      chapterId: selectedChapter?.dataset.bookChapterId ?? activeChapterId,
      text: anchor.quote,
      anchor,
      rect,
    });
  }, [activeChapterId, chapterRoot, readerOverlayOpen]);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (
        !(event.target instanceof Node)
        || !(articleRef.current?.contains(event.target) || flowRef.current?.contains(event.target) || scrollRef.current?.contains(event.target))
      ) return;
      event.preventDefault();
      captureTextSelection();
    };
    document.addEventListener("selectionchange", captureTextSelection);
    document.addEventListener("contextmenu", onContextMenu);
    const reposition = () => {
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const rect = selectionRectFromDom(selection.getRangeAt(0).getBoundingClientRect());
      setTextSelection((current) => current ? { ...current, rect } : undefined);
    };
    document.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("selectionchange", captureTextSelection);
      document.removeEventListener("contextmenu", onContextMenu);
      document.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [captureTextSelection]);
  // Every selection is drawn by selfSelection.ts now, so master's native
  // long-press fallback (holdTextSelection) is gone: the reader never creates
  // a native selection, and its ::selection style is never painted.
  const lastScrollAtRef = useRef(0);

  function capturePointerTextSelection(): void {
    window.setTimeout(captureTextSelection, 0);
  }

  function clearSelection(): void {
    window.getSelection()?.removeAllRanges();
    // Dismiss the self-drawn handles/highlight too when a selection is up.
    try { selfSelectionRef.current?.clear(); } catch { /* not initialized */ }
    setTextSelection(undefined);
    setThoughtSelection(undefined);
  }

  selectionClearRef.current = clearSelection;

  function clearAnnotationSelection(anchor: TextAnchor, chapterId: string): void {
    clearSelection();
    const root = chapterRoot(chapterId);
    if (!root) return;
    const removed = clearTextAnchorMarks(root, "mark[data-book-search-target]", anchor);
    // A layout update must not recreate a dismissed note/search highlight.
    // Also cover an annotation saved before the pending focus timer has run.
    if (chapterId === activeChapterId && (removed || (focusText?.text
      && textAnchorOverlapsText(root, anchor, focusText.text.replace(/\s+/g, " ").trim())))) {
      dismissedFocusRef.current = focusRequestKey;
    }
  }

  async function removeUnderline(thread: AnnotationThread): Promise<void> {
    const root = chapterRoot(thread.sectionId);
    if (root) clearTextAnchorMarks(root, "mark[data-content-annotation]", thread);
    clearAnnotationSelection(thread, thread.sectionId);
    setSelectedMark(undefined);
    setReaderNotice("已删除划线");
    try {
      await annotations.removeMark(thread.id);
    } catch (reason) {
      setReaderNotice(reason instanceof Error ? reason.message : "删除划线失败，请重试。");
      void annotations.refresh();
      throw reason;
    }
  }

  function composeThought(): void {
    if (!textSelection) return;
    setThoughtSelection(textSelection);
    setThought("");
    setThoughtError("");
    setThoughtVisibility("public");
    try { selfSelectionRef.current?.clear(); } catch { /* not initialized */ }
    setTextSelection(undefined);
    window.getSelection()?.removeAllRanges();
  }

  function composeCorrection(): void {
    if (!textSelection) return;
    setCorrection({
      quote: textSelection.text,
      contentType: "book",
      contentId: `${datasetId}:${itemId}`,
      contentTitle: bookTitle,
      ...(chapters.find((chapter) => chapter.id === textSelection.chapterId)?.title
        ? { section: chapters.find((chapter) => chapter.id === textSelection.chapterId)?.title }
        : {}),
    });
    clearSelection();
  }

  async function copySelection(): Promise<void> {
    if (!textSelection) return;
    await copyPlainText(document, textSelection.text, writeDesktopClipboardText);
    clearSelection();
  }

  function selectionAnchor() {
    return textSelection?.anchor;
  }

  // Cancelling pointerdown keeps the selection alive, but on touch it also
  // suppresses the synthesised click, which made the toolbar look dead.
  const pointerActionRef = useRef(false);
  useEffect(() => {
    if (!textSelection) pointerActionRef.current = false;
  }, [textSelection]);
  function pressAction(event: ReactPointerEvent<HTMLButtonElement>, action: () => void): void {
    if (event.pointerType === "mouse") {
      pointerActionRef.current = false;
      return;
    }
    pointerActionRef.current = true;
    lastTouchToolbarActionAtRef.current = Date.now();
    action();
  }
  function clickAction(action: () => void): void {
    if (pointerActionRef.current) { pointerActionRef.current = false; return; }
    action();
  }

  function reportBlocked(operation: "underline" | "thought", reason: string): void {
    analytics.track("annotation_blocked", { operation, reason });
  }



  async function underlineSelection(): Promise<void> {
    // Never fail silently: a reader who taps and sees nothing cannot report it.
    if (!currentUserId) { reportBlocked("underline", "not_signed_in"); setReaderNotice("请先登录后再划线"); return; }
    if (annotationSaving) { reportBlocked("underline", "busy"); setReaderNotice("上一次操作还没结束，请稍候"); return; }
    const anchor = selectionAnchor();
    if (!anchor) { reportBlocked("underline", "no_anchor"); setReaderNotice("没能定位到选中的文字，请重新选择"); return; }
    const savedSelection = textSelection;
    const savedSelfRange = selfSelectionRangeRef.current?.cloneRange();
    const savedRange = window.getSelection()?.rangeCount
      ? window.getSelection()?.getRangeAt(0).cloneRange()
      : undefined;
    clearSelection();
    setReaderNotice("已划线");
    setAnnotationSaving(true);
    try {
      await annotations.create(anchor);
      clearAnnotationSelection(anchor, annotationChapterId);
    } catch (reason) {
      if (savedSelection) setTextSelection(savedSelection);
      if (savedSelfRange) {
        selfSelectionRef.current?.setRange(savedSelfRange);
      } else if (savedRange) {
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(savedRange);
      }
      setReaderNotice(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAnnotationSaving(false);
    }
  }

  async function saveThought(): Promise<void> {
    if (!annotationAccess) { reportBlocked("thought", "not_signed_in"); setThoughtError("请先登录后再写想法"); return; }
    if (!thought.trim()) { reportBlocked("thought", "empty_thought"); setThoughtError("请先写下想法"); return; }
    if (annotationSaving) { reportBlocked("thought", "busy"); setThoughtError("上一次操作还没结束，请稍候"); return; }
    const anchor = thoughtSelection?.anchor;
    if (!anchor) { reportBlocked("thought", "no_anchor"); setThoughtError("没能定位到选中的文字，请重新选择"); return; }
    setAnnotationSaving(true);
    setThoughtError("");
    try {
      const saved = await annotations.create(anchor, thought.trim(), thoughtVisibility);
      setDiscussionChapterId(thoughtSelection?.chapterId || activeChapterId);
      clearAnnotationSelection(anchor, annotationChapterId);
      setActiveAnnotationId(saved.id);
      setThought("");
      setThoughtVisibility("public");
    } catch (reason) { setThoughtError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setAnnotationSaving(false); }
  }

  async function explainSelection(): Promise<void> {
    if (!textSelection) return;
    const preparationId = ++aiPreparationRef.current;
    const quote = textSelection.text;
    const selectionChapterId = textSelection.chapterId || activeChapterId;
    setAiFocus({
      chapterId: selectionChapterId,
      chapterTitle: chapters.find((chapter) => chapter.id === selectionChapterId)?.title,
      quote,
      prefix: textSelection.anchor.prefix,
      suffix: textSelection.anchor.suffix,
    });
    setAiExplanationQuote(quote);
    setAiQuestion(undefined);
    setAiInitialAnswer(undefined);
    setAiInitialReferences(undefined);
    const question = `请结合《${bookTitle}》的上下文解释这段话：\n\n“${quote}”`;
    clearSelection();
    setAiPreparing(quote.length <= 2_000);
    openPanel("ai");
    if (quote.length > 2_000) {
      setAiQuestion(question);
      return;
    }
    try {
      const reusable = await reusableExplanation(datasetId, itemId, selectionChapterId, quote, {
        prefix: textSelection.anchor.prefix,
        suffix: textSelection.anchor.suffix,
      });
      if (preparationId !== aiPreparationRef.current) return;
      if (reusable) {
        setAiQuestion(undefined);
        setAiInitialAnswer(reusable.answer);
        setAiInitialReferences(reusable.references);
      } else {
        setAiQuestion(question);
      }
    } catch {
      if (preparationId !== aiPreparationRef.current) return;
      setAiQuestion(question);
    } finally {
      if (preparationId === aiPreparationRef.current) setAiPreparing(false);
    }
  }

  function closeAiPanel(): void {
    aiPreparationRef.current += 1;
    setAiPreparing(false);
    setAiOpen(false);
  }

  async function toggleBookshelf(): Promise<void> {
    if (!currentUserId || bookshelfBusy) return;
    const previous = onBookshelf;
    const nextValue = !previous;
    setOnBookshelf(nextValue);
    setReaderNotice(nextValue ? "已加入书架" : "已从书架移除");
    setBookshelfBusy(true);
    try {
      await setBookshelf({ datasetId, itemId, title: bookTitle, added: nextValue });
    } catch (reason) {
      setOnBookshelf(previous);
      setReaderNotice(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBookshelfBusy(false);
    }
  }

  function openPanel(panel: "toc" | "search" | "ai"): void {
    setTocOpen(panel === "toc");
    setSearchOpen(panel === "search");
    setAiOpen(panel === "ai");
    setToolPopover(undefined);
    clearSelection();
  }

  function openTool(tool: ReaderToolPopover): void {
    setToolPopover((current) => current === tool ? undefined : tool);
    setTocOpen(false);
    setSearchOpen(false);
    setAiOpen(false);
    clearSelection();
  }

  function locateSearchResult(hit: RagSearchHit, matchText: string): void {
    setSearchOpen(false);
    onLocate(hit.targetId, matchText);
  }

  function updateScrollProgress(): void {
    lastScrollAtRef.current = performance.now();
    cancelReaderTap();
    if (continuous) return;
    const reader = scrollRef.current;
    if (!reader) return;
    const range = reader.scrollHeight - reader.clientHeight;
    setReadingProgress(range <= 0 ? 100 : Math.min(100, Math.round((reader.scrollTop / range) * 100)));
  }

  function openBookAi(): void {
    if (!agentAccess) {
      const returnTo = `${location.pathname}${location.search}${location.hash}`;
      navigate(`/account?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    aiPreparationRef.current += 1;
    setAiPreparing(false);
    setAiQuestion(undefined);
    setAiInitialAnswer(undefined);
    setAiInitialReferences(undefined);
    setAiExplanationQuote(undefined);
    setAiFocus(undefined);
    openPanel("ai");
  }

  const isDark = paperColor === "dark";
  useEffect(() => setDocumentThemeColor(bookReaderThemeColor(paperColor, mobileChromeHidden)), [paperColor, mobileChromeHidden]);
  const shellClass = isDark ? "bg-[#151716] text-[#deded8]" : paperColor === "white" ? "bg-[#edf0f0] text-ink" : "bg-[#e8e9e4] text-ink";
  const pageClass = isDark ? "bg-[#202321]" : paperColor === "white" ? "bg-white" : "bg-[#fbfaf6]";
  const panelClass = isDark ? "bg-[#242725] text-[#deded8] border-[#393d3a]" : "bg-[#fbfaf6] text-ink border-[#d8d8d1]";
  const chromeClass = isDark ? "border-[#303431] bg-[#151716]" : paperColor === "white" ? "border-[#d6d8d3] bg-[#edf0f0]" : "border-[#d6d8d3] bg-[#e8e9e4]";
  const firstPhysicalPage = pageMetrics.page * pageMetrics.columnsPerSpread + 1;
  const lastPhysicalPage = Math.min(firstPhysicalPage + pageMetrics.columnsPerSpread - 1, pageMetrics.physicalPages);

  const tocList = <div ref={tocPanelRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
    <ol className="book-toc-list">{filteredToc.map((item) => <li key={item.id} style={{ paddingLeft: `${item.depth * 20}px` }}>
      {item.targetId ? <button type="button" data-toc-active={activeTocId === item.id ? "true" : undefined} aria-current={activeTocId === item.id ? "location" : undefined} onClick={() => {
        setTocOpen(false);
        if (item.anchorId) {
          // The target chapter may still be loading, so keep retrying instead of
          // relying on a single reveal against the previous render.
          revealAnchorWhenReady(item.anchorId);
          if (item.targetId !== activeChapterId) onInternalLink?.(item.targetId!, item.anchorId);
        } else chooseChapter(item.targetId);
      }}><span>{item.title}</span>{activeTocId === item.id && <small><IoBookOutline aria-hidden="true" /> 当前读到</small>}</button> : <div className="book-toc-group">{item.title}</div>}
    </li>)}</ol>
    {filteredToc.length === 0 && <p className="px-7 py-10 text-center font-sans text-xs text-muted">没有匹配的目录项</p>}
  </div>;

  return <ReadingBookshelfContext.Provider value={{
    available: Boolean(currentUserId),
    added: onBookshelf,
    busy: bookshelfBusy,
    toggle: () => void toggleBookshelf(),
    speechLauncherTarget,
    bottomToolbar: touchReader,
    paperColor,
    getSpeechPosition,
    showSpeechLocation,
    chromeHidden: mobileChromeHidden || readerOverlayOpen,
  }}><div data-reader-chrome-hidden={mobileChromeHidden || undefined} data-reader-touch={touchReader || undefined} className={`book-reader book-reader-root ${embedded ? "h-full" : "h-screen"} overflow-hidden ${isDark ? "book-reader-dark" : ""} ${shellClass}`}>
    <nav {...chromeProps} data-book-toolbar data-reader-mobile-toolbar={touchReader || undefined} aria-label="阅读工具" className={`${touchReader ? "book-mobile-toolbar border-t" : "book-desktop-toolbar fixed right-5 top-1/2 -translate-y-1/2"} z-30 ${chromeClass}`}>
      <button type="button" onClick={() => tocOpen ? setTocOpen(false) : openPanel("toc")} className="book-mobile-tool" aria-label="打开目录" aria-pressed={tocOpen || searchOpen}><ReaderToolIcon name="toc" /><span>目录</span></button>
      <button type="button" onClick={() => aiOpen ? closeAiPanel() : openBookAi()} className="book-mobile-tool" aria-label="打开书内 AI" aria-pressed={aiOpen}><ReaderToolIcon name="ai" /><span>AI</span></button>
      <button type="button" onClick={() => openTool("progress")} className="book-mobile-tool" aria-label="阅读进度" aria-pressed={toolPopover === "progress"}><ReaderToolIcon name="progress" /><span>进度</span></button>
      <button type="button" onClick={() => openTool("notes")} className="book-mobile-tool" aria-label="阅读笔记" aria-pressed={toolPopover === "notes"}><IoCreateOutline aria-hidden="true" /><span>笔记</span></button>
      <button type="button" onClick={() => openTool("display")} className="book-mobile-tool" aria-label="文字设置" aria-pressed={toolPopover === "display"}><ReaderToolIcon name="display" /><span>文字</span></button>
      {!touchReader && speechControl && <div ref={setSpeechLauncherTarget} className="book-desktop-speech shrink-0" />}
      {!touchReader && onDownload && <button type="button" onClick={onDownload} className="book-mobile-tool" aria-label="下载整本 EPUB"><IoDownloadOutline aria-hidden="true" /><span>下载</span></button>}
    </nav>
    {speechControl}

    {(tocOpen || searchOpen) && <BookNavigationSheet mobile={touchReader} tab={tocOpen ? "toc" : "search"} onTabChange={openPanel} onClose={() => { setTocOpen(false); setSearchOpen(false); }} panelClass={panelClass}>
      {tocOpen ? <><div className="book-toc-book-title"><strong>{bookTitle}</strong><span>{logicalChapterCount ? `${logicalChapterCount} 章 · ` : ""}{characterCount.toLocaleString()} 字</span></div><label className="book-toc-filter"><input value={tocQuery} onChange={(event) => setTocQuery(event.target.value)} placeholder="筛选目录" aria-label="搜索目录" className="book-toc-search" /></label>{tocList}</> : <BookSearchPanel embedded bookTitle={bookTitle} panelClass={panelClass} onClose={() => setSearchOpen(false)} onJump={locateSearchResult} onSearch={onSearch} />}
    </BookNavigationSheet>}

    {agentAccess && aiOpen && <BookNavigationSheet mobile={touchReader} title="书内 AI" label="AI面板" onClose={closeAiPanel} panelClass={panelClass}><BookAiPanel embedded key={`${aiQuestion || "book-ai"}:${aiInitialAnswer || ""}`} bookTitle={bookTitle} datasetId={datasetId} itemId={itemId} manifestObject={manifestObject} initialQuestion={aiQuestion} initialAnswer={aiInitialAnswer} initialReferences={aiInitialReferences} preparing={aiPreparing} explanationQuote={aiExplanationQuote} focus={aiFocus} panelClass={panelClass} onClose={closeAiPanel} onExplanationComplete={(quote: string, answer: string, references?: RagReference[], metadata?: RagAnswerMetadata) => {
      if (quote.length <= 2_000) void saveExplanation({ datasetId, itemId, chapterId: aiFocus?.chapterId ?? activeChapterId, quote, prefix: aiFocus?.prefix, suffix: aiFocus?.suffix, answer, references, metadata }).catch(() => undefined);
    }} /></BookNavigationSheet>}

    {ownMark && selectedMark && annotationAccess ? <AnnotationMarkPopover key={ownMark.id}
      thread={ownMark} rect={selectedMark.rect} onClose={() => setSelectedMark((current) => current?.id === ownMark.id ? undefined : current)}
      onDelete={() => removeUnderline(ownMark)}
      onDiscuss={() => { setActiveAnnotationId(ownMark.id); setSelectedMark(undefined); }}
    /> : null}

    {activeAnnotation && currentUserId ? <AnnotationDiscussionPanel key={activeAnnotation.id}
      thread={activeAnnotation}
      currentUserId={currentUserId}
      onClose={() => setActiveAnnotationId(undefined)}
      onComment={(body, parentCommentId, visibility) => annotations.comment(activeAnnotation.id, body, parentCommentId, visibility)}
      onReport={(commentId, reason, details) => annotations.report(activeAnnotation.id, commentId, reason, details)}
      onLike={(commentId, liked) => annotations.like(activeAnnotation.id, commentId, liked)}
      onDeleteMark={() => removeUnderline(activeAnnotation)}
      onDeleteComment={(commentId) => annotations.deleteComment(commentId)}
    /> : null}

    {toolPopover && <BookNavigationSheet mobile={touchReader} key={toolPopover} compact={toolPopover !== "notes"} title={toolPopover === "progress" ? "阅读进度" : toolPopover === "notes" ? "阅读笔记" : "文字设置"} label={toolPopover === "progress" ? "阅读进度面板" : toolPopover === "notes" ? "阅读笔记面板" : "文字设置面板"} onClose={() => setToolPopover(undefined)} panelClass={panelClass}>
      <div className="book-tool-sheet-body">
        {toolPopover === "progress" ? <div>
          <div className="book-progress-stats">
            <div><strong>{bookProgress}<small>%</small></strong><span>{remainingMinutes ? `约${formatReadingTime(remainingMinutes * 60)}后读完` : "已读完"}</span></div>
            <div><strong className="book-progress-duration">{formatReadingTime(readingSeconds)}</strong><span>阅读时长</span></div>
            <button type="button" onClick={() => openTool("notes")}><strong>{bookNotes.length}<small>条</small></strong><span>笔记</span></button>
          </div>
        </div> : toolPopover === "notes" ? <div className="book-notes-list">
          <div className="book-notes-tabs" role="tablist" aria-label="笔记范围">
            <button type="button" role="tab" aria-selected={notesView === "mine"} onClick={() => setNotesView("mine")}>我的</button>
            <button type="button" role="tab" aria-selected={notesView === "public"} onClick={() => setNotesView("public")}>公开</button>
          </div>
          {!annotationAccess ? <p>登录后可查看和保存阅读笔记。</p> : notesView === "public" ? <>
            {publicNotes.items.map((note) => <button type="button" key={note.id} onClick={() => { setToolPopover(undefined); onLocate(note.sectionId, note.quote); }}><span>{chapters.find((chapter) => chapter.id === note.sectionId)?.title || "正文"}</span><blockquote>{note.quote}</blockquote>{note.comments.map((comment) => <p key={comment.id}><strong>{comment.authorName || "JOJO 读者"}</strong>：{comment.body}</p>)}</button>)}
            {publicNotes.loading && <p role="status">正在读取公开笔记…</p>}
            {Boolean(publicNotes.error) && <div className="book-notes-error" role="alert"><p>公开笔记暂时无法读取，请重试。</p><button type="button" onClick={publicNotes.retry}>重试</button></div>}
            {!publicNotes.loading && !publicNotes.error && !publicNotes.items.length && <p>还没有公开笔记。</p>}
            {!publicNotes.error && publicNotes.hasMore && <button type="button" disabled={publicNotes.loading} onClick={publicNotes.loadMore}>加载更多公开笔记</button>}
          </> : <>
            {notesError && <div className="book-notes-error" role="alert"><p>{notesError}</p><button type="button" onClick={() => setNotesRevision((revision) => revision + 1)}>重试</button></div>}
            {notesLoading && <p role="status">正在读取笔记…</p>}
            {!notesLoading && !notesError && !bookNotes.length && <p>还没有笔记。选中正文，可以划线或写下想法。</p>}
            {bookNotes.map((note) => <button type="button" key={note.id} onClick={() => { setToolPopover(undefined); onLocate(note.sectionId, note.quote); }}><span>{chapters.find((chapter) => chapter.id === note.sectionId)?.title || "正文"}</span><blockquote>{note.quote}</blockquote>{note.comments.filter((comment) => comment.authorId === currentUserId).map((comment) => <p key={comment.id}>{comment.body}</p>)}</button>)}
          </>}
        </div> : <div className="space-y-5 pb-1">
          <div>
            <div className="mb-2 flex items-center justify-between font-sans text-xs text-muted"><span>字号</span><span className="font-serif text-base text-current">{fontSize}px</span></div>
            <div className="grid grid-cols-[24px_1fr_28px] items-center gap-3"><span className="font-serif text-sm">A</span><input type="range" min="14" max="24" value={fontSize} onChange={(event) => setFontSize(+event.target.value)} onPointerUp={() => setToolPopover(undefined)} onKeyUp={(event) => { if (RANGE_KEYS.includes(event.key)) setToolPopover(undefined); }} style={rangeFill((fontSize - 14) * 10)} className="reader-range book-reader-range w-full" aria-label="字号" /><span className="font-serif text-2xl">A</span></div>
          </div>
          <div>
            <p className="mb-2 mt-0 font-sans text-xs text-muted">纸张颜色</p>
            <div className="grid grid-cols-3 gap-2">{(["ivory", "white", "dark"] as BookReaderPaperColor[]).map((value) => <button type="button" key={value} aria-pressed={paperColor === value} onClick={() => { setPaperColor(value); setToolPopover(undefined); }} className={`book-paper-choice h-14 border font-sans text-xs ${value === "ivory" ? "bg-[#fbfaf6] text-ink" : value === "white" ? "bg-white text-ink" : "bg-[#202321] text-white"} ${paperColor === value ? "border-red is-active" : "border-rule"}`}>{value === "ivory" ? "米白" : value === "white" ? "纯白" : "夜间"}</button>)}</div>
          </div>
          <div className="grid grid-cols-2 gap-2 font-sans text-xs">
            <button type="button" aria-label="纸张纹理" aria-pressed={paperTexture} onClick={() => { setPaperTexture((value) => !value); setToolPopover(undefined); }} className={`book-setting-choice ${paperTexture ? "is-active" : ""}`}><span>纸张纹理</span><strong>{paperTexture ? "开" : "关"}</strong></button>
            <div className="grid grid-cols-2 border border-rule p-1">
              <button type="button" aria-pressed={mode === "paged"} onClick={() => { changeMode("paged"); setToolPopover(undefined); }} className={`border-0 px-1 py-3 ${mode === "paged" ? "bg-red text-white" : "bg-transparent text-current"}`}>翻页</button>
              <button type="button" aria-pressed={mode === "scroll"} onClick={() => { changeMode("scroll"); setToolPopover(undefined); }} className={`border-0 px-1 py-3 ${mode === "scroll" ? "bg-red text-white" : "bg-transparent text-current"}`}>滚动</button>
            </div>
          </div>
        </div>}
      </div>
    </BookNavigationSheet>}

    {textSelection && <ReaderSelectionPopover rect={textSelection.rect} width={(2 + Number(annotationAccess) * 2 + Number(agentAccess)) * 72} onDismiss={clearSelection}>
      <div className="book-selection-actions" role="toolbar" aria-label="选中文字工具">
        <button type="button" onClick={() => clickAction(() => void copySelection())} onPointerDown={(event) => pressAction(event, () => void copySelection())} className="reader-selection-action"><IoCopyOutline aria-hidden="true" /><span>复制</span></button>
        {annotationAccess && <><button type="button" disabled={annotationSaving} onClick={() => clickAction(() => void underlineSelection())} onPointerDown={(event) => pressAction(event, () => void underlineSelection())} className="reader-selection-action"><span aria-hidden="true" className="book-selection-underline">A</span><span>划线</span></button>
        <button type="button" disabled={annotationSaving} onClick={() => clickAction(composeThought)} onPointerDown={(event) => pressAction(event, composeThought)} className="reader-selection-action"><IoCreateOutline aria-hidden="true" /><span>写想法</span></button></>}
        {agentAccess && <button type="button" onClick={() => clickAction(() => void explainSelection())} onPointerDown={(event) => pressAction(event, () => void explainSelection())} className="reader-selection-action" aria-label="AI 解释"><IoSparklesOutline aria-hidden="true" /><span>AI 解释</span></button>}
        <button type="button" disabled={annotationSaving} onClick={() => clickAction(composeCorrection)} onPointerDown={(event) => pressAction(event, composeCorrection)} className="reader-selection-action" aria-label="内容纠错"><IoFlagOutline aria-hidden="true" /><span>纠错</span></button>
      </div>
    </ReaderSelectionPopover>}

    <FeedbackDialog open={Boolean(correction)} onClose={() => setCorrection(undefined)} correction={correction} screen="book_reader" />

    {thoughtSelection && <BookThoughtComposer quote={thoughtSelection.text} value={thought} visibility={thoughtVisibility}
      saving={annotationSaving} error={thoughtError} panelClass={panelClass} onChange={setThought} onVisibilityChange={setThoughtVisibility}
      onSave={() => void saveThought()} onClose={clearSelection} />}

    {readerNotice && <button type="button" onClick={() => setReaderNotice("")} className={`fixed left-1/2 z-[66] -translate-x-1/2 border px-4 py-2 font-sans text-xs shadow-lg ${touchReader ? "bottom-20" : "bottom-20 md:bottom-6"} ${panelClass}`}>{readerNotice}</button>}

    {/* The slot keeps its height so the page never jumps. Dismissed, it becomes
        paper with a quiet chapter name instead of an empty strip of chrome. */}
    {!embedded && (
    <header
      {...(mobileChromeHidden ? {} : chromeProps)}
      data-reader-quiet-title={mobileChromeHidden || undefined}
      className={mobileChromeHidden
        // Same paper and texture as the page, so dismissing the toolbar leaves
        // no visible seam; only the sans-serif type separates the two zones.
        ? `relative z-20 flex h-12 items-center px-6 sm:px-10 book-quiet-title ${pageClass} ${paperTexture ? "book-page-texture" : ""}`
        : `relative z-20 h-12 border-b backdrop-blur-md ${chromeClass}`}
    >
      {mobileChromeHidden ? <span className="truncate text-muted">{chapters[activeChapterIndex]?.title || bookTitle}</span> : (
      <div className={`mx-auto flex h-full max-w-[1180px] items-center gap-3 px-4 font-sans text-xs ${touchReader ? "sm:px-6" : "md:px-10"}`}>
        <Link to={backHref} className="flex h-7 w-6 shrink-0 items-center justify-start text-current no-underline hover:text-red focus-visible:outline-2 focus-visible:outline-red" aria-label="返回上一页">
          <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden="true">
            <path d="m8.5 4.5-5.5 5.5 5.5 5.5M3.5 10H17" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="square" />
          </svg>
        </Link>
        <span className="max-w-[52vw] shrink truncate text-muted sm:max-w-[min(34vw,28rem)]">{bookTitle}</span>
        {currentUserId && <button
          type="button"
          aria-pressed={onBookshelf}
          disabled={bookshelfBusy}
          aria-label={onBookshelf ? "移出书架" : "加入书架"}
          title={onBookshelf ? "移出书架" : "加入书架"}
          onClick={() => void toggleBookshelf()}
          className={`group flex h-8 shrink-0 items-center gap-1.5 border-0 bg-transparent px-2 font-sans text-[11px] cursor-pointer focus-visible:outline-2 focus-visible:outline-red ${onBookshelf ? "text-red" : "text-muted hover:text-red"}`}
        >
          <svg viewBox="0 0 30 24" className="h-4 w-5" aria-hidden="true">
            <path d="M3 5.5c4-.5 7 .5 9 2.5 2-2 5-3 9-2.5v14c-4-.5-7 .5-9 2.5-2-2-5-3-9-2.5zM12 8v14" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="miter" />
            {onBookshelf
              ? <path d="m23 9 1.75 1.75 3.25-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="square" />
              : <path d="M26 5v7M22.5 8.5h7" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="square" />}
          </svg>
          <span>{onBookshelf ? "已在书架" : "加入书架"}</span>
        </button>}
        <span className="min-w-0 flex-1" aria-hidden="true" />
        {modeSwitcher}
        <span className="hidden max-w-[42%] truncate text-muted sm:block">{chapters[activeChapterIndex]?.title}</span>
      </div>
      )}
    </header>
    )}

    {expandedImage && <div role="dialog" aria-modal="true" aria-label="图片预览" onClick={() => setExpandedImage(undefined)} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-5 md:p-10">
      <button type="button" onClick={() => setExpandedImage(undefined)} className="flex h-full w-full cursor-zoom-out flex-col items-center justify-center gap-3 border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-white" aria-label="关闭图片预览">
        <img src={expandedImage.src} alt={expandedImage.alt || "放大图片"} className="max-h-[calc(var(--app-viewport-height)*.8)] max-w-full cursor-zoom-out object-contain" />
        {expandedImage.alt && expandedImage.alt !== "正文图片" && <span className="font-sans text-xs text-white/75">{expandedImage.alt}</span>}
      </button>
    </div>}

    {mode === "scroll" ? <div ref={scrollRef} data-book-reading-surface onScroll={updateScrollProgress} onClick={handleReaderClick} onPointerDown={startReaderTap} onPointerMove={moveReaderTap} onPointerCancel={cancelReaderTap} onPointerUp={finishReaderPointer} onTouchMove={(event) => {
      // Native scrolling can cancel pointer events before the finger has moved far enough.
      if (event.touches.length === 1) trackReaderMovement(event.touches[0]!.clientX, event.touches[0]!.clientY);
      else if (readerTapRef.current) readerTapRef.current.canHideChrome = false;
    }} onKeyUp={captureTextSelection} className={`book-scroll-surface ${embedded ? "h-full" : "h-[calc(100%-48px)]"} overflow-y-auto ${touchReader ? `${pageClass} ${paperTexture ? "book-page-texture" : ""}` : ""}`}>
      <main className={touchReader ? "mx-auto flex min-h-full w-full flex-col px-0 py-0" : "mx-auto flex min-h-full max-w-[920px] flex-col px-0 py-0 md:px-5 md:py-8"}>
        <article ref={contentRef} className={touchReader
          ? `relative flex-1 min-h-full border-0 px-6 pb-32 pt-4 shadow-none sm:px-12 sm:pt-6 ${pageClass} ${paperTexture ? "book-page-texture" : ""}`
          : `relative flex-1 min-h-full border-0 px-6 pb-32 pt-4 shadow-none sm:px-12 md:min-h-[calc(100vh-96px)] md:border-x md:px-20 md:py-20 md:shadow-[0_16px_50px_rgba(32,32,28,.10)] ${pageClass} ${paperTexture ? "book-page-texture" : ""} ${isDark ? "md:border-[#2d312e]" : "md:border-[#ddddd6]"}`} style={{ fontSize: `${fontSize}px`, lineHeight: 2.05 }}>
          <div className="mx-auto max-w-[730px]">{error && <p data-self-selection-ignore="true" className="border-l-4 border-red bg-red/5 px-4 py-3 text-sm text-red">{error}</p>}<>{loadChapter ? <ContinuousBookContent key={`${datasetId}:${itemId}:${currentUserId ?? "guest"}`} ref={continuousRef} chapters={chapters} initialChapterId={activeChapterId} loadChapter={loadChapter} scrollRef={scrollRef} onPosition={continuousPosition} onReady={continuousContentReady} /> : <div data-speech-content>{children}</div>}</></div>
        </article>
      </main>
    </div> : <main className={`relative ${embedded ? "h-full" : "h-[calc(100%-48px)]"} ${touchReader ? "px-0 py-0" : "px-0 py-0 md:px-20 md:py-6"}`}>
      <div className={`relative mx-auto h-full ${touchReader ? "" : "max-w-[1180px]"}`}>
        <article ref={articleRef} onClick={handleReaderClick} onPointerDown={startReaderTap} onPointerMove={moveReaderTap} onPointerCancel={cancelReaderTap} onPointerUp={finishReaderPointer} onKeyUp={captureTextSelection} className={touchReader
          ? `book-paged-article relative h-full overflow-hidden border-0 pt-4 shadow-none sm:pt-6 ${columnsPerSpread === 2 ? "px-10 lg:px-14" : "px-6 sm:px-12"} ${pageClass} ${paperTexture ? "book-page-texture" : ""}`
          : `book-paged-article relative h-full overflow-hidden border-0 px-6 pt-4 shadow-none sm:px-10 md:border md:px-16 md:py-14 md:shadow-[0_16px_55px_rgba(32,32,28,.14)] ${pageClass} ${paperTexture ? "book-page-texture" : ""} ${isDark ? "md:border-[#2d312e]" : "md:border-[#d8d8d1]"}`}>
          <div ref={flowRef} data-book-page-flow data-book-reading-surface className={`relative h-full overflow-hidden [column-fill:auto] [&_img]:cursor-zoom-in [&_figure]:break-inside-avoid [&_h1]:[break-after:avoid-column] [&_h2]:[break-after:avoid-column] [&_li]:break-inside-avoid ${touchReader ? `mx-auto ${columnsPerSpread === 2 ? "max-w-[1120px]" : "max-w-[680px]"}` : ""}`} style={{ touchAction: "pinch-zoom", columnCount: columnsPerSpread, columnGap: columnsPerSpread === 2 ? (touchReader ? "64px" : "80px") : "48px", fontSize: `${fontSize}px`, lineHeight: 1.95 }}>
            {error && <p data-self-selection-ignore="true" className="border-l-4 border-red bg-red/5 px-4 py-3 text-sm text-red">{error}</p>}<div data-speech-content style={{ display: "contents" }}>{children}</div>
            {trailingBlankPage && <span data-book-trailing-page className="book-page-trailing-blank" aria-hidden="true" />}
          </div>
        </article>
        {!touchReader && <>
        <button {...chromeProps} type="button" onClick={previousPage} disabled={contentLoading || (!previousChapter && pageMetrics.page === 0)} className={`book-page-turn-control absolute left-5 z-30 flex h-10 items-center justify-center gap-1 border px-3 font-sans text-xs shadow-[2px_4px_14px_rgba(0,0,0,.08)] cursor-pointer transition-colors disabled:cursor-default disabled:opacity-20 sm:left-8 ${panelClass}`} aria-label="上一页" title="上一页（←）"><span aria-hidden="true">‹</span> 上一页</button>
        <button {...chromeProps} type="button" onClick={nextPage} disabled={contentLoading || (!nextChapter && pageMetrics.page >= pageMetrics.spreads - 1)} className={`book-page-turn-control absolute right-5 z-30 flex h-10 items-center justify-center gap-1 border px-3 font-sans text-xs shadow-[2px_4px_14px_rgba(0,0,0,.08)] cursor-pointer transition-colors disabled:cursor-default disabled:opacity-20 sm:right-8 ${panelClass}`} aria-label="下一页" title="下一页（→ 或空格）">下一页 <span aria-hidden="true">›</span></button>
        </>}
      </div>
      <div {...chromeProps} className="book-page-number pointer-events-none absolute inset-x-0 flex items-center justify-center gap-4 font-sans text-[10px] text-muted">
        <span>{firstPhysicalPage === lastPhysicalPage ? firstPhysicalPage : `${firstPhysicalPage}–${lastPhysicalPage}`} / {pageMetrics.physicalPages} 页</span>
      </div>
    </main>}
  </div></ReadingBookshelfContext.Provider>;
}
