import { isStandaloneWebApp, type BrowserEnvironmentLike } from "./standalone";

export interface ServiceWorkerContainerLike {
  register: (
    scriptURL: string,
    options?: RegistrationOptions,
  ) => Promise<ServiceWorkerRegistration | unknown>;
}

export async function registerStandaloneServiceWorker({
  enabled = import.meta.env.PROD,
  win = typeof window !== "undefined" ? (window as unknown as BrowserEnvironmentLike & { addEventListener?: Window["addEventListener"]; document?: Document }) : undefined,
  serviceWorker = typeof navigator !== "undefined" ? (navigator.serviceWorker as ServiceWorkerContainerLike | undefined) : undefined,
  scriptUrl = `${import.meta.env.BASE_URL || "/"}sw.js`,
}: {
  enabled?: boolean;
  win?: BrowserEnvironmentLike & { addEventListener?: Window["addEventListener"]; document?: Document };
  serviceWorker?: ServiceWorkerContainerLike;
  scriptUrl?: string;
} = {}): Promise<boolean> {
  if (!enabled || !win || !serviceWorker || !isStandaloneWebApp(win)) {
    return false;
  }

  const doRegister = async (): Promise<boolean> => {
    try {
      await serviceWorker.register(scriptUrl, {
        scope: import.meta.env.BASE_URL || "/",
        updateViaCache: "none",
      });
      return true;
    } catch {
      // Offline shell caching is a progressive enhancement and must never break startup.
      return false;
    }
  };

  if (win.document && win.document.readyState !== "complete" && typeof win.addEventListener === "function") {
    return new Promise((resolve) => {
      win.addEventListener!("load", () => { void doRegister().then(resolve); }, { once: true });
    });
  }

  return doRegister();
}
