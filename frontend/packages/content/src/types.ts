import type { LibrarySourceId } from "./library-sources";

export type JojoDatasetType = "book" | "book-series" | "magazine" | "newspaper";
export type JojoItemType = "book" | "book-volume" | "magazine" | "newspaper";
export type JojoAssetType = "audio" | "image" | "pdf" | "video";
export type JojoPublicationStatus = "draft" | "published";
export type JojoContentAccess = "public" | "authenticated";
export type JojoContentState = "available" | "missing";
export type JojoArticleContentState = JojoContentState | "rejected";
export type JojoItemReadingMode = "pdf" | "text" | "ebook";

export type JojoContentNatureTag = "报纸" | "期刊" | "图书";
export type JojoThemeTag =
  | "马列毛经典"
  | "哲学"
  | "政治经济学"
  | "党史文献"
  | "人物传记"
  | "文学";

export interface JojoDatasetTags {
  /** Content form filters such as 报纸, 期刊, 图书. */
  types?: string[];
  /** Library category filters (0 or more). */
  themes?: string[];
  /** Display-only tags (never used for filtering). */
  labels?: string[];
}

export interface JojoDatasetCapabilities {
  pdf?: boolean;
  text?: boolean;
  ebook?: boolean;
  search?: boolean;
  ai?: boolean;
}

export interface JojoPeriodicalDisplayConfig {
  issueScheme: "calendar-date" | "group-issue";
  defaultItemKey?: string;
  resolutionControl?: boolean;
  enableTextLayer?: boolean;
}

export interface JojoAdaptiveCalendarMembers {
  months?: string[];
  ranges?: [string, string][];
  dates?: string[];
}

export interface JojoAdaptiveCalendar {
  format: "adaptive-calendar/1";
  startDate: string;
  endDate: string;
  default: "available";
  years: Record<string, { include: JojoAdaptiveCalendarMembers } | { exclude: JojoAdaptiveCalendarMembers }>;
}

export interface JojoPeriodicalAvailability {
  formatVersion: "jojo-periodical-availability/1";
  text: JojoAdaptiveCalendar;
  pdf: JojoAdaptiveCalendar;
}

export interface JojoItemAvailability {
  text: JojoContentState;
  pdf: JojoContentState;
}

export interface JojoCatalogEntry {
  datasetId: string;
  type: JojoDatasetType;
  title: string;
  language: string;
  description?: string;
  authors?: string[];
  publisher?: string;
  yearsLabel?: string;
  yearRange?: [number, number | null];
  coverObject?: string;
  coverSha256?: string;
  sortWeight?: number;
  tags?: JojoDatasetTags;
  capabilities?: JojoDatasetCapabilities;
  periodical?: JojoPeriodicalDisplayConfig;
  itemCount?: number;
  indexObject: string;
  /** Only an explicit true exposes this Dataset to AI retrieval. */
  aiEnabled?: boolean;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
}

export interface JojoCatalog {
  formatVersion: "jojo-catalog/1";
  revision: number;
  updatedAt: string;
  datasets: JojoCatalogEntry[];
}

export interface JojoDatasetItemSummary {
  itemId: string;
  itemKey: string;
  type: JojoItemType;
  order: number;
  title: string;
  groupLabel?: string;
  issueLabel?: string;
  publishedDate?: string;
  availability?: JojoItemAvailability;
  manifestObject: string;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
}

export interface JojoDatasetIndex {
  formatVersion: "jojo-delivery-index/1";
  revision: number;
  datasetId: string;
  type: JojoDatasetType;
  title: string;
  language: string;
  description?: string;
  authors?: string[];
  publisher?: string;
  yearsLabel?: string;
  yearRange?: [number, number | null];
  coverObject?: string;
  coverSha256?: string;
  sortWeight?: number;
  tags?: JojoDatasetTags;
  capabilities?: JojoDatasetCapabilities;
  periodical?: JojoPeriodicalDisplayConfig;
  /** Only an explicit true exposes this Dataset to AI retrieval. */
  aiEnabled?: boolean;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
  availability?: JojoItemAvailability | JojoPeriodicalAvailability;
  items?: JojoDatasetItemSummary[];
  itemPath?: string;
}

export interface JojoCanonicalDataset {
  formatVersion: "jojo-dataset/1";
  datasetId: string;
  type: JojoDatasetType;
  title: string;
  language: string;
  /** Only an explicit true exposes this Dataset to AI retrieval. */
  aiEnabled?: boolean;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
  description?: string;
  authors?: string[];
  publisher?: string;
  yearsLabel?: string;
  yearRange?: [number, number | null];
  sortWeight?: number;
  tags?: JojoDatasetTags;
  capabilities?: JojoDatasetCapabilities;
  periodical?: JojoPeriodicalDisplayConfig;
  itemPath: string;
  availability?: JojoPeriodicalAvailability;
  items?: JojoDatasetItemSummary[];
}

export interface JojoBody {
  format: "html" | "text";
  profile?: "jojo-semantic-html/1";
  value: string;
}

export interface JojoTocNode {
  id: string;
  order: number;
  title: string;
  targetId?: string;
  anchorId?: string;
  children?: JojoTocNode[];
}

export interface JojoObjectDescriptor {
  object: string;
  size: number;
  sha256: string;
}

export interface JojoChapterDescriptor extends JojoObjectDescriptor {
  id: string;
  order: number;
  title: string;
  characterCount: number;
}

export interface JojoArticleDescriptor {
  id: string;
  order: number;
  title: string;
  authors?: string[];
  page?: number;
  pageLabel?: string;
  characterCount: number;
  status: JojoArticleContentState;
  object: string | null;
  size?: number;
  sha256?: string;
}

export interface JojoCarouselAssetPresentation {
  type: "carousel";
  id: string;
  order: number;
  total: number;
}

export type JojoAssetPresentation = JojoCarouselAssetPresentation;

export interface JojoAssetDescriptor extends JojoObjectDescriptor {
  id: string;
  type: JojoAssetType;
  role?: string;
  mediaType: string;
  title?: string | null;
  alt?: string | null;
  caption?: string | null;
  width?: number;
  height?: number;
  durationSeconds?: number;
  posterAssetId?: string;
  transcript?: string;
  presentation?: JojoAssetPresentation;
}

export interface JojoExportDescriptor extends JojoObjectDescriptor {
  id: string;
  format: "epub" | "pdf";
  mediaType: string;
  fileName: string;
}

export interface JojoBookSearchDescriptor extends JojoObjectDescriptor {
  format: "text";
  profile: "jojo-book-search/1";
}

export interface JojoBookSearchBlock {
  targetId: string;
  anchorId?: string;
  order: number;
  text: string;
}

export interface JojoBookSearchIndex {
  formatVersion: "jojo-book-search/1";
  itemId: string;
  blocks: JojoBookSearchBlock[];
}

export interface JojoContentStats {
  chapterCount?: number;
  articleCount?: number;
  availableArticleCount?: number;
  missingArticleCount?: number;
  rejectedArticleCount?: number;
  characterCount: number;
  canonicalCompressedSize?: number;
}

export interface JojoItemManifest {
  formatVersion: "jojo-item-manifest/1";
  revision: number;
  itemId: string;
  datasetId: string;
  type: JojoItemType;
  title: string;
  language: string;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
  availability?: JojoItemAvailability;
  identifiers?: Record<string, string | null>;
  metadata: Record<string, unknown>;
  content: {
    schema: "jojo-content/book/1" | "jojo-content/newspaper/1" | "jojo-content/magazine/1";
    toc?: JojoTocNode[];
    chapters?: JojoChapterDescriptor[];
    pages?: JojoCanonicalPage[];
    articles?: JojoArticleDescriptor[];
    placements?: JojoCanonicalPlacement[];
  };
  contentStats: JojoContentStats;
  search?: JojoBookSearchDescriptor;
  assets: JojoAssetDescriptor[];
  exports: JojoExportDescriptor[];
}

export interface JojoAnnotation {
  id: string;
  targetId: string;
  anchorId?: string;
  kind: "editor-note" | "endnote" | "footnote";
  label?: string;
  body: JojoBody;
}

export interface JojoFragment {
  formatVersion: "jojo-fragment/1";
  itemId: string;
  fragmentId: string;
  type: "article" | "chapter";
  order: number;
  title: string;
  status?: JojoArticleContentState;
  body: JojoBody;
  assetRefs: string[];
  annotations: JojoAnnotation[];
}

export interface JojoCanonicalChapter {
  id: string;
  order: number;
  title: string;
  body: JojoBody;
  assetRefs: string[];
}

export interface JojoCanonicalPage {
  id: string;
  order: number;
  number: number | null;
  label: string;
  title: string | null;
  assetRefs: string[];
}

export interface JojoCanonicalArticle {
  id: string;
  order: number;
  title: string;
  authors: string[];
  contentState?: JojoArticleContentState;
  body: JojoBody;
  assetRefs: string[];
}

export interface JojoCanonicalPlacement {
  id: string;
  pageId: string;
  articleId: string;
  order: number;
  role: "complete" | "start" | "continue";
}

export interface JojoCanonicalAsset extends Omit<JojoAssetDescriptor, "object"> {
  path: string;
  sourceUrl?: string;
}

export interface JojoCanonicalItem {
  formatVersion: "jojo-item/1";
  revision: number;
  itemId: string;
  datasetId: string;
  type: JojoItemType;
  title: string;
  language: string;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
  availability?: JojoItemAvailability;
  identifiers: Record<string, string | null>;
  metadata: Record<string, unknown>;
  content: {
    schema: "jojo-content/book/1";
    toc: JojoTocNode[];
    chapters: JojoCanonicalChapter[];
  } | {
    schema: "jojo-content/newspaper/1" | "jojo-content/magazine/1";
    pages: JojoCanonicalPage[];
    articles: JojoCanonicalArticle[];
    placements: JojoCanonicalPlacement[];
  };
  assets: JojoCanonicalAsset[];
  annotations: JojoAnnotation[];
  provenance: Record<string, unknown>;
  extensions: Record<string, unknown>;
}
