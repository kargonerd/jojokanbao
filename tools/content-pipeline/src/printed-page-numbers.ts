/**
 * Printed books often append the paper page number to headings and their table
 * of contents ("三 关于价值法则问题 (16)"). That number has no meaning in the
 * reader, which paginates independently. Keep four-digit years intact.
 */
const PRINTED_PAGE_SUFFIX = /\s*[（(]\s*\d{1,3}\s*[)）]\s*$/u;

export { PRINTED_PAGE_SUFFIX };

export function stripPrintedPageNumber(value: string): string {
  const stripped = value.replace(PRINTED_PAGE_SUFFIX, "").trim();
  return stripped || value;
}
