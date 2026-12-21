import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bookReaderThemeColor, DEFAULT_APP_THEME_COLOR, setDocumentThemeColor } from "../src/pwa/themeColor";
import {
  clearSavedScrollPositionsForTest,
  getSavedScrollPosition,
  isWindowScrolledRoute,
  rememberScrollPosition,
  RouteScrollMemory,
} from "../src/pwa/scrollRestoration";

afterEach(() => {
  cleanup();
  clearSavedScrollPositionsForTest();
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((node) => node.remove());
  vi.restoreAllMocks();
});

describe("PWA status bar theme-color and scroll restoration", () => {
  it("matches BookReader paper and chrome colors and restores the previous meta theme-color on cleanup", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = DEFAULT_APP_THEME_COLOR;
    document.head.append(meta);

    expect(bookReaderThemeColor("dark", false)).toBe("#151716");
    expect(bookReaderThemeColor("dark", true)).toBe("#202321");
    expect(bookReaderThemeColor("ivory", true)).toBe("#fbfaf6");
    expect(bookReaderThemeColor("white", false)).toBe("#edf0f0");

    const restore = setDocumentThemeColor(bookReaderThemeColor("dark", false));
    expect(meta.content).toBe("#151716");
    restore();
    expect(meta.content).toBe(DEFAULT_APP_THEME_COLOR);
  });

  it("restores saved window scroll position on POP navigation while leaving reader routes untouched", () => {
    expect(isWindowScrolledRoute("/library")).toBe(true);
    expect(isWindowScrolledRoute("/bookshelf")).toBe(true);
    expect(isWindowScrolledRoute("/book/rmrb/1")).toBe(false);
    expect(isWindowScrolledRoute("/archive/rmrb/19761009")).toBe(false);
    expect(isWindowScrolledRoute("/search")).toBe(false);

    const scrollSpy = vi.fn();
    vi.stubGlobal("scrollTo", scrollSpy);
    Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });

    function Harness() {
      const navigate = useNavigate();
      return (
        <>
          <RouteScrollMemory />
          <Routes>
            <Route path="/library" element={<button type="button" onClick={() => navigate("/book/a/b")}>open</button>} />
            <Route path="/book/:d/:i" element={<button type="button" onClick={() => navigate(-1)}>back</button>} />
          </Routes>
        </>
      );
    }

    const { getByText } = render(
      <MemoryRouter initialEntries={[{ pathname: "/library", key: "lib-key" }]}>
        <Harness />
      </MemoryRouter>,
    );

    rememberScrollPosition("lib-key", 480);
    expect(getSavedScrollPosition("lib-key")).toBe(480);

    act(() => {
      getByText("open").click();
    });
    scrollSpy.mockClear();

    act(() => {
      getByText("back").click();
    });
    expect(scrollSpy).toHaveBeenCalledWith(0, 480);
  });
});
