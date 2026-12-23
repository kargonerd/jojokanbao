import { Fragment } from "react";
import type { JojoItemReadingMode } from "@jojo/content";

const MODE_LABELS: Record<JojoItemReadingMode, string> = {
  ebook: "电子书",
  pdf: "原版",
  text: "文本",
};

interface ReadingModeSwitcherProps {
  modes: readonly JojoItemReadingMode[];
  activeMode: JojoItemReadingMode;
  onChange: (mode: JojoItemReadingMode) => void;
  size?: "sm" | "md";
}

export function ReadingModeSwitcher({
  modes,
  activeMode,
  onChange,
  size = "md",
}: ReadingModeSwitcherProps) {
  if (modes.length < 2) return null;
  const sizeClass = size === "sm" ? "h-7 text-[13px]" : "h-8 text-xs sm:text-sm";
  return (
    <div
      className="inline-flex shrink-0 items-center"
      role="group"
      aria-label="阅读模式"
    >
      {modes.map((mode, index) => {
        const active = activeMode === mode;
        return (
          <Fragment key={mode}>
            {index > 0 ? (
              <span aria-hidden="true" className="mx-2 h-3 w-px bg-rule sm:mx-2.5" />
            ) : null}
            <button
              type="button"
              aria-pressed={active}
              onClick={() => onChange(mode)}
              className={`${sizeClass} cursor-pointer whitespace-nowrap border-0 border-b-2 bg-transparent px-0.5 font-serif font-bold tracking-[.06em] transition-colors ${
                active ? "border-red text-red" : "border-transparent text-muted hover:text-red"
              }`}
            >
              {MODE_LABELS[mode]}
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
