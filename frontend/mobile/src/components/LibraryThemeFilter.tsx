import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { IS_EINK_RELEASE } from "../config/appVariant";
import { mobileTheme } from "../theme/tokens";

export function LibraryThemeFilter({
  value,
  options,
  onChange,
}: {
  value: string;
  options: readonly string[];
  onChange: (nextTheme: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const theme = mobileTheme;
  const hasValue = Boolean(value);

  function selectTheme(next: string) {
    onChange(next);
    setOpen(false);
  }

  const activeSurface = theme.eInk ? theme.paperSoft : "#fbf1f0";

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={hasValue ? `分类筛选：${value}` : "分类筛选：全部分类"}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={[
          styles.trigger,
          {
            borderColor: hasValue ? theme.red : theme.rule,
            backgroundColor: hasValue ? activeSurface : theme.paperSoft,
          },
        ]}
      >
        <Ionicons
          name={hasValue ? "pricetag" : "pricetag-outline"}
          size={15}
          color={hasValue ? theme.red : theme.muted}
        />
        <Text
          numberOfLines={1}
          style={[
            styles.triggerLabel,
            { color: hasValue ? theme.red : theme.ink, fontFamily: theme.serif },
          ]}
        >
          {value || "全部分类"}
        </Text>
        <Ionicons name="chevron-down" size={14} color={hasValue ? theme.red : theme.muted} />
      </Pressable>

      {open ? (
        <Modal
          visible
          transparent
          animationType={IS_EINK_RELEASE ? "none" : "fade"}
          onRequestClose={() => setOpen(false)}
          statusBarTranslucent
        >
          <View style={styles.modalRoot}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭分类筛选"
              onPress={() => setOpen(false)}
              style={styles.modalBackdrop}
            />
            <SafeAreaView
              edges={["bottom"]}
              style={[
                styles.sheet,
                { backgroundColor: theme.paper, borderTopColor: theme.red },
              ]}
            >
              <View style={[styles.sheetHeader, { borderBottomColor: theme.rule }]}>
                <Text style={[styles.sheetTitle, { color: theme.ink, fontFamily: theme.serif }]}>选择分类</Text>
                <View style={styles.sheetHeaderActions}>
                  {hasValue ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="重置分类"
                      hitSlop={8}
                      onPress={() => selectTheme("")}
                      style={styles.resetButton}
                    >
                      <Text style={[styles.resetText, { color: theme.red, fontFamily: theme.sans }]}>重置</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="关闭分类弹窗"
                    hitSlop={8}
                    onPress={() => setOpen(false)}
                    style={styles.closeButton}
                  >
                    <Ionicons name="close" size={22} color={theme.ink} />
                  </Pressable>
                </View>
              </View>

              <ScrollView bounces={false} contentContainerStyle={styles.sheetBody}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="全部分类"
                  accessibilityState={{ selected: !hasValue }}
                  onPress={() => selectTheme("")}
                  style={[
                    styles.optionRow,
                    {
                      borderBottomColor: theme.rule,
                      borderLeftColor: !hasValue ? theme.red : "transparent",
                      backgroundColor: !hasValue ? activeSurface : theme.paper,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.optionLabel,
                      { color: !hasValue ? theme.red : theme.ink, fontFamily: theme.serif },
                    ]}
                  >
                    全部分类
                  </Text>
                  <View style={styles.optionCheck}>
                    {!hasValue ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
                  </View>
                </Pressable>

                {options.map((option) => {
                  const selected = value === option;
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="button"
                      accessibilityLabel={option}
                      accessibilityState={{ selected }}
                      onPress={() => selectTheme(option)}
                      style={[
                        styles.optionRow,
                        {
                          borderBottomColor: theme.rule,
                          borderLeftColor: selected ? theme.red : "transparent",
                          backgroundColor: selected ? activeSurface : theme.paper,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.optionLabel,
                          { color: selected ? theme.red : theme.ink, fontFamily: theme.serif },
                        ]}
                      >
                        {option}
                      </Text>
                      <View style={styles.optionCheck}>
                        {selected ? <Ionicons name="checkmark" size={18} color={theme.red} /> : null}
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </SafeAreaView>
          </View>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    height: 36,
    minWidth: 102,
    maxWidth: 176,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  triggerLabel: {
    fontSize: 12,
    fontWeight: "800",
    flexShrink: 1,
  },
  modalRoot: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(32, 32, 32, 0.34)",
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    width: "100%",
    maxHeight: "76%",
    borderTopWidth: 2,
  },
  sheetHeader: {
    minHeight: 58,
    borderBottomWidth: 1,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: "900",
  },
  sheetHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  resetButton: {
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  resetText: {
    fontSize: 12,
    fontWeight: "800",
  },
  closeButton: {
    padding: 4,
  },
  sheetBody: {
    paddingBottom: 18,
  },
  optionRow: {
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  optionLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: "800",
  },
  optionCheck: {
    width: 20,
    alignItems: "flex-end",
  },
});
