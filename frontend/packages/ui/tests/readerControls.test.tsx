import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DatePicker, YearPicker } from "../src/DatePicker";
import { DateRangePicker } from "../src/DateRangePicker";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DatePicker reader interactions", () => {
  it("displays the editorial date format and toggles the calendar", () => {
    render(<DatePicker value="19761009" onChange={() => {}} />);
    const trigger = screen.getByRole("button", { name: "1976年10月09日" });

    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "上一月" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "下一月" })).toBeTruthy();
    expect(screen.getByText("1976 年")).toBeTruthy();
    expect(screen.getByText("10月")).toBeTruthy();

    fireEvent.click(trigger);
    expect(screen.queryByRole("button", { name: "上一月" })).toBeNull();
  });

  it("selects a day, closes the panel, and emits yyyyMMdd", async () => {
    const onChange = vi.fn();
    render(<DatePicker value="19761009" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.click(screen.getByRole("button", { name: "8" }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("19761008"));
    expect(screen.queryByRole("button", { name: "上一月" })).toBeNull();
  });

  it("keeps disabled dates inert and the calendar open", async () => {
    const onChange = vi.fn();
    render(<DatePicker value="19460627" onChange={onChange} disabledDate={(date) => date === "19460628"} />);
    fireEvent.click(screen.getByRole("button", { name: "1946年06月27日" }));
    const disabledDay = screen.getByRole("button", { name: "28日，暂不可选" }) as HTMLButtonElement;

    expect(disabledDay.disabled).toBe(true);
    expect(disabledDay.title).toBe("暂不可选");
    expect(disabledDay.querySelector("span")?.className).toContain("line-through");
    expect(disabledDay.querySelector("span")?.className).toContain("bg-red/10");
    expect(disabledDay.querySelector("span")?.className).toContain("border-red/40");
    expect(disabledDay.querySelector("span")?.className).not.toContain("opacity-40");
    expect(screen.getByText("标记日期：暂不可选")).toBeTruthy();
    fireEvent.click(disabledDay);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "上一月" })).toBeTruthy();
  });

  it("uses the same unavailable treatment for disabled months and years", () => {
    const onChange = vi.fn();
    render(
      <DatePicker
        value="19761009"
        onChange={onChange}
        unavailableLabel="暂无该期"
        disabledDate={(date) => date.startsWith("1975") || date.startsWith("197603")}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.click(screen.getByRole("button", { name: "1976 年" }));

    const disabledYear = screen.getByRole("button", { name: "1975年，暂无该期" }) as HTMLButtonElement;
    expect(disabledYear.disabled).toBe(true);
    expect(disabledYear.title).toBe("暂无该期");
    expect(disabledYear.querySelector("span")?.className).toContain("line-through");
    expect(disabledYear.querySelector("span")?.className).toContain("bg-red/10");
    expect(disabledYear.querySelector("span")?.className).toContain("border-red/40");
    expect(disabledYear.querySelector("span")?.className).not.toContain("opacity-40");

    fireEvent.click(screen.getByRole("button", { name: "1976" }));
    const disabledMonth = screen.getByRole("button", { name: "三月，暂无该期" }) as HTMLButtonElement;
    expect(disabledMonth.disabled).toBe(true);
    expect(disabledMonth.title).toBe("暂无该期");
    expect(disabledMonth.querySelector("span")?.className).toContain("line-through");
    expect(disabledMonth.querySelector("span")?.className).toContain("bg-red/10");
    expect(disabledMonth.querySelector("span")?.className).toContain("border-red/40");
    expect(disabledMonth.querySelector("span")?.className).not.toContain("opacity-40");

    fireEvent.click(disabledMonth);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "上一年" })).toBeTruthy();
  });

  it("moves across January and December without losing the year", () => {
    render(<DatePicker value="19760115" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "1976年01月15日" }));
    fireEvent.click(screen.getByRole("button", { name: "上一月" }));
    expect(screen.getByText("1975 年")).toBeTruthy();
    expect(screen.getByText("12月")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "下一月" }));
    expect(screen.getByText("1976 年")).toBeTruthy();
    expect(screen.getByText("1月")).toBeTruthy();
  });

  it("supports direct year and month selection before choosing a day", async () => {
    const onChange = vi.fn();
    render(<DatePicker value="19761009" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.click(screen.getByRole("button", { name: "1976 年" }));
    expect(screen.getByText("1970 年 - 1979 年")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "上十年" }));
    expect(screen.getByText("1960 年 - 1969 年")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "1965" }));
    expect(screen.getByText("1965 年")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "三月" }));
    expect(screen.getByText("3月")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "10" }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("19650310"));
  });

  it("uses panel-specific previous and next controls", () => {
    render(<DatePicker value="19761009" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.click(screen.getByRole("button", { name: "10月" }));
    expect(screen.getByRole("button", { name: "上一年" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "上一年" }));
    expect(screen.getByText("1975 年")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一年" }));
    expect(screen.getByText("1976 年")).toBeTruthy();
  });

  it("closes on an outside pointer action without changing the value", () => {
    const onChange = vi.fn();
    render(<DatePicker value="19761009" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "1976年10月09日" }));
    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole("button", { name: "上一月" })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("synchronizes the visible month when the route value changes", () => {
    const view = render(<DatePicker value="19761009" onChange={() => {}} />);
    view.rerender(<DatePicker value="19810312" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "1981年03月12日" }));

    expect(screen.getByText("1981 年")).toBeTruthy();
    expect(screen.getByText("3月")).toBeTruthy();
  });

  it("accepts a directly typed date and normalizes its display", () => {
    const onChange = vi.fn();
    render(<DatePicker value="" onChange={onChange} editable ariaLabel="开始日期" />);
    const input = screen.getByRole("textbox", { name: "开始日期" }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: "1946.9.25" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("19460925");
    expect(input.value).toBe("1946-09-25");
  });

  it("rejects invalid or disabled directly typed dates", () => {
    const onChange = vi.fn();
    render(<DatePicker value="" onChange={onChange} editable ariaLabel="结束日期" disabledDate={(date) => date > "19601231"} />);
    const input = screen.getByRole("textbox", { name: "结束日期" }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: "1946-02-31" } });
    fireEvent.blur(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("请输入有效日期");

    fireEvent.change(input, { target: { value: "1961-01-01" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("uses defaultViewDate when empty and skips commit on blur when commitOnBlur is false", () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn();
      render(
        <DatePicker
          value=""
          defaultViewDate="19760930"
          commitOnBlur={false}
          size="md"
          placeholder="选择日期"
          editable
          ariaLabel="选择日期"
          onChange={onChange}
        />,
      );

      const input = screen.getByRole("textbox", { name: "选择日期" }) as HTMLInputElement;
      expect(input.getAttribute("placeholder")).toBe("选择日期");
      fireEvent.change(input, { target: { value: "1976-09-" } });
      fireEvent.blur(input);
      expect(input.getAttribute("aria-invalid")).toBe("false");
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "选择日期：打开日历" }));
      expect(screen.getByText("1976 年")).toBeTruthy();
      expect(screen.getByText("9月")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "10" }));
      vi.runAllTimers();
      expect(onChange).toHaveBeenCalledWith("19760910");
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports reusable DateRangePicker-style shortcuts for view jumps and direct date selection", () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn();
      render(
        <DatePicker
          value=""
          defaultViewDate="19760930"
          editable
          ariaLabel="选择日期"
          shortcuts={[
            { value: "latest", label: "最新一期", date: "19760930" },
            { value: "great-leap", label: "大跃进", date: "19580101", viewOnly: true },
          ]}
          onChange={onChange}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "选择日期：打开日历" }));
      expect(screen.getByText("快速选择")).toBeTruthy();

      const periodBtn = screen.getByRole("button", { name: "大跃进" });
      fireEvent.click(periodBtn);
      expect(periodBtn.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText("1958 年")).toBeTruthy();
      expect(screen.getByText("1月")).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "最新一期" }));
      vi.runAllTimers();
      expect(onChange).toHaveBeenCalledWith("19760930");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DateRangePicker shortcuts", () => {
  it("keeps the desktop panel inside the viewport when opened, resized, or scrolled", () => {
    let triggerLeft = 292;
    const viewportWidth = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(768);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = this.getAttribute("role") === "dialog"
        ? Math.min(660, Number.parseFloat(this.style.maxWidth))
        : 250;
      return new DOMRect(triggerLeft, 200, width, 36);
    });
    render(<DateRangePicker startDate="" endDate="" onChange={() => {}} editable />);
    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    const panel = screen.getByRole("dialog", { name: "选择日期范围" });
    const left = () => triggerLeft + Number.parseFloat(panel.style.getPropertyValue("--range-panel-offset"));
    const right = () => left() + panel.getBoundingClientRect().width;

    expect(left()).toBe(96);
    expect(right()).toBe(756);

    viewportWidth.mockReturnValue(640);
    fireEvent.resize(window);
    expect(left()).toBe(12);
    expect(right()).toBe(628);

    triggerLeft = 20;
    fireEvent.scroll(document.body);
    expect(left()).toBe(12);
    expect(right()).toBe(628);

    viewportWidth.mockReturnValue(1440);
    fireEvent.resize(window);
    expect(left()).toBe(triggerLeft);
    expect(panel.getBoundingClientRect().width).toBe(660);
  });

  it("keeps the range open while choosing a date in the nested calendar", async () => {
    const onChange = vi.fn();
    render(<DateRangePicker startDate="19460101" endDate="19460120" onChange={onChange} editable />);
    fireEvent.click(screen.getByRole("button", { name: "日期范围：1946-01-01 — 1946-01-20" }));
    const calendarTrigger = screen.getByRole("button", { name: "结束日期：打开日历" });
    fireEvent.mouseDown(calendarTrigger);
    fireEvent.click(calendarTrigger);
    const day = screen.getByRole("button", { name: "15" });
    fireEvent.mouseDown(day);
    fireEvent.click(day);

    await waitFor(() => expect((screen.getByRole("textbox", { name: "结束日期" }) as HTMLInputElement).value).toBe("1946-01-15"));
    expect(screen.getByRole("dialog", { name: "选择日期范围" })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(onChange).toHaveBeenCalledWith({ startDate: "19460101", endDate: "19460115" });
  });

  it("dismisses outside clicks and Escape without applying a draft range", () => {
    const onChange = vi.fn();
    render(<DateRangePicker startDate="19460101" endDate="19460120" onChange={onChange} editable />);
    const trigger = screen.getByRole("button", { name: "日期范围：1946-01-01 — 1946-01-20" });
    fireEvent.click(trigger);
    const endInput = screen.getByRole("textbox", { name: "结束日期" });
    fireEvent.change(endInput, { target: { value: "1946-02-20" } });
    fireEvent.keyDown(endInput, { key: "Enter" });
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog", { name: "选择日期范围" })).toBeNull();

    fireEvent.click(trigger);
    expect((screen.getByRole("textbox", { name: "结束日期" }) as HTMLInputElement).value).toBe("1946-01-20");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "选择日期范围" })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("exposes reusable range shortcuts and their selected state", () => {
    const onChange = vi.fn();
    const shortcuts = [
      { value: "great-leap-forward", label: "大跃进", startDate: "19580101", endDate: "19601231" },
    ] as const;
    const view = render(
      <DateRangePicker startDate="" endDate="" onChange={onChange} shortcuts={shortcuts} editable />,
    );
    expect(screen.queryByRole("button", { name: "大跃进" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    const shortcut = screen.getByRole("button", { name: "大跃进" });

    expect(shortcut.getAttribute("title")).toBe("1958-01-01 至 1960-12-31");
    fireEvent.click(shortcut);
    expect(onChange).toHaveBeenCalledWith({ startDate: "19580101", endDate: "19601231" });
    expect(screen.queryByRole("dialog", { name: "选择日期范围" })).toBeNull();

    view.rerender(
      <DateRangePicker startDate="19580101" endDate="19601231" onChange={onChange} shortcuts={shortcuts} editable />,
    );
    fireEvent.click(screen.getByRole("button", { name: "日期范围：1958-01-01 — 1960-12-31" }));
    expect(screen.getByRole("button", { name: "大跃进" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "日期范围：1958-01-01 — 1960-12-31" }));
    fireEvent.click(screen.getByRole("button", { name: "清除日期" }));
    expect(onChange).toHaveBeenLastCalledWith({ startDate: "", endDate: "" });
  });

  it("keeps a custom range inside the popover until it is applied", () => {
    const onChange = vi.fn();
    render(<DateRangePicker startDate="" endDate="" onChange={onChange} editable />);
    fireEvent.click(screen.getByRole("button", { name: "日期范围：选择日期范围" }));
    const startInput = screen.getByRole("textbox", { name: "开始日期" });
    const endInput = screen.getByRole("textbox", { name: "结束日期" });

    fireEvent.change(startInput, { target: { value: "1946.9.25" } });
    fireEvent.keyDown(startInput, { key: "Enter" });
    fireEvent.change(endInput, { target: { value: "1960.5.6" } });
    fireEvent.keyDown(endInput, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(onChange).toHaveBeenCalledWith({ startDate: "19460925", endDate: "19600506" });
  });

  it("allows either end to be edited first and validates the completed range", () => {
    const onChange = vi.fn();
    render(<DateRangePicker startDate="19460925" endDate="19600506" onChange={onChange} editable />);
    fireEvent.click(screen.getByRole("button", { name: "日期范围：1946-09-25 — 1960-05-06" }));
    const startInput = screen.getByRole("textbox", { name: "开始日期" });
    const endInput = screen.getByRole("textbox", { name: "结束日期" });

    fireEvent.change(startInput, { target: { value: "1970-01-01" } });
    fireEvent.keyDown(startInput, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toContain("开始日期不能晚于结束日期");
    expect((screen.getByRole("button", { name: "应用" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(endInput, { target: { value: "1980-01-01" } });
    fireEvent.keyDown(endInput, { key: "Enter" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "应用" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("YearPicker reader interactions", () => {
  it("shows the current decade and selects a year", () => {
    const onChange = vi.fn();
    render(<YearPicker value="1964" onChange={onChange} min={1958} max={1976} />);
    fireEvent.click(screen.getByRole("button", { name: "1964年" }));

    expect(screen.getByText("1960 年 - 1969 年")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "1965" }));
    expect(onChange).toHaveBeenCalledWith("1965");
    expect(screen.queryByText("1960 年 - 1969 年")).toBeNull();
  });

  it("disables years outside publication bounds", () => {
    render(<YearPicker value="1958" onChange={() => {}} min={1958} max={1976} />);
    fireEvent.click(screen.getByRole("button", { name: "1958年" }));

    expect((screen.getByRole("button", { name: "1957" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "1958" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "上十年" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables unavailable years inside publication bounds", () => {
    const onChange = vi.fn();
    render(
      <YearPicker
        value="1974"
        onChange={onChange}
        disabledYear={(year) => year === "1975"}
        min={1950}
        max={1976}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "1974年" }));

    const unavailableYear = screen.getByRole("button", { name: "1975" }) as HTMLButtonElement;
    expect(unavailableYear.disabled).toBe(true);
    fireEvent.click(unavailableYear);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("stops decade navigation at the maximum year", () => {
    render(<YearPicker value="1976" onChange={() => {}} min={1958} max={1976} />);
    fireEvent.click(screen.getByRole("button", { name: "1976年" }));

    expect((screen.getByRole("button", { name: "下十年" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "1977" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("navigates decades and closes on outside click", () => {
    render(<YearPicker value="1964" onChange={() => {}} min={1934} max={2025} />);
    fireEvent.click(screen.getByRole("button", { name: "1964年" }));
    fireEvent.click(screen.getByRole("button", { name: "下十年" }));
    expect(screen.getByText("1970 年 - 1979 年")).toBeTruthy();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByText("1970 年 - 1979 年")).toBeNull();
  });

  it("synchronizes its decade when the route year changes", () => {
    const view = render(<YearPicker value="1964" onChange={() => {}} min={1934} max={2025} />);
    view.rerender(<YearPicker value="2009" onChange={() => {}} min={1934} max={2025} />);
    fireEvent.click(screen.getByRole("button", { name: "2009年" }));

    expect(screen.getByText("2000 年 - 2009 年")).toBeTruthy();
  });
});
