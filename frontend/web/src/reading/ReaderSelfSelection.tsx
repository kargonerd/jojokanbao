import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ReaderSelectionRect } from "@jojo/ui/reader-selection";
import { IoCopyOutline, IoFlagOutline } from "react-icons/io5";
import { FeedbackDialog, type FeedbackCorrection } from "../feedback/FeedbackDialog";
import { subscribeDesktopCopyRequested, writeDesktopClipboardText } from "../hostBridge";
import { isEditableElement } from "../rag/selection/domFilter";
import {
  copyPlainText,
  createSelfSelection,
  prefetchZhWordDictionary,
  type SelectionBand,
  type SelfSelectionController,
} from "../rag/selfSelection";
import { ReaderSelectionPopover } from "./ReaderSelectionPopover";

export interface ReaderSelectionCorrectionMeta {
  contentType: "book" | "periodical";
  contentId?: string;
  contentTitle?: string;
  section?: string;
  screen?: string;
}

interface ReaderSelfSelectionProps {
  contentRef?: RefObject<HTMLElement | null>;
  hostRef?: RefObject<HTMLElement | null>;
  contentSelector?: string;
  scrollerRef?: RefObject<HTMLElement | null>;
  resetKey?: string;
  overlayZIndex?: number;
  allowDesktopContextMenu?: boolean;
  correction?: ReaderSelectionCorrectionMeta;
}

interface ActiveSelectionState {
  text: string;
  rect: ReaderSelectionRect;
}

function rectFromBand(band: SelectionBand): ReaderSelectionRect {
  return {
    left: band.left,
    top: band.top,
    right: band.left + band.width,
    bottom: band.top + band.height,
  };
}

function rectFromDom(rect: DOMRect): ReaderSelectionRect {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
  };
}

export function ReaderSelfSelection({
  contentRef,
  hostRef,
  contentSelector,
  scrollerRef,
  resetKey = "",
  overlayZIndex = 1,
  allowDesktopContextMenu = false,
  correction,
}: ReaderSelfSelectionProps) {
  const controllerRef = useRef<SelfSelectionController | null>(null);
  const activeRangeRef = useRef<Range | null>(null);
  const [selection, setSelection] = useState<ActiveSelectionState | null>(null);
  const [pendingCorrection, setPendingCorrection] = useState<FeedbackCorrection>();

  useEffect(() => {
    void prefetchZhWordDictionary();
  }, []);

  const clearSelection = useCallback(() => {
    controllerRef.current?.clear();
    activeRangeRef.current = null;
    setSelection(null);
  }, []);

  useEffect(() => {
    const content = contentRef?.current
      ?? (contentSelector ? hostRef?.current?.querySelector<HTMLElement>(contentSelector) ?? null : null);
    if (!content) {
      setSelection(null);
      return;
    }

    const scroller = scrollerRef?.current
      ?? content.closest<HTMLElement>("[data-reader-scroll-container], [data-pdf-book-reader], [data-text-book-reader]")
      ?? content.ownerDocument.documentElement;

    let controller: SelfSelectionController | undefined;
    let unsubscribeDesktopCopy: (() => void) | undefined;
    let mutationObserver: MutationObserver | undefined;
    let mutationFrame: number | undefined;
    let reposition: (() => void) | undefined;

    try {
      const instance = createSelfSelection(
        content,
        scroller,
        {
          onClear: () => {
            activeRangeRef.current = null;
            setSelection(null);
          },
          onDrag: (range) => {
            activeRangeRef.current = range;
          },
          onFinish: (range, measuredRect) => {
            activeRangeRef.current = range;
            const text = instance.getText().trim();
            if (!text) {
              setSelection(null);
              return;
            }
            const rect = measuredRect ? rectFromBand(measuredRect) : rectFromDom(range.getBoundingClientRect());
            setSelection({ text, rect });
          },
        },
        {
          axis: "vertical",
          edgeScroll: true,
          overlayZIndex,
          allowDesktopContextMenu,
        },
      );
      controller = instance;
      controllerRef.current = instance;

      unsubscribeDesktopCopy = subscribeDesktopCopyRequested(() => {
        if (isEditableElement(document.activeElement)) return;
        const nativeSelection = window.getSelection();
        if (nativeSelection && !nativeSelection.isCollapsed && nativeSelection.toString().length > 0) return;
        if (!instance.hasSelection()) return;
        const text = instance.getText();
        if (text) void writeDesktopClipboardText(text);
      });

      reposition = () => {
        const range = activeRangeRef.current;
        if (!range || !instance.hasSelection()) return;
        const band = instance.getBoundingRect();
        if (!band && !range.startContainer.isConnected) {
          instance.clear();
          return;
        }
        const nextRect = band ? rectFromBand(band) : rectFromDom(range.getBoundingClientRect());
        setSelection((current) => (current ? { ...current, rect: nextRect } : null));
      };

      document.addEventListener("scroll", reposition, true);
      window.addEventListener("resize", reposition);
      window.visualViewport?.addEventListener("resize", reposition);
      window.visualViewport?.addEventListener("scroll", reposition);

      if (contentSelector && typeof MutationObserver !== "undefined") {
        mutationObserver = new MutationObserver((records) => {
          if (!instance.isActive() || mutationFrame !== undefined) return;
          const ignoresSelfOverlay = records.every((record) => (
            record.target instanceof Element && Boolean(record.target.closest("[data-self-selection-layer]"))
          ));
          if (ignoresSelfOverlay) return;
          mutationFrame = window.requestAnimationFrame(() => {
            mutationFrame = undefined;
            instance.redraw();
            reposition?.();
          });
        });
        mutationObserver.observe(content, { childList: true, subtree: true });
      }
    } catch {
      // Ignore unsupported synthetic environments.
    }

    return () => {
      unsubscribeDesktopCopy?.();
      mutationObserver?.disconnect();
      if (mutationFrame !== undefined) window.cancelAnimationFrame(mutationFrame);
      if (reposition) {
        document.removeEventListener("scroll", reposition, true);
        window.removeEventListener("resize", reposition);
        window.visualViewport?.removeEventListener("resize", reposition);
        window.visualViewport?.removeEventListener("scroll", reposition);
      }
      controller?.destroy();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      activeRangeRef.current = null;
      setSelection(null);
    };
  }, [allowDesktopContextMenu, contentRef, contentSelector, hostRef, overlayZIndex, resetKey, scrollerRef]);

  const handleCopy = async () => {
    if (!selection) return;
    await copyPlainText(document, selection.text, writeDesktopClipboardText);
    clearSelection();
  };

  const handleOpenCorrection = () => {
    if (!selection || !correction) return;
    setPendingCorrection({
      quote: selection.text.slice(0, 1200),
      contentType: correction.contentType,
      ...(correction.contentId ? { contentId: correction.contentId } : {}),
      ...(correction.contentTitle ? { contentTitle: correction.contentTitle } : {}),
      ...(correction.section ? { section: correction.section } : {}),
    });
    clearSelection();
  };

  const actionCount = 1 + Number(Boolean(correction));

  return (
    <>
      {selection ? (
        <ReaderSelectionPopover rect={selection.rect} width={actionCount * 72} onDismiss={clearSelection}>
          <div className="book-selection-actions" role="toolbar" aria-label="选中文字工具">
            <button type="button" onClick={() => void handleCopy()} className="reader-selection-action">
              <IoCopyOutline aria-hidden="true" />
              <span>复制</span>
            </button>
            {correction ? (
              <button type="button" onClick={handleOpenCorrection} className="reader-selection-action" aria-label="内容纠错">
                <IoFlagOutline aria-hidden="true" />
                <span>纠错</span>
              </button>
            ) : null}
          </div>
        </ReaderSelectionPopover>
      ) : null}
      {correction ? (
        <FeedbackDialog
          open={Boolean(pendingCorrection)}
          onClose={() => setPendingCorrection(undefined)}
          correction={pendingCorrection}
          screen={correction.screen}
        />
      ) : null}
    </>
  );
}
