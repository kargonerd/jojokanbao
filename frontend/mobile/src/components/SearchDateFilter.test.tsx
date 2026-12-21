import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchDateFilter, type SearchDateRange } from "./SearchDateFilter";

vi.mock("react-native", () => ({
  Modal: ({ visible, children }: { visible: boolean; children: ReactNode }) => visible ? children : null,
  Pressable: "button",
  ScrollView: "div",
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Platform: { OS: "android", select: (values: { android?: string; default?: string }) => values.android ?? values.default },
  Text: "span",
  TextInput: "input",
  View: "div",
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "safe" }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "icon" }));
vi.mock("@expo/vector-icons/Ionicons", () => ({ default: "icon" }));
vi.mock("../config/appVariant", () => ({ IS_EINK_RELEASE: false }));
vi.mock("../lib/haptics", () => ({ selectionHaptic: vi.fn() }));

const MONTH_LABELS = ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"] as const;
const EMPTY: SearchDateRange = { startDate: "", endDate: "" };
let view: ReactTestRenderer;

function pressable(label: string) {
  return view.root.findAllByType("button").find((node) => node.props.accessibilityLabel === label);
}

async function press(label: string) {
  const node = pressable(label);
  expect(node, `missing pressable ${label}`).toBeDefined();
  await act(async () => node!.props.onPress());
}

async function render(value: SearchDateRange, onChange = vi.fn()) {
  await act(async () => {
    view = create(<SearchDateFilter value={value} onChange={onChange} hapticsEnabled={false} />);
  });
  return onChange;
}

async function pickDate(date: Date) {
  const targetYear = date.getFullYear();
  const targetMonth = date.getMonth();
  const targetDay = date.getDate();

  const yearPill = view.root.findAllByType("button").find((node) =>
    typeof node.props.accessibilityLabel === "string" && /^\d{4}年$/.test(node.props.accessibilityLabel),
  );
  expect(yearPill, "missing calendar year pill").toBeDefined();
  await act(async () => yearPill!.props.onPress());

  for (let guard = 0; guard < 20; guard += 1) {
    const yearBtn = pressable(String(targetYear));
    if (yearBtn) {
      await act(async () => yearBtn.props.onPress());
      break;
    }
    const decadeText = view.root.findAllByType("span")
      .map((node) => (Array.isArray(node.props.children) ? node.props.children.join("") : String(node.props.children ?? "")))
      .find((txt) => /^\d{4}\s*年\s*—\s*\d{4}\s*年$/.test(txt));
    const startYear = Number(decadeText?.slice(0, 4) ?? targetYear);
    await press(targetYear < startYear ? "上十年" : "下十年");
  }

  await press(MONTH_LABELS[targetMonth]!);
  await press(String(targetDay));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
});
afterEach(async () => { await act(async () => view.unmount()); });

describe("SearchDateFilter", () => {
  it("applies a preset period from the sheet", async () => {
    const onChange = await render(EMPTY);
    expect(view.root.findAllByType("span").some((node) => node.props.children === "全部时间")).toBe(true);
    await press("打开时间筛选");
    await press("新民主主义革命 1946-05-15 至 1949-09-30");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: "19460515", endDate: "19490930" });
  });

  it("applies a custom start and end date", async () => {
    const onChange = await render(EMPTY);
    await press("打开时间筛选");
    await press("开始日期：未选择");
    await pickDate(new Date(1980, 0, 1));
    await press("结束日期：未选择");
    await pickDate(new Date(1980, 11, 31));
    await press("应用时间范围");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: "19800101", endDate: "19801231" });
  });

  it("blocks an inverted range until the dates are ordered", async () => {
    const onChange = await render(EMPTY);
    await press("打开时间筛选");
    await press("开始日期：未选择");
    await pickDate(new Date(1985, 0, 1));
    await press("结束日期：未选择");
    await pickDate(new Date(1980, 0, 1));
    expect(view.root.findAllByType("span").some((node) => node.props.children === "开始日期不能晚于结束日期")).toBe(true);
    expect(pressable("应用时间范围")!.props.disabled).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("clears the applied range", async () => {
    const onChange = await render({ startDate: "19460515", endDate: "19490930" });
    await press("打开时间筛选");
    await press("清除时间范围");
    expect(onChange).toHaveBeenCalledExactlyOnceWith(EMPTY);
  });
});
