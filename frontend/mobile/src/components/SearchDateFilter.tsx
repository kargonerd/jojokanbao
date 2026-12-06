import {
  ARCHIVE_EARLIEST_ISSUE_ID,
  SEARCH_PERIOD_PRESETS,
  dateToIssueId,
  getLatestRmrbAvailableDate,
  issueIdToDate,
  toSearchApiDate,
} from "@jojo/content";
import { Ionicons } from "@expo/vector-icons";
import DateTimePicker, { type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { selectionHaptic } from "../lib/haptics";
import { mobileTheme, type MobileTheme } from "../theme/tokens";

// Issue ids (`YYYYMMDD`) match the archive's own identifiers, so the selected
// range can be reused for reader navigation and converted only at request time.
export interface SearchDateRange {
  startDate: string;
  endDate: string;
}

export const EMPTY_SEARCH_DATE_RANGE: SearchDateRange = { startDate: "", endDate: "" };

type PickerTarget = "start" | "end";

function rangeLabel(value: SearchDateRange): string {
  if (!value.startDate || !value.endDate) return "全部时间";
  return `${toSearchApiDate(value.startDate)} 至 ${toSearchApiDate(value.endDate)}`;
}

export function SearchDateFilter({
  value,
  onChange,
  hapticsEnabled,
  theme = mobileTheme,
}: {
  value: SearchDateRange;
  onChange: (value: SearchDateRange) => void;
  hapticsEnabled: boolean;
  theme?: MobileTheme;
}) {
  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState(value.startDate);
  const [draftEnd, setDraftEnd] = useState(value.endDate);
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null);
  const latestIssueId = getLatestRmrbAvailableDate();
  const minDate = issueIdToDate(ARCHIVE_EARLIEST_ISSUE_ID);
  const maxDate = issueIdToDate(latestIssueId);
  const hasValue = Boolean(value.startDate && value.endDate);

  const invalidRange = Boolean(draftStart && draftEnd && draftStart > draftEnd);
  const canApply = Boolean(draftStart && draftEnd && draftStart <= draftEnd);

  function openSheet() {
    void selectionHaptic(hapticsEnabled);
    setDraftStart(value.startDate);
    setDraftEnd(value.endDate);
    setPickerTarget(null);
    setOpen(true);
  }

  function closeSheet() {
    setPickerTarget(null);
    setOpen(false);
  }

  function applyRange(next: SearchDateRange) {
    void selectionHaptic(hapticsEnabled);
    onChange(next);
    closeSheet();
  }

  function handlePicked(event: DateTimePickerEvent, date?: Date) {
    const target = pickerTarget;
    // Android reports the dialog result once; iOS keeps the inline picker open
    // until the reader taps 完成.
    if (Platform.OS !== "ios") setPickerTarget(null);
    if (event.type === "dismissed" || !date || !target) return;
    const issueId = dateToIssueId(date);
    if (target === "start") setDraftStart(issueId);
    else setDraftEnd(issueId);
  }

  const pickerIssueId = pickerTarget === "start" ? draftStart : draftEnd;
  const pickerValue = pickerIssueId ? issueIdToDate(pickerIssueId) : pickerTarget === "start" ? minDate : maxDate;

  return (
    <>
      <View style={[styles.trigger, { borderColor: theme.ruleDark, backgroundColor: theme.paper }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`时间筛选：${rangeLabel(value)}`}
          onPress={openSheet}
          style={styles.triggerMain}
        >
          <Ionicons name="calendar-outline" size={17} color={theme.muted} />
          <Text numberOfLines={1} style={[styles.triggerText, { color: hasValue ? theme.ink : theme.muted, fontFamily: theme.serif }]}>
            {rangeLabel(value)}
          </Text>
        </Pressable>
        {hasValue ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="清除时间筛选"
            hitSlop={8}
            onPress={() => applyRange(EMPTY_SEARCH_DATE_RANGE)}
            style={styles.triggerClear}
          >
            <Ionicons name="close" size={17} color={theme.muted} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开时间筛选"
          onPress={openSheet}
          style={styles.triggerActionButton}
        >
          <Text style={[styles.triggerAction, { color: theme.red, fontFamily: theme.sans }]}>筛选</Text>
          <Ionicons name="chevron-down" size={13} color={theme.red} />
        </Pressable>
      </View>

      <Modal
        visible={open}
        transparent
        animationType={IS_EINK_RELEASE ? "none" : "fade"}
        onRequestClose={closeSheet}
        statusBarTranslucent
      >
        <View style={styles.modalRoot}>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭时间筛选" onPress={closeSheet} style={styles.modalBackdrop} />
          <SafeAreaView edges={["bottom"]} style={[styles.sheet, { backgroundColor: theme.paper, borderTopColor: theme.ruleDark }]}>
            <View style={[styles.sheetHeader, { borderBottomColor: theme.ruleDark }]}>
              <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>筛选时间</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={closeSheet}>
                <Ionicons name="close" size={23} color={theme.red} />
              </Pressable>
            </View>

            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetBody}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="全部时间"
                accessibilityState={{ selected: !hasValue }}
                onPress={() => applyRange(EMPTY_SEARCH_DATE_RANGE)}
                style={[styles.optionRow, { borderBottomColor: theme.rule, borderLeftColor: !hasValue ? theme.red : "transparent" }]}
              >
                <Text style={[styles.optionLabel, { color: !hasValue ? theme.red : theme.ink, fontFamily: theme.serif }]}>全部时间</Text>
                {!hasValue ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
              </Pressable>

              <Text style={[styles.sectionTitle, { color: theme.muted, fontFamily: theme.sans }]}>常用时期</Text>
              {SEARCH_PERIOD_PRESETS.map((preset) => {
                const endDate = preset.endDate || latestIssueId;
                const selected = value.startDate === preset.startDate && value.endDate === endDate;
                return (
                  <Pressable
                    key={preset.value}
                    accessibilityRole="button"
                    accessibilityLabel={`${preset.label} ${toSearchApiDate(preset.startDate)} 至 ${toSearchApiDate(endDate)}`}
                    accessibilityState={{ selected }}
                    onPress={() => applyRange({ startDate: preset.startDate, endDate })}
                    style={[styles.optionRow, { borderBottomColor: theme.rule, borderLeftColor: selected ? theme.red : "transparent" }]}
                  >
                    <Text style={[styles.optionLabel, { color: selected ? theme.red : theme.ink, fontFamily: theme.serif }]}>{preset.label}</Text>
                    <Text style={[styles.optionMeta, { color: theme.muted, fontFamily: theme.sans }]}>
                      {`${toSearchApiDate(preset.startDate)} — ${toSearchApiDate(endDate)}`}
                    </Text>
                    {selected ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
                  </Pressable>
                );
              })}

              <Text style={[styles.sectionTitle, { color: theme.muted, fontFamily: theme.sans }]}>自定义日期范围</Text>
              <DateField
                label="开始日期"
                value={draftStart}
                active={pickerTarget === "start"}
                theme={theme}
                onPress={() => setPickerTarget(pickerTarget === "start" ? null : "start")}
              />
              <DateField
                label="结束日期"
                value={draftEnd}
                active={pickerTarget === "end"}
                theme={theme}
                onPress={() => setPickerTarget(pickerTarget === "end" ? null : "end")}
              />
              {pickerTarget ? (
                <View style={[styles.pickerWrap, { borderColor: theme.rule }]}>
                  <DateTimePicker
                    value={pickerValue}
                    mode="date"
                    display={Platform.OS === "ios" ? "spinner" : "default"}
                    minimumDate={minDate}
                    maximumDate={maxDate}
                    locale="zh-CN"
                    onChange={handlePicked}
                  />
                  {Platform.OS === "ios" ? (
                    <Pressable accessibilityRole="button" onPress={() => setPickerTarget(null)} style={styles.pickerDone}>
                      <Text style={[styles.pickerDoneText, { color: theme.red, fontFamily: theme.sans }]}>完成</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              {invalidRange ? (
                <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: theme.red, fontFamily: theme.sans }]}>
                  开始日期不能晚于结束日期
                </Text>
              ) : (
                <Text style={[styles.hint, { color: theme.muted, fontFamily: theme.sans }]}>
                  可选的报刊日期范围：{toSearchApiDate(ARCHIVE_EARLIEST_ISSUE_ID)} 至 {toSearchApiDate(latestIssueId)}
                </Text>
              )}

              <View style={[styles.actions, { borderTopColor: theme.rule }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清除时间范围"
                  onPress={() => applyRange(EMPTY_SEARCH_DATE_RANGE)}
                  style={[styles.actionButton, { borderColor: theme.ruleDark }]}
                >
                  <Text style={[styles.actionText, { color: theme.red, fontFamily: theme.sans }]}>清除</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="应用时间范围"
                  accessibilityState={{ disabled: !canApply }}
                  disabled={!canApply}
                  onPress={() => applyRange({ startDate: draftStart, endDate: draftEnd })}
                  style={[styles.actionButton, { borderColor: canApply ? theme.red : theme.rule, backgroundColor: canApply ? theme.red : theme.paper }]}
                >
                  <Text style={[styles.actionText, { color: canApply ? theme.inverse : theme.muted, fontFamily: theme.sans }]}>确定</Text>
                </Pressable>
              </View>
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>
    </>
  );
}

function DateField({
  label,
  value,
  active,
  theme,
  onPress,
}: {
  label: string;
  value: string;
  active: boolean;
  theme: MobileTheme;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}：${value ? toSearchApiDate(value) : "未选择"}`}
      onPress={onPress}
      style={[styles.dateField, { borderColor: active ? theme.red : theme.ruleDark }]}
    >
      <Text style={[styles.dateFieldLabel, { color: theme.muted, fontFamily: theme.sans }]}>{label}</Text>
      <Text style={[styles.dateFieldValue, { color: value ? theme.ink : theme.muted, fontFamily: theme.sans }]}>
        {value ? toSearchApiDate(value) : "选择日期"}
      </Text>
      <Ionicons name="calendar-outline" size={16} color={theme.red} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  trigger: { minHeight: 44, borderWidth: 1, flexDirection: "row", alignItems: "center" },
  triggerMain: { flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 8 },
  triggerText: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: "700" },
  triggerClear: { paddingHorizontal: 8, paddingVertical: 10 },
  triggerActionButton: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 12, alignSelf: "stretch" },
  triggerAction: { fontSize: 10, fontWeight: "900" },
  modalRoot: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,.24)" },
  modalBackdrop: { ...StyleSheet.absoluteFillObject },
  sheet: { width: "100%", maxHeight: "84%", borderTopWidth: 1 },
  sheetHeader: { height: 56, borderBottomWidth: 1, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetTitle: { fontSize: 19, fontWeight: "900" },
  sheetBody: { paddingBottom: 20 },
  sectionTitle: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 8, fontSize: 10, fontWeight: "900", letterSpacing: 1 },
  optionRow: { minHeight: 50, borderBottomWidth: StyleSheet.hairlineWidth, borderLeftWidth: 3, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 10 },
  optionLabel: { flex: 1, minWidth: 0, fontSize: 14, fontWeight: "800" },
  optionMeta: { fontSize: 10, fontWeight: "700" },
  dateField: { minHeight: 48, marginHorizontal: 16, marginTop: 8, borderWidth: 1, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 10 },
  dateFieldLabel: { fontSize: 11, fontWeight: "800" },
  dateFieldValue: { flex: 1, minWidth: 0, fontSize: 14, fontWeight: "800" },
  pickerWrap: { marginHorizontal: 16, marginTop: 8, borderWidth: StyleSheet.hairlineWidth },
  pickerDone: { alignItems: "flex-end", paddingHorizontal: 12, paddingVertical: 8 },
  pickerDoneText: { fontSize: 12, fontWeight: "900" },
  hint: { marginHorizontal: 16, marginTop: 10, fontSize: 10, lineHeight: 17, fontWeight: "700" },
  actions: { marginHorizontal: 16, marginTop: 16, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row", justifyContent: "flex-end", gap: 10 },
  actionButton: { minWidth: 88, height: 40, borderWidth: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  actionText: { fontSize: 12, fontWeight: "900" },
});
