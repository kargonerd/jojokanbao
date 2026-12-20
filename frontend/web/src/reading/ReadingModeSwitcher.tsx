import type { JojoItemReadingMode } from "@jojo/content";

const MODE_LABELS: Record<JojoItemReadingMode, string> = {
  ebook: "电子书",
  pdf: "版面 PDF",
  text: "文本阅读",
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
  const heightClass = size === "sm" ? "h-7 px-2 text-[11px]" : "h-8 px-2.5 text-xs";
  return (
    <div
      className="flex shrink-0 items-center border border-rule-dark bg-paper"
      role="group"
      aria-label="阅读模式"
    >
      {modes.map((mode, index) => {
        const active = activeMode === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(mode)}
            className={`${heightClass} font-bold transition-colors ${
              index > 0 ? "border-l border-rule-dark" : ""
            } ${active ? "bg-red text-paper" : "text-ink hover:text-red"}`}
          >
            {MODE_LABELS[mode]}
          </button>
        );
      })}
    </div>
  );
}
