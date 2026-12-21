import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadPage } from "../src/download/DownloadPage";
import { IphoneInstallPage } from "../src/download/IphoneInstallPage";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window.navigator, "standalone");
  Reflect.deleteProperty(window.navigator, "maxTouchPoints");
  vi.restoreAllMocks();
});

describe("iPhone and iPad Home Screen install guidance", () => {
  it("adapts install instructions and share-button placement for iPadOS", () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.2 Safari/605.1.15",
    );
    Object.defineProperty(window.navigator, "maxTouchPoints", { configurable: true, value: 5 });

    render(
      <MemoryRouter initialEntries={["/download/iphone"]}>
        <IphoneInstallPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: /在 iPad 上\s*添加到主屏幕/, level: 1 })).toBeTruthy();
    expect(screen.getByText(/屏幕右上角地址栏旁的分享按钮/)).toBeTruthy();
  });

  it("warns iOS WeChat WebView visitors to open in Safari and copies the site URL", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.54",
    );
    Object.defineProperty(window.navigator, "maxTouchPoints", { configurable: true, value: 5 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <MemoryRouter initialEntries={["/download/iphone"]}>
        <IphoneInstallPage />
      </MemoryRouter>,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("当前在微信内打开，无法直接添加到主屏幕");
    fireEvent.click(screen.getByRole("button", { name: "复制本站网址" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: /已复制本站网址/ })).toBeTruthy();
    });
  });

  it("recognizes installed iOS Standalone state on both DownloadPage and IphoneInstallPage", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 404 }));
    Object.defineProperty(window.navigator, "standalone", { configurable: true, value: true });

    const { unmount } = render(
      <MemoryRouter initialEntries={["/download"]}>
        <DownloadPage />
      </MemoryRouter>,
    );
    expect(screen.getByText("已在主屏幕应用中打开")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "添加到主屏幕" })).toBeNull();
    unmount();

    render(
      <MemoryRouter initialEntries={["/download/iphone"]}>
        <IphoneInstallPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("status").textContent).toContain("当前已在主屏幕独立应用中运行");
    expect(screen.getByRole("link", { name: /前往我的书架/ }).getAttribute("href")).toBe("/bookshelf");
  });
});
