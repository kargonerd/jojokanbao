export const MAX_PDF_CANVAS_PIXELS = 32_000_000;
export const MAX_PDF_CANVAS_DIMENSION = 8_192;
// iOS / iPadOS WebKit enforces a hard 16,777,216-pixel (4096x4096) limit per
// <canvas>; exceeding it blanks the canvas or crashes WebContent under zoom.
export const WEBKIT_MAX_PDF_CANVAS_PIXELS = 16_000_000;
export const WEBKIT_MAX_PDF_CANVAS_DIMENSION = 4_096;
export const MAX_PDF_TILE_CANVAS_PIXELS = 8_000_000;

export function isAppleWebKitCanvasConstrained(
  nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> | undefined = typeof navigator !== "undefined" ? navigator : undefined,
): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return /\bMacintosh\b/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1;
}
