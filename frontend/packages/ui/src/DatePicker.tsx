import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface DatePickerShortcut {
  value: string;
  label: string;
  date: string; // yyyyMMdd
  title?: string;
  /** Jump the calendar view to `date` without closing or committing immediately. */
  viewOnly?: boolean;
}

interface DatePickerProps {
  value: string; // yyyyMMdd
  onChange: (date: string) => void;
  disabledDate?: (dateStr: string) => boolean;
  defaultViewDate?: string; // yyyyMMdd fallback when value is empty
  shortcuts?: readonly DatePickerShortcut[];
  shortcutLabel?: string;
  commitOnBlur?: boolean;
  size?: "sm" | "md";
  placeholder?: string;
  format?: string;
  className?: string;
  editable?: boolean;
  ariaLabel?: string;
  unavailableLabel?: string;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const MONTH_NAMES = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
const MONTH_LABELS = ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"];
const UNAVAILABLE_OPTION_CLASSES = "border border-red/40 bg-red/10 text-muted line-through decoration-2 decoration-red";

type PanelMode = "date" | "month" | "year";

function parseDate(str: string): { year: number; month: number; day: number } | null {
  if (!str || str.length !== 8) return null;
  const year = Number(str.slice(0, 4));
  const month = Number(str.slice(4, 6));
  const day = Number(str.slice(6, 8));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;

  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }

  return { year, month: month - 1, day };
}

function toDateStr(year: number, month: number, day: number): string {
  return `${year}${String(month + 1).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

function formatDisplay(str: string): string {
  if (!str || str.length !== 8) return "";
  return `${str.slice(0, 4)}年${str.slice(4, 6)}月${str.slice(6, 8)}日`;
}

function formatEditableDate(str: string): string {
  if (!parseDate(str)) return "";
  return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
}

function parseEditableDate(value: string): string | null {
  const trimmed = value.trim();
  const compactMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  const separatedMatch = /^(\d{4})\s*(?:[-/.]|年)\s*(\d{1,2})\s*(?:[-/.]|月)\s*(\d{1,2})\s*日?$/.exec(trimmed);
  const match = compactMatch ?? separatedMatch;
  if (!match) return null;

  const normalized = `${match[1]}${match[2]!.padStart(2, "0")}${match[3]!.padStart(2, "0")}`;
  return parseDate(normalized) ? normalized : null;
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfWeek(year: number, month: number): number {
  const day = new Date(year, month, 1).getDay();
  return day === 0 ? 6 : day - 1;
}

function getDecadeStart(year: number): number {
  return Math.floor(year / 10) * 10;
}

export function DatePicker({
  value,
  onChange,
  disabledDate,
  defaultViewDate,
  shortcuts = [],
  shortcutLabel = "快速选择",
  commitOnBlur = true,
  size = "sm",
  placeholder = "YYYY-MM-DD",
  className = "",
  editable = false,
  ariaLabel = "日期",
  unavailableLabel = "暂不可选",
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [draftValue, setDraftValue] = useState(formatEditableDate(value));
  const [inputError, setInputError] = useState(false);
  const [activeShortcutValue, setActiveShortcutValue] = useState("");
  const parsed = parseDate(value);
  const fallbackParsed = parseDate(defaultViewDate ?? "");
  const initialView = parsed ?? fallbackParsed;
  const today = new Date();
  const [panelMode, setPanelMode] = useState<PanelMode>("date");
  const [viewYear, setViewYear] = useState(initialView?.year ?? today.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialView?.month ?? today.getMonth());
  const [decadeStart, setDecadeStart] = useState(getDecadeStart(initialView?.year ?? today.getFullYear()));
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pendingChangeTimer = useRef<number | null>(null);
  const inputErrorId = useId();
  const hasShortcuts = shortcuts.length > 0;

  useLayoutEffect(() => {
    if (!open) return;

    const positionPanel = () => {
      const trigger = ref.current;
      const panel = panelRef.current;
      if (!trigger || !panel) return;

      const triggerRect = trigger.getBoundingClientRect();
      if (triggerRect.bottom > 0) {
        panel.style.setProperty("--date-panel-top", `${Math.max(12, Math.round(triggerRect.bottom + 4))}px`);
      }
      if (!hasShortcuts) return;

      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const gutter = 12;
      panel.style.maxWidth = `${Math.max(0, viewportWidth - gutter * 2)}px`;
      const triggerLeft = triggerRect.left;
      const panelWidth = panel.getBoundingClientRect().width;
      const left = Math.max(gutter, Math.min(triggerLeft, viewportWidth - panelWidth - gutter));
      panel.style.setProperty("--date-panel-offset", `${left - triggerLeft}px`);
    };

    positionPanel();
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, true);
    };
  }, [hasShortcuts, open]);

  useEffect(() => {
    if (!open) {
      setActiveShortcutValue("");
      return;
    }
    const handler = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("touchstart", handler);
    document.addEventListener("keydown", keyHandler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("touchstart", handler);
      document.removeEventListener("keydown", keyHandler);
    };
  }, [open]);

  useEffect(() => {
    setDraftValue(formatEditableDate(value));
    setInputError(false);
    const nextView = parsed ?? fallbackParsed;
    if (!nextView) return;
    setViewYear(nextView.year);
    setViewMonth(nextView.month);
    setDecadeStart(getDecadeStart(nextView.year));
  }, [value, defaultViewDate]);

  useEffect(() => {
    return () => {
      if (pendingChangeTimer.current) {
        window.clearTimeout(pendingChangeTimer.current);
      }
    };
  }, []);

  const switchPanel = (mode: PanelMode) => {
    setPanelMode(mode);
    if (mode === "year") setDecadeStart(getDecadeStart(viewYear));
  };

  const prevMonth = () => {
    if (panelMode === "year") {
      setDecadeStart((year) => year - 10);
      return;
    }
    if (panelMode === "month") {
      setViewYear((year) => year - 1);
      return;
    }
    if (viewMonth === 0) {
      setViewYear((year) => year - 1);
      setViewMonth(11);
    } else {
      setViewMonth((month) => month - 1);
    }
  };

  const nextMonth = () => {
    if (panelMode === "year") {
      setDecadeStart((year) => year + 10);
      return;
    }
    if (panelMode === "month") {
      setViewYear((year) => year + 1);
      return;
    }
    if (viewMonth === 11) {
      setViewYear((year) => year + 1);
      setViewMonth(0);
    } else {
      setViewMonth((month) => month + 1);
    }
  };

  const prevYear = () => setViewYear((year) => year - 1);
  const nextYear = () => setViewYear((year) => year + 1);

  const commitDateSelection = (dateStr: string) => {
    if (disabledDate?.(dateStr)) return;
    setOpen(false);
    setPanelMode("date");

    pendingChangeTimer.current = window.setTimeout(() => {
      pendingChangeTimer.current = null;
      onChange(dateStr);
    }, 0);
  };

  const handleDayClick = (day: number) => {
    commitDateSelection(toDateStr(viewYear, viewMonth, day));
  };

  const handleShortcutClick = (shortcut: DatePickerShortcut) => {
    const target = parseDate(shortcut.date);
    if (!target) return;
    if (shortcut.viewOnly) {
      setViewYear(target.year);
      setViewMonth(target.month);
      setDecadeStart(getDecadeStart(target.year));
      setPanelMode("date");
      setActiveShortcutValue(shortcut.value);
      return;
    }
    commitDateSelection(shortcut.date);
  };

  const commitEditableValue = () => {
    const trimmed = draftValue.trim();
    if (!trimmed) {
      setInputError(false);
      if (value) onChange("");
      return;
    }

    const nextValue = parseEditableDate(trimmed);
    if (!nextValue || disabledDate?.(nextValue)) {
      setInputError(true);
      return;
    }

    setDraftValue(formatEditableDate(nextValue));
    setInputError(false);
    if (nextValue !== value) onChange(nextValue);
  };

  const isMonthFullyDisabled = (year: number, month: number) => {
    if (!disabledDate) return false;
    return Array.from({ length: getDaysInMonth(year, month) }, (_, index) => index + 1)
      .every((day) => disabledDate(toDateStr(year, month, day)));
  };

  const isYearFullyDisabled = (year: number) => {
    if (!disabledDate) return false;
    return Array.from({ length: 12 }, (_, month) => month)
      .every((month) => isMonthFullyDisabled(year, month));
  };

  const handleYearClick = (year: number) => {
    if (isYearFullyDisabled(year)) return;
    setViewYear(year);
    setPanelMode("month");
  };

  const handleMonthClick = (month: number) => {
    if (isMonthFullyDisabled(viewYear, month)) return;
    setViewMonth(month);
    setPanelMode("date");
  };

  const daysInMonth = getDaysInMonth(viewYear, viewMonth);
  const firstDay = getFirstDayOfWeek(viewYear, viewMonth);
  const todayStr = toDateStr(today.getFullYear(), today.getMonth(), today.getDate());
  const selectedStr = value && value.length === 8 ? value : "";
  const hasUnavailableDates = Boolean(disabledDate) && Array.from(
    { length: daysInMonth },
    (_, index) => disabledDate?.(toDateStr(viewYear, viewMonth, index + 1)),
  ).some(Boolean);

  const mdHeightStyle = size === "md" ? { height: 38 } : undefined;

  return (
    <div ref={ref} className={`relative inline-block ${className}`}>
      {editable ? (
        <div
          style={mdHeightStyle}
          className={`flex h-8 w-[152px] border bg-paper transition-colors ${inputError ? "border-red" : "border-rule focus-within:border-red"}`}
        >
          <input
            type="text"
            inputMode="numeric"
            aria-label={ariaLabel}
            aria-invalid={inputError}
            aria-describedby={inputError ? inputErrorId : undefined}
            placeholder={placeholder}
            value={draftValue}
            onChange={(event) => {
              setDraftValue(event.target.value);
              setInputError(false);
            }}
            onBlur={commitOnBlur ? commitEditableValue : undefined}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitEditableValue();
              }
              if (event.key === "Escape") {
                setDraftValue(formatEditableDate(value));
                setInputError(false);
                event.currentTarget.blur();
              }
            }}
            className="min-w-0 flex-1 border-0 bg-transparent px-2.5 font-serif text-xs text-ink outline-none focus:border-0 focus:shadow-none"
          />
          <button
            type="button"
            aria-label={`${ariaLabel}：打开日历`}
            aria-expanded={open}
            className="flex h-full w-9 shrink-0 items-center justify-center border-0 border-l border-rule bg-paper text-muted transition-colors hover:text-red"
            onClick={() => {
              setInputError(false);
              setOpen((current) => !current);
              setPanelMode("date");
            }}
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M2.5 4.5h11v9h-11zM5 2.5v4m6-4v4M2.5 7h11" />
            </svg>
          </button>
        </div>
      ) : (
        <button
          type="button"
          style={mdHeightStyle}
          aria-label={ariaLabel === "日期" ? undefined : ariaLabel}
          className="h-8 w-full min-w-[116px] whitespace-nowrap px-2 text-xs border border-rule bg-soft/60 text-ink font-serif cursor-pointer hover:border-red transition-colors sm:w-auto sm:px-3 sm:text-sm"
          onClick={() => {
            setOpen((current) => !current);
            setPanelMode("date");
          }}
        >
          {value ? formatDisplay(value) : "选择日期"}
        </button>
      )}

      {editable && inputError ? (
        <span id={inputErrorId} role="alert" className="absolute left-0 top-full z-[95] mt-1 whitespace-nowrap border border-red bg-paper px-2 py-1 text-[11px] font-bold text-red">
          请输入有效日期
        </span>
      ) : null}

      {open && (
        <div
          ref={panelRef}
          className={hasShortcuts
            ? "fixed left-3 right-3 top-[var(--date-panel-top,96px)] z-[80] max-h-[calc(100vh-var(--date-panel-top,96px)-12px)] overflow-y-auto border border-rule bg-paper shadow-[6px_6px_0_rgba(139,26,26,.12)] sm:absolute sm:left-[var(--date-panel-offset,0px)] sm:right-auto sm:top-full sm:mt-1 sm:max-h-none sm:w-[504px] sm:overflow-visible"
            : "fixed left-3 right-3 top-[var(--date-panel-top,96px)] z-[80] max-h-[calc(100vh-var(--date-panel-top,96px)-12px)] overflow-y-auto border border-rule bg-paper p-3 shadow-[4px_4px_0_rgba(139,26,26,.12)] sm:absolute sm:left-0 sm:right-auto sm:top-full sm:mt-1 sm:max-h-none sm:w-[320px] sm:overflow-visible"}
        >
          <div className={hasShortcuts ? "flex flex-col sm:flex-row" : undefined}>
            {hasShortcuts ? (
              <div className="border-b border-rule p-3 sm:w-[184px] sm:shrink-0 sm:border-b-0 sm:border-r">
                <p className="mb-2 text-[11px] font-bold tracking-[.16em] text-muted">{shortcutLabel}</p>
                <div className="flex flex-wrap gap-1.5 sm:block sm:space-y-1">
                  {shortcuts.map((shortcut) => {
                    const isDisabled = !shortcut.viewOnly && Boolean(disabledDate?.(shortcut.date));
                    const selected = shortcut.viewOnly
                      ? activeShortcutValue === shortcut.value
                      : Boolean(selectedStr && selectedStr === shortcut.date);
                    return (
                      <button
                        key={shortcut.value}
                        type="button"
                        disabled={isDisabled}
                        aria-pressed={selected}
                        title={shortcut.title ?? formatEditableDate(shortcut.date)}
                        onClick={() => handleShortcutClick(shortcut)}
                        className={`border px-2.5 py-1.5 text-left text-xs font-bold transition-colors sm:block sm:w-full ${
                          selected
                            ? "border-red bg-red text-paper"
                            : isDisabled
                              ? "cursor-not-allowed border-transparent bg-paper text-muted opacity-40"
                              : "border-transparent bg-paper text-ink hover:border-red hover:text-red"
                        }`}
                      >
                        {shortcut.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className={hasShortcuts ? "min-w-0 flex-1 p-3" : undefined}>
              <div className="relative mb-3 flex h-8 items-center justify-between">
                {panelMode === "date" ? (
                  <button type="button" className="h-8 w-8 text-[15px] leading-none text-muted transition-colors hover:text-red" onClick={prevYear} aria-label="上一年">
                    &#171;
                  </button>
                ) : null}
                <button type="button" className="h-8 w-8 text-[15px] leading-none text-muted transition-colors hover:text-red" onClick={prevMonth} aria-label={panelMode === "year" ? "上十年" : panelMode === "month" ? "上一年" : "上一月"}>
                  &#8249;
                </button>

                <div className="flex flex-1 items-center justify-center gap-1 text-sm font-bold text-ink tracking-wide">
                  {panelMode === "year" ? (
                    <span>{decadeStart} 年 - {decadeStart + 9} 年</span>
                  ) : (
                    <>
                      <button type="button" className="px-1 transition-colors hover:text-red" onClick={() => switchPanel("year")}>
                        {viewYear} 年
                      </button>
                      {panelMode === "date" ? (
                        <button type="button" className="px-1 transition-colors hover:text-red" onClick={() => switchPanel("month")}>
                          {MONTH_NAMES[viewMonth]}
                        </button>
                      ) : null}
                    </>
                  )}
                </div>

                <button type="button" className="h-8 w-8 text-[15px] leading-none text-muted transition-colors hover:text-red" onClick={nextMonth} aria-label={panelMode === "year" ? "下十年" : panelMode === "month" ? "下一年" : "下一月"}>
                  &#8250;
                </button>
                {panelMode === "date" ? (
                  <button type="button" className="h-8 w-8 text-[15px] leading-none text-muted transition-colors hover:text-red" onClick={nextYear} aria-label="下一年">
                    &#187;
                  </button>
                ) : null}
              </div>

              {panelMode === "date" ? (
                <>
                  <div className="grid grid-cols-7 mb-1">
                    {WEEKDAYS.map((weekday) => (
                      <div key={weekday} className="text-center text-xs font-bold text-muted py-1">
                        {weekday}
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-7">
                    {Array.from({ length: firstDay }, (_, index) => (
                      <div key={`empty-${index}`} className="h-9" />
                    ))}
                    {Array.from({ length: daysInMonth }, (_, index) => index + 1).map((day) => {
                      const dateStr = toDateStr(viewYear, viewMonth, day);
                      const isSelected = dateStr === selectedStr;
                      const isToday = dateStr === todayStr;
                      const isDisabled = disabledDate?.(dateStr);

                      return (
                        <button
                          key={day}
                          type="button"
                          disabled={isDisabled}
                          aria-label={isDisabled ? `${day}日，${unavailableLabel}` : undefined}
                          title={isDisabled ? unavailableLabel : undefined}
                          className={`flex h-9 w-full items-center justify-center border-0 bg-transparent text-xs font-bold transition-colors ${isDisabled ? "cursor-not-allowed" : "cursor-pointer"}`}
                          onClick={() => handleDayClick(day)}
                        >
                          <span
                            className={`flex h-7 w-7 items-center justify-center rounded-[2px] transition-colors
                              ${isDisabled ? UNAVAILABLE_OPTION_CLASSES : isSelected ? "bg-red text-cream" : isToday ? "text-red" : "text-ink hover:bg-red/10 hover:text-red"}
                            `}
                          >
                            {day}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {hasUnavailableDates ? (
                    <div className="mt-2 flex items-center gap-1.5 border-t border-rule pt-2 text-[11px] leading-none text-muted">
                      <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center border border-red/40 bg-red/10 font-bold line-through decoration-2 decoration-red">17</span>
                      <span>标记日期：{unavailableLabel}</span>
                    </div>
                  ) : null}
                </>
              ) : null}

              {panelMode === "month" ? (
                <div className="grid grid-cols-4 gap-y-3 py-2">
                  {MONTH_LABELS.map((label, month) => {
                    const isDisabled = isMonthFullyDisabled(viewYear, month);
                    return (
                      <button
                        key={label}
                        type="button"
                        disabled={isDisabled}
                        aria-label={isDisabled ? `${label}，${unavailableLabel}` : undefined}
                        title={isDisabled ? unavailableLabel : undefined}
                        className={`flex h-10 items-center justify-center text-sm font-bold transition-colors ${isDisabled ? "cursor-not-allowed" : "cursor-pointer"}`}
                        onClick={() => handleMonthClick(month)}
                      >
                        <span className={`flex h-8 min-w-[48px] items-center justify-center rounded-[2px] px-2 transition-colors ${isDisabled ? UNAVAILABLE_OPTION_CLASSES : month === viewMonth ? "bg-red text-cream" : "text-ink hover:bg-red/10 hover:text-red"}`}>
                          {label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {panelMode === "year" ? (
                <div className="grid grid-cols-4 gap-y-3 py-2">
                  {Array.from({ length: 12 }, (_, index) => decadeStart - 1 + index).map((year) => {
                    const isOuter = year < decadeStart || year > decadeStart + 9;
                    const isDisabled = isYearFullyDisabled(year);
                    return (
                      <button
                        key={year}
                        type="button"
                        disabled={isDisabled}
                        aria-label={isDisabled ? `${year}年，${unavailableLabel}` : undefined}
                        title={isDisabled ? unavailableLabel : undefined}
                        className={`flex h-10 items-center justify-center text-sm font-bold transition-colors ${isDisabled ? "cursor-not-allowed" : "cursor-pointer"}`}
                        onClick={() => handleYearClick(year)}
                      >
                        <span
                          className={`flex h-8 min-w-[52px] items-center justify-center rounded-[2px] px-2 transition-colors
                            ${isDisabled ? UNAVAILABLE_OPTION_CLASSES : year === viewYear ? "bg-red text-cream" : isOuter ? "text-rule opacity-60 hover:bg-red/10 hover:text-red hover:opacity-100" : "text-ink hover:bg-red/10 hover:text-red"}
                          `}
                        >
                          {year}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Year picker for magazines
interface YearPickerProps {
  value: string; // yyyy
  onChange: (year: string) => void;
  disabledYear?: (year: string) => boolean;
  min?: number;
  max?: number;
  className?: string;
}

export function YearPicker({ value, onChange, disabledYear, min = 1930, max = 2030, className = "" }: YearPickerProps) {
  const [open, setOpen] = useState(false);
  const currentYear = Number(value) || max;
  const [decadeStart, setDecadeStart] = useState(getDecadeStart(currentYear));
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const positionPanel = () => {
      const trigger = ref.current;
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      const triggerRect = trigger.getBoundingClientRect();
      if (triggerRect.bottom > 0) {
        panel.style.setProperty("--date-panel-top", `${Math.max(12, Math.round(triggerRect.bottom + 4))}px`);
      }
    };
    positionPanel();
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  useEffect(() => {
    if (value) setDecadeStart(getDecadeStart(Number(value)));
  }, [value]);

  const canGoPrevious = decadeStart > getDecadeStart(min);
  const canGoNext = decadeStart < getDecadeStart(max);

  return (
    <div ref={ref} className={`relative inline-block ${className}`}>
      <button
        type="button"
        className="h-8 w-full min-w-[76px] whitespace-nowrap px-2 text-xs border border-rule bg-soft/60 text-ink font-serif cursor-pointer hover:border-red transition-colors sm:w-auto sm:px-3 sm:text-sm"
        onClick={() => setOpen(!open)}
      >
        {value ? `${value}年` : "选择年份"}
      </button>

      {open && (
        <div ref={panelRef} className="fixed left-3 right-3 top-[var(--date-panel-top,96px)] z-[80] border border-rule bg-paper p-3 shadow-[4px_4px_0_rgba(139,26,26,.12)] sm:absolute sm:left-0 sm:right-auto sm:top-full sm:mt-1 sm:w-[280px]">
          <div className="mb-3 flex h-8 items-center justify-between">
            <button
              type="button"
              disabled={!canGoPrevious}
              className="h-8 w-8 text-[15px] leading-none text-muted transition-colors hover:text-red disabled:cursor-not-allowed disabled:opacity-30"
              onClick={() => setDecadeStart((year) => Math.max(getDecadeStart(min), year - 10))}
              aria-label="上十年"
            >
              &#8249;
            </button>
            <span className="text-sm font-bold text-ink tracking-wide">
              {decadeStart} 年 - {decadeStart + 9} 年
            </span>
            <button
              type="button"
              disabled={!canGoNext}
              className="h-8 w-8 text-[15px] leading-none text-muted transition-colors hover:text-red disabled:cursor-not-allowed disabled:opacity-30"
              onClick={() => setDecadeStart((year) => Math.min(getDecadeStart(max), year + 10))}
              aria-label="下十年"
            >
              &#8250;
            </button>
          </div>
          <div className="grid grid-cols-4 gap-y-3 py-2">
            {Array.from({ length: 12 }, (_, index) => decadeStart - 1 + index).map((year) => {
              const isOuter = year < decadeStart || year > decadeStart + 9;
              const isDisabled = year < min || year > max || Boolean(disabledYear?.(String(year)));
              return (
                <button
                  key={year}
                  type="button"
                  disabled={isDisabled}
                  className="flex h-10 items-center justify-center text-sm font-bold transition-colors disabled:cursor-not-allowed"
                  onClick={() => { onChange(String(year)); setOpen(false); }}
                >
                  <span
                    className={`flex h-8 min-w-[52px] items-center justify-center rounded-[2px] px-2 transition-colors
                      ${String(year) === value ? "bg-red text-cream" : isDisabled ? "text-rule opacity-30" : isOuter ? "text-rule opacity-60 hover:bg-red/10 hover:text-red hover:opacity-100" : "text-ink hover:bg-red/10 hover:text-red"}
                    `}
                  >
                    {year}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
