import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { IS_EINK_RELEASE } from "../config/appVariant";
import type { MobileDateShortcut } from "../lib/archivePdf";
import { selectionHaptic } from "../lib/haptics";
import { mobileTheme, type MobileTheme } from "../theme/tokens";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;
const MONTH_NAMES = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"] as const;
const MONTH_LABELS = ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"] as const;

type PanelMode = "date" | "month" | "year";

export function parseCompactDate(str: string): { year: number; month: number; day: number } | null {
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
  return `${String(year).padStart(4, "0")}${String(month + 1).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

function formatEditableDate(str: string): string {
  if (!parseCompactDate(str)) return "";
  return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
}

export function parseUserDateInput(value: string): string | null {
  const trimmed = value.trim();
  const compactMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  const separatedMatch = /^(\d{4})\s*(?:[-/.]|年)\s*(\d{1,2})\s*(?:[-/.]|月)\s*(\d{1,2})\s*日?$/.exec(trimmed);
  const match = compactMatch ?? separatedMatch;
  if (!match) return null;
  const normalized = `${match[1]}${match[2]!.padStart(2, "0")}${match[3]!.padStart(2, "0")}`;
  return parseCompactDate(normalized) ? normalized : null;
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

export interface NewspaperCalendarPanelProps {
  value: string; // yyyyMMdd
  defaultViewDate?: string; // yyyyMMdd
  onChange: (dateStr: string) => void;
  disabledDate?: (dateStr: string) => boolean;
  minDate?: string; // yyyyMMdd
  maxDate?: string; // yyyyMMdd
  shortcuts?: readonly MobileDateShortcut[];
  shortcutLabel?: string;
  editable?: boolean;
  unavailableLabel?: string;
  hapticsEnabled?: boolean;
  theme?: MobileTheme;
}

export function NewspaperCalendarPanel({
  value,
  defaultViewDate,
  onChange,
  disabledDate,
  minDate,
  maxDate,
  shortcuts = [],
  shortcutLabel = "快速选择",
  editable = false,
  unavailableLabel = "暂无该期",
  hapticsEnabled = false,
  theme = mobileTheme,
}: NewspaperCalendarPanelProps) {
  const parsed = parseCompactDate(value);
  const fallbackParsed = parseCompactDate(defaultViewDate ?? "");
  const initialView = parsed ?? fallbackParsed;
  const today = new Date();

  const [panelMode, setPanelMode] = useState<PanelMode>("date");
  const [viewYear, setViewYear] = useState(initialView?.year ?? today.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialView?.month ?? today.getMonth());
  const [decadeStart, setDecadeStart] = useState(getDecadeStart(initialView?.year ?? today.getFullYear()));
  const [activeShortcutValue, setActiveShortcutValue] = useState("");
  const [draftInput, setDraftInput] = useState(formatEditableDate(value));
  const [inputError, setInputError] = useState("");

  useEffect(() => {
    setDraftInput(formatEditableDate(value));
    setInputError("");
    const nextView = parseCompactDate(value) ?? parseCompactDate(defaultViewDate ?? "");
    if (!nextView) return;
    setViewYear(nextView.year);
    setViewMonth(nextView.month);
    setDecadeStart(getDecadeStart(nextView.year));
    setPanelMode("date");
  }, [defaultViewDate, value]);

  const isDateDisabled = (dateStr: string): boolean => {
    if (minDate && dateStr < minDate) return true;
    if (maxDate && dateStr > maxDate) return true;
    return Boolean(disabledDate?.(dateStr));
  };

  const isMonthFullyDisabled = (year: number, month: number): boolean => {
    const days = getDaysInMonth(year, month);
    for (let day = 1; day <= days; day += 1) {
      if (!isDateDisabled(toDateStr(year, month, day))) return false;
    }
    return true;
  };

  const isYearFullyDisabled = (year: number): boolean => {
    if (minDate && year < Number(minDate.slice(0, 4))) return true;
    if (maxDate && year > Number(maxDate.slice(0, 4))) return true;
    for (let month = 0; month < 12; month += 1) {
      if (!isMonthFullyDisabled(year, month)) return false;
    }
    return true;
  };

  function switchPanel(mode: PanelMode) {
    void selectionHaptic(hapticsEnabled);
    setPanelMode(mode);
    if (mode === "year") setDecadeStart(getDecadeStart(viewYear));
  }

  function handlePrevStep() {
    void selectionHaptic(hapticsEnabled);
    if (panelMode === "year") {
      setDecadeStart((y) => y - 10);
      return;
    }
    if (panelMode === "month") {
      setViewYear((y) => y - 1);
      return;
    }
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  }

  function handleNextStep() {
    void selectionHaptic(hapticsEnabled);
    if (panelMode === "year") {
      setDecadeStart((y) => y + 10);
      return;
    }
    if (panelMode === "month") {
      setViewYear((y) => y + 1);
      return;
    }
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  }

  function commitSelection(dateStr: string) {
    if (isDateDisabled(dateStr)) return;
    void selectionHaptic(hapticsEnabled);
    setInputError("");
    setPanelMode("date");
    onChange(dateStr);
  }

  function handleShortcutPress(shortcut: MobileDateShortcut) {
    const target = parseCompactDate(shortcut.date);
    if (!target) return;
    void selectionHaptic(hapticsEnabled);
    setInputError("");
    if (shortcut.viewOnly) {
      setViewYear(target.year);
      setViewMonth(target.month);
      setDecadeStart(getDecadeStart(target.year));
      setPanelMode("date");
      setActiveShortcutValue(shortcut.value);
      return;
    }
    commitSelection(shortcut.date);
  }

  function handleDirectSubmit() {
    const normalized = parseUserDateInput(draftInput);
    if (!normalized) {
      setInputError("请输入有效日期（如 1976-10-09 或 19761009）");
      return;
    }
    if (isDateDisabled(normalized)) {
      const target = parseCompactDate(normalized);
      if (target) {
        setViewYear(target.year);
        setViewMonth(target.month);
        setPanelMode("date");
      }
      setInputError(`${formatEditableDate(normalized)} ${unavailableLabel}`);
      return;
    }
    commitSelection(normalized);
  }

  const daysInMonth = getDaysInMonth(viewYear, viewMonth);
  const firstDay = getFirstDayOfWeek(viewYear, viewMonth);
  const todayStr = toDateStr(today.getFullYear(), today.getMonth(), today.getDate());
  const selectedStr = value && value.length === 8 ? value : "";
  const hasUnavailableDates = Array.from(
    { length: daysInMonth },
    (_, idx) => isDateDisabled(toDateStr(viewYear, viewMonth, idx + 1)),
  ).some(Boolean);

  return (
    <View style={styles.panelRoot}>
      {editable ? (
        <View style={styles.directInputWrap}>
          <View style={styles.directInputRow}>
            <TextInput
              value={draftInput}
              onChangeText={(txt) => {
                setDraftInput(txt);
                if (inputError) setInputError("");
              }}
              placeholder="输入日期，如 1976-10-09 或 19761009"
              placeholderTextColor={theme.muted}
              keyboardType="numbers-and-punctuation"
              returnKeyType="go"
              onSubmitEditing={handleDirectSubmit}
              accessibilityLabel="直接输入报刊日期"
              style={[
                styles.directInput,
                {
                  borderColor: inputError ? theme.red : theme.rule,
                  color: theme.ink,
                  backgroundColor: theme.paperSoft,
                  fontFamily: theme.serif,
                },
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="跳转到输入日期"
              onPress={handleDirectSubmit}
              style={[styles.directSubmitBtn, { borderColor: theme.red, backgroundColor: theme.red }]}
            >
              <Text style={[styles.directSubmitText, { color: theme.inverse, fontFamily: theme.sans }]}>跳转</Text>
            </Pressable>
          </View>
          {inputError ? (
            <Text accessibilityRole="alert" style={[styles.inputErrorText, { color: theme.red, fontFamily: theme.sans }]}>
              {inputError}
            </Text>
          ) : null}
        </View>
      ) : null}

      {shortcuts.length > 0 ? (
        <View style={[styles.shortcutsSection, { borderBottomColor: theme.rule }]}>
          <Text style={[styles.shortcutsHeading, { color: theme.muted, fontFamily: theme.sans }]}>{shortcutLabel}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shortcutsRow}>
            {shortcuts.map((shortcut) => {
              const disabled = !shortcut.viewOnly && isDateDisabled(shortcut.date);
              const selected = shortcut.viewOnly
                ? activeShortcutValue === shortcut.value
                : Boolean(selectedStr && selectedStr === shortcut.date);
              return (
                <Pressable
                  key={shortcut.value}
                  accessibilityRole="button"
                  accessibilityLabel={shortcut.label}
                  accessibilityState={{ selected, disabled }}
                  disabled={disabled}
                  onPress={() => handleShortcutPress(shortcut)}
                  style={[
                    styles.shortcutChip,
                    {
                      borderColor: selected ? theme.red : (theme.eInk ? theme.rule : "transparent"),
                      backgroundColor: selected ? theme.red : theme.paperSoft,
                      opacity: disabled ? 0.4 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.shortcutChipText,
                      {
                        color: selected ? theme.inverse : theme.ink,
                        fontFamily: theme.sans,
                      },
                    ]}
                  >
                    {shortcut.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.calendarBody}>
        {/* Calendar Header */}
        <View style={styles.calHeader}>
          <View style={styles.calNavCluster}>
            {panelMode === "date" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="上一年"
                hitSlop={6}
                onPress={() => {
                  void selectionHaptic(hapticsEnabled);
                  setViewYear((y) => y - 1);
                }}
                style={styles.navBtn}
              >
                <Text style={[styles.navBtnText, { color: theme.muted }]}>«</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={panelMode === "year" ? "上十年" : panelMode === "month" ? "上一年" : "上一月"}
              hitSlop={6}
              onPress={handlePrevStep}
              style={styles.navBtn}
            >
              <Text style={[styles.navBtnText, { color: theme.muted }]}>‹</Text>
            </Pressable>
          </View>

          <View style={styles.calTitleRow}>
            {panelMode === "year" ? (
              <Text style={[styles.calTitleText, { color: theme.ink, fontFamily: theme.serif }]}>
                {decadeStart} 年 — {decadeStart + 9} 年
              </Text>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${viewYear}年`}
                  onPress={() => switchPanel("year")}
                  style={[
                    styles.calTitlePill,
                    { borderColor: theme.eInk ? theme.rule : "transparent", backgroundColor: theme.paperSoft },
                  ]}
                >
                  <Text style={[styles.calTitleText, { color: theme.ink, fontFamily: theme.serif }]}>{viewYear} 年</Text>
                  <Ionicons name="caret-down" size={10} color={theme.red} />
                </Pressable>
                {panelMode === "date" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={MONTH_NAMES[viewMonth]}
                    onPress={() => switchPanel("month")}
                    style={[
                      styles.calTitlePill,
                      { borderColor: theme.eInk ? theme.rule : "transparent", backgroundColor: theme.paperSoft },
                    ]}
                  >
                    <Text style={[styles.calTitleText, { color: theme.ink, fontFamily: theme.serif }]}>
                      {MONTH_NAMES[viewMonth]}
                    </Text>
                    <Ionicons name="caret-down" size={10} color={theme.red} />
                  </Pressable>
                ) : null}
              </>
            )}
          </View>

          <View style={styles.calNavCluster}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={panelMode === "year" ? "下十年" : panelMode === "month" ? "下一年" : "下一月"}
              hitSlop={6}
              onPress={handleNextStep}
              style={styles.navBtn}
            >
              <Text style={[styles.navBtnText, { color: theme.muted }]}>›</Text>
            </Pressable>
            {panelMode === "date" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="下一年"
                hitSlop={6}
                onPress={() => {
                  void selectionHaptic(hapticsEnabled);
                  setViewYear((y) => y + 1);
                }}
                style={styles.navBtn}
              >
                <Text style={[styles.navBtnText, { color: theme.muted }]}>»</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Date Grid */}
        {panelMode === "date" ? (
          <>
            <View style={styles.weekdayRow}>
              {WEEKDAYS.map((weekday) => (
                <View key={weekday} style={styles.dayCellWrap}>
                  <Text style={[styles.weekdayText, { color: theme.muted, fontFamily: theme.sans }]}>{weekday}</Text>
                </View>
              ))}
            </View>
            <View style={styles.daysGrid}>
              {Array.from({ length: firstDay }, (_, idx) => (
                <View key={`empty-${idx}`} style={styles.dayCellWrap} />
              ))}
              {Array.from({ length: daysInMonth }, (_, idx) => idx + 1).map((day) => {
                const dateStr = toDateStr(viewYear, viewMonth, day);
                const isSelected = dateStr === selectedStr;
                const isToday = dateStr === todayStr;
                const disabled = isDateDisabled(dateStr);
                return (
                  <Pressable
                    key={day}
                    accessibilityRole="button"
                    accessibilityLabel={disabled ? `${day}日，${unavailableLabel}` : `${day}`}
                    accessibilityState={{ selected: isSelected, disabled }}
                    disabled={disabled}
                    onPress={() => commitSelection(dateStr)}
                    style={styles.dayCellWrap}
                  >
                    <View
                      style={[
                        styles.dayBadge,
                        disabled && styles.unavailableBadge,
                        isSelected && !disabled && { backgroundColor: theme.red, borderColor: theme.red },
                      ]}
                    >
                      <Text
                        style={[
                          styles.dayText,
                          {
                            fontFamily: theme.sans,
                            color: disabled
                              ? theme.muted
                              : isSelected
                                ? theme.inverse
                                : isToday
                                  ? theme.red
                                  : theme.ink,
                          },
                          disabled && styles.unavailableText,
                        ]}
                      >
                        {day}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {hasUnavailableDates ? (
              <View style={[styles.legendRow, { borderTopColor: theme.rule }]}>
                <View style={[styles.legendSample, styles.unavailableBadge]}>
                  <Text style={[styles.legendSampleText, { color: theme.muted }, styles.unavailableText]}>17</Text>
                </View>
                <Text style={[styles.legendLabel, { color: theme.muted, fontFamily: theme.sans }]}>
                  标记日期：{unavailableLabel}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}

        {/* Month Grid */}
        {panelMode === "month" ? (
          <View style={styles.quadGrid}>
            {MONTH_LABELS.map((label, month) => {
              const disabled = isMonthFullyDisabled(viewYear, month);
              const selected = month === viewMonth;
              return (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityLabel={disabled ? `${label}，${unavailableLabel}` : label}
                  accessibilityState={{ selected, disabled }}
                  disabled={disabled}
                  onPress={() => {
                    void selectionHaptic(hapticsEnabled);
                    setViewMonth(month);
                    setPanelMode("date");
                  }}
                  style={styles.quadCellWrap}
                >
                  <View
                    style={[
                      styles.quadBadge,
                      disabled && styles.unavailableBadge,
                      selected && !disabled && { backgroundColor: theme.red, borderColor: theme.red },
                    ]}
                  >
                    <Text
                      style={[
                        styles.quadText,
                        {
                          fontFamily: theme.serif,
                          color: disabled ? theme.muted : selected ? theme.inverse : theme.ink,
                        },
                        disabled && styles.unavailableText,
                      ]}
                    >
                      {label}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* Year Decade Grid */}
        {panelMode === "year" ? (
          <View style={styles.quadGrid}>
            {Array.from({ length: 12 }, (_, idx) => decadeStart - 1 + idx).map((year) => {
              const isOuter = year < decadeStart || year > decadeStart + 9;
              const disabled = isYearFullyDisabled(year);
              const selected = year === viewYear;
              return (
                <Pressable
                  key={year}
                  accessibilityRole="button"
                  accessibilityLabel={disabled ? `${year}年，${unavailableLabel}` : `${year}`}
                  accessibilityState={{ selected, disabled }}
                  disabled={disabled}
                  onPress={() => {
                    void selectionHaptic(hapticsEnabled);
                    setViewYear(year);
                    setPanelMode("month");
                  }}
                  style={styles.quadCellWrap}
                >
                  <View
                    style={[
                      styles.quadBadge,
                      disabled && styles.unavailableBadge,
                      selected && !disabled && { backgroundColor: theme.red, borderColor: theme.red },
                    ]}
                  >
                    <Text
                      style={[
                        styles.quadText,
                        {
                          fontFamily: theme.serif,
                          color: disabled
                            ? theme.muted
                            : selected
                              ? theme.inverse
                              : isOuter
                                ? theme.muted
                                : theme.ink,
                          opacity: isOuter && !selected && !disabled ? 0.55 : 1,
                        },
                        disabled && styles.unavailableText,
                      ]}
                    >
                      {year}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function NewspaperDatePickerModal({
  visible,
  title = "选择报刊日期",
  value,
  onSelectDate,
  onClose,
  disabledDate,
  minDate,
  maxDate,
  shortcuts,
  unavailableLabel = "暂无该期",
  hapticsEnabled = false,
  theme = mobileTheme,
}: {
  visible: boolean;
  title?: string;
  value: string;
  onSelectDate: (dateStr: string) => void;
  onClose: () => void;
  disabledDate?: (dateStr: string) => boolean;
  minDate?: string;
  maxDate?: string;
  shortcuts?: readonly MobileDateShortcut[];
  unavailableLabel?: string;
  hapticsEnabled?: boolean;
  theme?: MobileTheme;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType={IS_EINK_RELEASE ? "none" : "fade"}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.modalRoot}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭日期选择"
          onPress={onClose}
          style={styles.modalBackdrop}
        />
        <SafeAreaView
          edges={["bottom"]}
          style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.rule }]}
        >
          <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
            <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭" hitSlop={8} onPress={onClose}>
              <Ionicons name="close" size={22} color={theme.ink} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" bounces={false}>
            <NewspaperCalendarPanel
              value={value}
              onChange={(picked) => {
                onSelectDate(picked);
                onClose();
              }}
              disabledDate={disabledDate}
              minDate={minDate}
              maxDate={maxDate}
              shortcuts={shortcuts}
              editable
              unavailableLabel={unavailableLabel}
              hapticsEnabled={hapticsEnabled}
              theme={theme}
            />
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.28)" },
  modalBackdrop: { ...StyleSheet.absoluteFillObject },
  sheet: { width: "100%", maxHeight: "86%", borderTopWidth: 1 },
  sheetHeader: {
    height: 50,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sheetTitle: { fontSize: 16, fontWeight: "900" },
  panelRoot: { width: "100%" },
  directInputWrap: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  directInputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  directInput: {
    flex: 1,
    height: 38,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 0,
    textAlignVertical: "center",
    includeFontPadding: false,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  directSubmitBtn: {
    height: 38,
    paddingHorizontal: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  directSubmitText: { fontSize: 12, fontWeight: "900" },
  inputErrorText: { marginTop: 6, fontSize: 11, fontWeight: "700" },
  shortcutsSection: {
    paddingTop: 10,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  shortcutsHeading: {
    paddingHorizontal: 16,
    marginBottom: 8,
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1,
  },
  shortcutsRow: { paddingHorizontal: 16, gap: 6 },
  shortcutChip: {
    height: 30,
    paddingHorizontal: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  shortcutChipText: { fontSize: 11, fontWeight: "800" },
  calendarBody: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 16 },
  calHeader: {
    height: 38,
    marginBottom: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  calNavCluster: { flexDirection: "row", alignItems: "center", minWidth: 64 },
  navBtn: { width: 32, height: 34, alignItems: "center", justifyContent: "center" },
  navBtnText: { fontSize: 19, fontWeight: "700", lineHeight: 22 },
  calTitleRow: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  calTitlePill: {
    height: 30,
    paddingHorizontal: 9,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  calTitleText: { fontSize: 14, fontWeight: "900" },
  weekdayRow: { flexDirection: "row", marginBottom: 4 },
  daysGrid: { flexDirection: "row", flexWrap: "wrap" },
  dayCellWrap: { width: "14.2857%", height: 38, alignItems: "center", justifyContent: "center" },
  weekdayText: { fontSize: 11, fontWeight: "800" },
  dayBadge: { width: 32, height: 32, borderWidth: 1, borderColor: "transparent", alignItems: "center", justifyContent: "center" },
  dayText: { fontSize: 12, fontWeight: "800" },
  unavailableBadge: {
    borderColor: "rgba(139,26,26,0.4)",
    backgroundColor: "rgba(139,26,26,0.08)",
  },
  unavailableText: {
    textDecorationLine: "line-through",
  },
  legendRow: {
    marginTop: 10,
    paddingTop: 10,
    paddingHorizontal: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  legendSample: { width: 22, height: 22, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  legendSampleText: { fontSize: 10, fontWeight: "800" },
  legendLabel: { fontSize: 11, fontWeight: "700" },
  quadGrid: { flexDirection: "row", flexWrap: "wrap", paddingVertical: 6 },
  quadCellWrap: { width: "25%", height: 48, alignItems: "center", justifyContent: "center" },
  quadBadge: {
    minWidth: 62,
    height: 34,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  quadText: { fontSize: 13, fontWeight: "800" },
});
