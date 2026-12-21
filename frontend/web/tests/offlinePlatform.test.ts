import { afterEach, expect, it, vi } from "vitest";
import { openOfflineBook, startOfflineAccountSync, offlineBooks, requestOfflinePersistence } from "../src/offline/books";
import { enableDesktopOfflineBooks, resetDesktopOfflineBooksForTest, supportsOfflineBooks } from "../src/offline/platform";
import { browserOfflineBookIdentity } from "../src/offline/identity";
import { registerStandaloneServiceWorker } from "../src/pwa/serviceWorker";
import { detectIosInAppBrowser, isIosOrIpadDevice, isIpadDevice, isStandaloneWebApp, syncStandaloneRootAttribute } from "../src/pwa/standalone";
import { useAccountSessionStore } from "../src/account/session";

const list = vi.hoisted(() => vi.fn());
vi.mock("../src/offline/repository", () => ({ browserOfflineBookRepository: { list } }));

afterEach(() => {
  resetDesktopOfflineBooksForTest();
  delete document.documentElement.dataset.standalone;
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("does not restore local identity, open downloads, or initialize storage on ordinary browser tabs", async () => {
  useAccountSessionStore.setState({ initialized: false, userId: null });
  localStorage.setItem("jojo-auth-session", JSON.stringify({ user: { id: "old-reader" } }));
  expect(supportsOfflineBooks()).toBe(false);
  expect(browserOfflineBookIdentity().userId).toBeNull();
  startOfflineAccountSync();
  await expect(openOfflineBook("books", "one")).resolves.toBeUndefined();
  await expect(requestOfflinePersistence()).rejects.toThrow("客户端书架");
  await expect(offlineBooks.download({ datasetId: "books", itemKey: "one" })).rejects.toThrow();
  expect(list).not.toHaveBeenCalled();
  enableDesktopOfflineBooks();
  expect(supportsOfflineBooks()).toBe(true);
});

it("unlocks whole-book offline downloads and registers the App Shell Service Worker in iOS Standalone mode", async () => {
  const register = vi.fn().mockResolvedValue({});
  const iosStandaloneWindow = {
    navigator: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      standalone: true,
    },
    matchMedia: (query: string) => ({ matches: false, media: query }),
    document: { readyState: "complete" } as Document,
  };

  expect(isStandaloneWebApp(iosStandaloneWindow)).toBe(true);
  const cleanupAttr = syncStandaloneRootAttribute(document, iosStandaloneWindow);
  expect(document.documentElement.dataset.standalone).toBe("true");
  cleanupAttr();

  expect(await registerStandaloneServiceWorker({
    enabled: true,
    win: iosStandaloneWindow,
    serviceWorker: { register },
    scriptUrl: "/sw.js",
  })).toBe(true);
  expect(register).toHaveBeenCalledWith("/sw.js", {
    scope: "/",
    updateViaCache: "none",
  });

  // Ordinary browser tab must NOT register the Service Worker
  register.mockClear();
  expect(await registerStandaloneServiceWorker({
    enabled: true,
    win: {
      navigator: {
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1",
        standalone: false,
      },
      matchMedia: (query: string) => ({ matches: false, media: query }),
      document: { readyState: "complete" } as Document,
    },
    serviceWorker: { register },
    scriptUrl: "/sw.js",
  })).toBe(false);
  expect(register).not.toHaveBeenCalled();

  Object.defineProperty(window.navigator, "standalone", { configurable: true, value: true });
  expect(supportsOfflineBooks()).toBe(true);
  await expect(requestOfflinePersistence()).resolves.toBeUndefined();
  delete (window.navigator as Navigator & { standalone?: boolean }).standalone;
});

it("identifies iPhone, iPadOS desktop-class UA, and iOS embedded WebViews accurately", () => {
  const ipadDesktopClass = {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
    maxTouchPoints: 5,
  };
  expect(isIpadDevice(ipadDesktopClass)).toBe(true);
  expect(isIosOrIpadDevice(ipadDesktopClass)).toBe(true);
  expect(detectIosInAppBrowser(ipadDesktopClass)).toBeNull();

  expect(detectIosInAppBrowser({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.54",
    maxTouchPoints: 5,
  })).toBe("wechat");
  expect(detectIosInAppBrowser({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1",
    maxTouchPoints: 5,
  })).toBeNull();
});
