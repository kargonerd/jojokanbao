export { PdfPage } from "./PdfPage";
export { PdfViewer } from "./PdfViewer";
export { usePdfDocument } from "./hooks/usePdfDocument";
export {
  DEFAULT_PDF_RANGE_CHUNK_SIZE,
  PlainPdfRangeTransport,
  ProtectedPdfRangeTransport,
  applyPdfByteMask,
  fetchPdfDownloadBytes,
  hasPdfMagic,
  maskPdfBytes,
  parseContentRangeTotal,
  protectPdfBytes,
  resolvePdfSource,
  unprotectPdfBytes,
  type PdfSource,
  type BufferedPdfSource,
  type PlainPdfSource,
  type ProtectedPdfFetchOptions,
  type ProtectedPdfMode,
  type ProtectedPdfSource,
} from "./protectedPdf";

export type { PdfOutlineHighlightTarget, PdfSearchTarget, PdfSearchResult } from "./searchText";
export { findPdfOutlineLocation, resolvePdfOutlineDestination, type PdfOutlineItem, type PdfOutlineLocation } from "./outline";
