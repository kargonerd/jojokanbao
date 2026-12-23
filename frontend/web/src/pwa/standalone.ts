export interface BrowserEnvironmentLike {
  navigator?: {
    userAgent?: string;
    maxTouchPoints?: number;
    standalone?: boolean;
  };
  matchMedia?: (query: string) => {
    matches: boolean;
    media?: string;
    addEventListener?: (type: "change", listener: () => void) => void;
    removeEventListener?: (type: "change", listener: () => void) => void;
  };
}

export function isStandaloneWebApp(
  win: BrowserEnvironmentLike | undefined = typeof window !== "undefined" ? (window as unknown as BrowserEnvironmentLike) : undefined,
): boolean {
  if (!win) return false;
  if (win.navigator?.standalone === true) return true;
  if (typeof win.matchMedia !== "function") return false;
  try {
    const query = win.matchMedia("(display-mode: standalone)");
    return Boolean(query?.matches && (!query.media || query.media.includes("standalone")));
  } catch {
    return false;
  }
}

export function isIpadDevice(
  nav: { userAgent?: string; maxTouchPoints?: number } | undefined = typeof navigator !== "undefined" ? navigator : undefined,
): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? "";
  if (/iPad/i.test(ua)) return true;
  return /\bMacintosh\b/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1;
}

export function isIosOrIpadDevice(
  nav: { userAgent?: string; maxTouchPoints?: number } | undefined = typeof navigator !== "undefined" ? navigator : undefined,
): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? "";
  if (/iPhone|iPod/i.test(ua)) return true;
  return isIpadDevice(nav);
}

export type IosInAppBrowserKind = "wechat" | "qq" | "weibo" | "alipay" | "dingtalk" | "feishu" | "other-inapp" | null;

export function detectIosInAppBrowser(
  nav: { userAgent?: string; maxTouchPoints?: number } | undefined = typeof navigator !== "undefined" ? navigator : undefined,
): IosInAppBrowserKind {
  if (!isIosOrIpadDevice(nav)) return null;
  const ua = nav?.userAgent ?? "";
  if (/MicroMessenger/i.test(ua)) return "wechat";
  if (/\bQQ\//i.test(ua)) return "qq";
  if (/Weibo/i.test(ua)) return "weibo";
  if (/AlipayClient/i.test(ua)) return "alipay";
  if (/DingTalk/i.test(ua)) return "dingtalk";
  if (/Lark|Feishu/i.test(ua)) return "feishu";
  // Standard mobile Safari includes "Version/... Mobile/... Safari/...".
  // Embedded WKWebViews (e.g. Douyin, Xiaohongshu, Telegram in-app) omit "Safari/".
  if (!/Safari\//i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return "other-inapp";
  return null;
}

export function syncStandaloneRootAttribute(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
  win: BrowserEnvironmentLike | undefined = typeof window !== "undefined" ? (window as unknown as BrowserEnvironmentLike) : undefined,
): () => void {
  if (!doc || !win) return () => {};
  const apply = () => {
    if (isStandaloneWebApp(win)) {
      doc.documentElement.dataset.standalone = "true";
    } else {
      delete doc.documentElement.dataset.standalone;
    }
  };
  apply();
  let mediaQuery: ReturnType<NonNullable<BrowserEnvironmentLike["matchMedia"]>> | undefined;
  try {
    mediaQuery = win.matchMedia?.("(display-mode: standalone)");
    mediaQuery?.addEventListener?.("change", apply);
  } catch {
    // Ignore legacy MediaQueryList implementations without addEventListener.
  }
  return () => {
    mediaQuery?.removeEventListener?.("change", apply);
  };
}
