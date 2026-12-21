import type { JojoAdaptiveCalendar } from "@jojo/content";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMobileNewspaperDateShortcuts, isMobileNewspaperDateAvailable } from "../lib/archivePdf";
import { NewspaperDatePickerModal } from "./NewspaperDatePickerModal";

vi.mock("react-native", () => ({
  Modal: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  Platform: { OS: "android", select: (values: { android?: string; default?: string }) => values.android ?? values.default },
  Pressable: "button",
  ScrollView: "section",
  StyleSheet: {
    create: (styles: unknown) => styles,
    hairlineWidth: 1,
    absoluteFillObject: {},
  },
  Text: "span",
  TextInput: "input",
  View: "div",
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "safe" }));
vi.mock("@expo/vector-icons/Ionicons", () => ({ default: "icon" }));
vi.mock("../config/appVariant", () => ({ IS_EINK_RELEASE: false }));
vi.mock("../lib/haptics", () => ({ selectionHaptic: vi.fn() }));

let view: ReactTestRenderer;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
});

afterEach(async () => {
  if (view) {
    await act(async () => view.unmount());
  }
});

describe("NewspaperDatePickerModal", () => {
  it("renders JOJO era shortcuts, marks missing issues as disabled, and centers direct date input without Android clipping", async () => {
    const onSelectDate = vi.fn();
    const onClose = vi.fn();
    const calendar: JojoAdaptiveCalendar = {
      format: "adaptive-calendar/1",
      startDate: "1946-05-15",
      endDate: "2026-10-24",
      default: "available",
      years: {
        "1978": { exclude: { dates: ["12-17"] } },
      },
    };
    const shortcuts = buildMobileNewspaperDateShortcuts("rmrb", calendar);

    await act(async () => {
      view = create(
        <NewspaperDatePickerModal
          visible
          title="人民日报 · 选择日期"
          value="20261024"
          onSelectDate={onSelectDate}
          onClose={onClose}
          disabledDate={(dateStr) => !isMobileNewspaperDateAvailable("rmrb", dateStr, calendar)}
          minDate="19460515"
          maxDate="20261024"
          shortcuts={shortcuts}
        />,
      );
    });

    const input = view.root.findByProps({ accessibilityLabel: "直接输入报刊日期" });
    const flatStyle = Object.assign({}, ...(Array.isArray(input.props.style) ? input.props.style : [input.props.style]));
    expect(flatStyle.paddingVertical).toBe(0);
    expect(flatStyle.includeFontPadding).toBe(false);
    expect(flatStyle.textAlignVertical).toBe("center");

    // View-only historical era shortcut ("改革开放新时期" -> 1978-12) switches calendar month without closing modal.
    const eraShortcut = view.root.findByProps({ accessibilityLabel: "改革开放新时期" });
    await act(async () => {
      eraShortcut.props.onPress();
    });
    expect(onSelectDate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Dec 17, 1978 is marked unavailable and disabled, with legend visible.
    const missingDay = view.root.findByProps({ accessibilityLabel: "17日，暂无该期" });
    expect(missingDay.props.disabled).toBe(true);

    // Direct input validation rejects unavailable date with alert text, then accepts valid compact date.
    await act(async () => {
      input.props.onChangeText("1978-12-17");
    });
    await act(async () => {
      view.root.findByProps({ accessibilityLabel: "跳转到输入日期" }).props.onPress();
    });
    expect(onSelectDate).not.toHaveBeenCalled();
    expect(view.root.findByProps({ accessibilityRole: "alert" }).props.children).toContain("1978-12-17 暂无该期");

    await act(async () => {
      input.props.onChangeText("19781218");
    });
    await act(async () => {
      view.root.findByProps({ accessibilityLabel: "跳转到输入日期" }).props.onPress();
    });
    expect(onSelectDate).toHaveBeenCalledWith("19781218");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
