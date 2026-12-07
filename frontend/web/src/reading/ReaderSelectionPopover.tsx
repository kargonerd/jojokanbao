import { positionReaderSelection, type ReaderSelectionRect } from "@jojo/ui/reader-selection";
import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ReadingBookshelfContext } from "./ReadingBookshelfContext";
import "./ReaderSelectionPopover.css";

export function ReaderSelectionPopover({ rect, width, onDismiss, children }: { rect: ReaderSelectionRect; width: number; onDismiss?: () => void; children: ReactNode }) {
  const bookshelf = useContext(ReadingBookshelfContext);
  const bottomToolbar = Boolean(bookshelf?.bottomToolbar);
  const ref = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width, height: 64, left: 0, top: 48, right: window.innerWidth, bottom: window.innerHeight - 16 });
  useLayoutEffect(() => {
    const measure = () => {
      const visual = window.visualViewport;
      const element = ref.current;
      const bottomInset = bottomToolbar || window.innerWidth <= 768 ? 64 : 16;
      setLayout({ width: element?.offsetWidth || width, height: element?.offsetHeight || 64,
        left: visual?.offsetLeft ?? 0, top: Math.max(48, visual?.offsetTop ?? 0),
        right: (visual?.offsetLeft ?? 0) + (visual?.width ?? window.innerWidth),
        bottom: (visual?.offsetTop ?? 0) + (visual?.height ?? window.innerHeight) - bottomInset });
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); window.visualViewport?.removeEventListener("resize", measure); window.visualViewport?.removeEventListener("scroll", measure); };
  }, [bottomToolbar, width]);
  // Native selection menus are suppressed upstream, so the plain layout above
  // the passage is safe again. The positioner keeps its clearance switch as the
  // documented fallback for engines that ignore the suppression.
  const position = positionReaderSelection(rect, layout, layout);
  return <div ref={ref} onPointerDown={(event) => { if ((event.target as Element).closest("button")) event.preventDefault(); }}
    onClick={(event) => { if (!(event.target as Element).closest("button")) onDismiss?.(); }} className="book-selection-tools" data-side={position?.above ? "above" : "below"}
    style={{ width, left: position?.left, top: position?.top, visibility: position ? "visible" : "hidden", maxWidth: Math.max(0, layout.right - layout.left - 24), maxHeight: Math.max(64, layout.bottom - layout.top - 16) }}>
    {children}
    <span aria-hidden="true" className="book-selection-arrow" style={{ left: position?.arrowLeft }} />
  </div>;
}
