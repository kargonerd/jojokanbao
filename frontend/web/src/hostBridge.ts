export interface DesktopSearchResponse {
  ok: boolean;
  status?: number;
  data?: unknown;
  error?: string;
}

export type DesktopSearchTransport = (
  payload: Record<string, unknown>,
) => Promise<DesktopSearchResponse>;

interface DesktopBridgeShape {
  search?: DesktopSearchTransport;
  onCopyRequested?: (callback: () => void) => () => void;
  writeClipboardText?: (text: string) => Promise<boolean>;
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
