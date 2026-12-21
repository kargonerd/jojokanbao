export interface DesktopSearchResponse {
  ok: boolean;
  status?: number;
  data?: unknown;
  error?: string;
}

export type DesktopSearchTransport = (
  payload: Record<string, unknown>,
) => Promise<DesktopSearchResponse>;

export interface DesktopArchivePdfSaveProgress {
  saveId: string;
  loadedBytes: number;
  totalBytes: number;
}

export interface DesktopArchivePdfSaveResult {
  canceled: boolean;
  bytesWritten?: number;
}

interface DesktopBridgeShape {
  search?: DesktopSearchTransport;
  onCopyRequested?: (callback: () => void) => () => void;
  writeClipboardText?: (text: string) => Promise<boolean>;
  resolveArchivePdfUrl?: (url: string, joxObjectKey?: string) => string;
  saveArchivePdf?: (payload: {
    saveId: string;
    url: string;
    joxObjectKey?: string;
    filename: string;
  }) => Promise<DesktopArchivePdfSaveResult>;
  onArchivePdfSaveProgress?: (callback: (progress: DesktopArchivePdfSaveProgress) => void) => () => void;
}

function getDesktopBridge(): DesktopBridgeShape | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as { jojoDesktop?: DesktopBridgeShape }).jojoDesktop;
}

/**
 * Optional capabilities injected by a non-Web host through its preload bridge.
 *
 * Packaged Electron builds load the renderer from file://, so the page origin
 * serializes as "null" and the public search service rejects the preflight.
 * The desktop shell therefore ships a main-process transport that bypasses the
 * renderer's fetch() entirely. Ordinary Web pages never see this bridge.
 */
export function getDesktopSearchTransport(): DesktopSearchTransport | undefined {
  const bridge = getDesktopBridge();
  return typeof bridge?.search === "function" ? bridge.search : undefined;
}

export function subscribeDesktopCopyRequested(callback: () => void): (() => void) | undefined {
  const bridge = getDesktopBridge();
  return typeof bridge?.onCopyRequested === "function" ? bridge.onCopyRequested(callback) : undefined;
}

export async function writeDesktopClipboardText(text: string): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (typeof bridge?.writeClipboardText !== "function") return false;
  try {
    return await bridge.writeClipboardText(text);
  } catch {
    return false;
  }
}

export function resolveDesktopArchivePdfSource(
  url: string,
  joxObjectKey?: string,
): { url: string; protectedPdf: boolean; joxObjectKey?: string } {
  const bridge = getDesktopBridge();
  if (!url || typeof bridge?.resolveArchivePdfUrl !== "function") {
    return { url, protectedPdf: true, joxObjectKey };
  }
  const resolved = bridge.resolveArchivePdfUrl(url, joxObjectKey);
  if (!resolved || resolved === url) {
    return { url, protectedPdf: true, joxObjectKey };
  }
  return { url: resolved, protectedPdf: false, joxObjectKey: undefined };
}

export function canSaveDesktopArchivePdf(): boolean {
  return typeof getDesktopBridge()?.saveArchivePdf === "function";
}

export async function saveDesktopArchivePdf({
  url,
  joxObjectKey,
  filename,
  onProgress,
}: {
  url: string;
  joxObjectKey?: string;
  filename: string;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (typeof bridge?.saveArchivePdf !== "function") return false;
  const saveId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const unsubscribe = typeof bridge.onArchivePdfSaveProgress === "function" && onProgress
    ? bridge.onArchivePdfSaveProgress((progress) => {
        if (progress.saveId === saveId && progress.totalBytes > 0) {
          onProgress(progress.loadedBytes, progress.totalBytes);
        }
      })
    : undefined;
  try {
    await bridge.saveArchivePdf({ saveId, url, joxObjectKey, filename });
    return true;
  } finally {
    unsubscribe?.();
  }
}
