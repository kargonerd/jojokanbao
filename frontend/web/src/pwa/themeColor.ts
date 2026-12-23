export const DEFAULT_APP_THEME_COLOR = "#ffffff";

export function bookReaderThemeColor(
  paperColor: "white" | "ivory" | "dark",
  chromeHidden: boolean,
): string {
  if (paperColor === "dark") return chromeHidden ? "#202321" : "#151716";
  if (paperColor === "ivory") return chromeHidden ? "#fbfaf6" : "#e8e9e4";
  return chromeHidden ? "#ffffff" : "#edf0f0";
}

export function setDocumentThemeColor(
  color: string,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): () => void {
  if (!doc) return () => {};
  let meta = doc.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const previous = meta?.content || DEFAULT_APP_THEME_COLOR;
  if (!meta) {
    meta = doc.createElement("meta");
    meta.name = "theme-color";
    doc.head.append(meta);
  }
  meta.content = color;
  return () => {
    const current = doc.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (current && current.content === color) {
      current.content = previous;
    }
  };
}
