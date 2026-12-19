import {
  ARCHIVE_PUBLICATION_BY_ID,
  ARCHIVE_PUBLICATION_NAMES,
  applyStarterDatasetCuration,
  asJojoDatasetIndex,
  asJojoItemManifest,
  getLatestRmrbAvailableDate,
  isAdaptiveCalendarDateAvailable,
  isLibraryBookVisible,
  libraryBookPolicy,
  resolveCuratedDatasetTags,
  resolveDatasetCapabilities,
  resolveJoxObject,
  type ArchivePublicationName,
  type JojoAdaptiveCalendar,
  type JojoCatalogEntry,
  type JojoContentAccess,
  type JojoDatasetCapabilities,
  type JojoDatasetIndex,
  type JojoDatasetItemSummary,
  type JojoDatasetTags,
  type JojoDatasetType,
  type JojoItemManifest,
  type JojoPeriodicalDisplayConfig,
  type JojoPublicationStatus,
  type LibrarySourceId,
  type NormalizedDatasetTags,
} from "@jojo/content";
import { archiveClient } from "../archive/archiveClient";
import { loadCatalog, type LoadedItem } from "../rag/content";
import type { PeriodicalEntry } from "./catalog";
export { cachedDatasetCoverUrl, loadDatasetCoverUrl } from "./datasetCover";

export interface LibraryCatalogItem {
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
  tags: NormalizedDatasetTags;
  capabilities: Required<JojoDatasetCapabilities>;
  periodical?: JojoPeriodicalDisplayConfig;
  itemCount?: number;
  indexObject: string;
  aiEnabled?: boolean;
  publicationStatus?: JojoPublicationStatus;
  access?: JojoContentAccess;
  librarySource?: LibrarySourceId;
  fallbackImage?: string;
  defaultIssueId?: string;
}

export interface LoadedLibraryDetail {
  entry: LibraryCatalogItem;
  index: JojoDatasetIndex & { items: JojoDatasetItemSummary[] };
  items: JojoDatasetItemSummary[];
  pdfCalendar: JojoAdaptiveCalendar | null;
  textCalendar: JojoAdaptiveCalendar | null;
}

function normalizeEntry(
  entry: JojoCatalogEntry,
  periodicalFallback?: PeriodicalEntry,
): LibraryCatalogItem {
  const curated = applyStarterDatasetCuration(entry);
  const yearsLabel = curated.yearsLabel ?? periodicalFallback?.years;
  const yearRange = curated.yearRange;
  const tags = resolveCuratedDatasetTags({
    datasetId: entry.datasetId,
    type: entry.type,
    tags: entry.tags,
  });
  const capabilities = resolveDatasetCapabilities({
    type: entry.type,
    capabilities: curated.capabilities,
    aiEnabled: entry.aiEnabled,
  });
  return {
    ...entry,
    title: entry.title || periodicalFallback?.title || entry.datasetId,
    description: curated.description,
    yearsLabel,
    yearRange,
    sortWeight: curated.sortWeight ?? 0,
    tags,
    capabilities,
    fallbackImage: periodicalFallback?.image,
    defaultIssueId: entry.periodical?.defaultItemKey ?? periodicalFallback?.defaultIssueId,
  };
}

export function buildLibraryCatalog(
  catalogDatasets: readonly JojoCatalogEntry[],
  periodicalsFallback: readonly PeriodicalEntry[] = [],
): LibraryCatalogItem[] {
  const includePeriodicals = periodicalsFallback.length > 0;
  const fallbackById = new Map(periodicalsFallback.map((entry) => [entry.id as string, entry]));
  const seen = new Set<string>();
  const items: LibraryCatalogItem[] = [];

  for (const raw of catalogDatasets) {
    if (raw.publicationStatus === "draft") continue;
    const isPeriodical = raw.type === "newspaper" || raw.type === "magazine";
    if (!includePeriodicals && isPeriodical) continue;
    seen.add(raw.datasetId);
    items.push(normalizeEntry(raw, fallbackById.get(raw.datasetId)));
  }

  if (includePeriodicals) {
    for (const fallback of periodicalsFallback) {
      if (seen.has(fallback.id)) continue;
      const summary = ARCHIVE_PUBLICATION_NAMES.includes(fallback.id as ArchivePublicationName)
        ? ARCHIVE_PUBLICATION_BY_ID[fallback.id as ArchivePublicationName]
        : undefined;
      const type: JojoDatasetType = (summary?.type ?? (fallback.kind === "报纸" ? "newspaper" : "magazine"));
      items.push(normalizeEntry({
        datasetId: fallback.id,
        type,
        title: fallback.title,
        language: "zh-CN",
        indexObject: `content/newspapers/${fallback.id}/index.jox`,
        yearsLabel: fallback.years,
        periodical: {
          issueScheme: type === "newspaper" ? "calendar-date" : "group-issue",
          defaultItemKey: fallback.defaultIssueId,
        },
        publicationStatus: "published",
        access: "public",
      }, fallback));
    }
  }

  return items.sort((left, right) => {
    const weightDiff = (right.sortWeight ?? 0) - (left.sortWeight ?? 0);
    return weightDiff !== 0 ? weightDiff : left.title.localeCompare(right.title, "zh-CN");
  });
}

export async function loadLibraryCatalog(
  periodicalsFallback: readonly PeriodicalEntry[] = [],
): Promise<LibraryCatalogItem[]> {
  const catalog = await loadCatalog();
  return buildLibraryCatalog(catalog.datasets, periodicalsFallback);
}

export async function loadLibraryDatasetDetail(entry: LibraryCatalogItem): Promise<LoadedLibraryDetail> {
  const rawIndex = await archiveClient.fetchJson<unknown>(entry.indexObject);
  const index = asJojoDatasetIndex(rawIndex);
  if (index.datasetId !== entry.datasetId) {
    throw new Error("馆藏索引不匹配");
  }
  const items = (index.items ?? [])
    .filter((item) => item.publicationStatus !== "draft")
    .map((item) => ({ ...item, ...libraryBookPolicy(entry, index, item) }))
    .sort((left, right) => left.order - right.order || left.itemKey.localeCompare(right.itemKey));
  const availability = index.availability && "formatVersion" in index.availability
    ? index.availability
    : null;
  return {
    entry,
    index,
    items,
    pdfCalendar: availability?.pdf?.format === "adaptive-calendar/1" ? availability.pdf : null,
    textCalendar: availability?.text?.format === "adaptive-calendar/1" ? availability.text : null,
  };
}

export async function loadBookDetailPreview(
  datasetId: string,
  itemKey: string,
): Promise<LoadedItem> {
  const { loadItem } = await import("../rag/content");
  return loadItem(datasetId, itemKey);
}

export async function downloadBookDetailExport(
  loaded: LoadedItem,
  exportId: string,
): Promise<void> {
  const { downloadExport } = await import("../rag/content");
  return downloadExport(loaded, exportId);
}

export async function loadItemManifestDirect(
  entry: LibraryCatalogItem,
  item: JojoDatasetItemSummary,
): Promise<JojoItemManifest> {
  const objectKey = resolveJoxObject(entry.indexObject, item.manifestObject);
  return asJojoItemManifest(await archiveClient.fetchJson<unknown>(objectKey));
}

export function defaultPeriodicalRouteIssue(
  entry: Pick<LibraryCatalogItem, "datasetId" | "defaultIssueId" | "periodical" | "type">,
  detail?: Pick<LoadedLibraryDetail, "items" | "pdfCalendar" | "textCalendar"> | null,
): string {
  if (entry.periodical?.defaultItemKey) return entry.periodical.defaultItemKey;
  if (entry.defaultIssueId) return entry.defaultIssueId;
  if (entry.datasetId === "rmrb") return getLatestRmrbAvailableDate();
  if (entry.datasetId in ARCHIVE_PUBLICATION_BY_ID) {
    return ARCHIVE_PUBLICATION_BY_ID[entry.datasetId as ArchivePublicationName].defaultIssueId;
  }
  const firstItem = detail?.items[0]?.itemKey;
  if (firstItem) return firstItem;
  const calEnd = detail?.pdfCalendar?.endDate || detail?.textCalendar?.endDate;
  if (calEnd) return calEnd.replaceAll("-", "");
  return "";
}

export function latestAvailableCalendarDate(
  calendar: JojoAdaptiveCalendar | null,
): string {
  if (!calendar) return "";
  const endDate = new Date(`${calendar.endDate}T00:00:00Z`);
  const startDate = new Date(`${calendar.startDate}T00:00:00Z`);
  if (Number.isNaN(endDate.getTime()) || Number.isNaN(startDate.getTime()) || endDate < startDate) {
    return "";
  }
  const cursor = new Date(endDate.getTime());
  const minTime = Math.max(startDate.getTime(), endDate.getTime() - 400 * 86_400_000);
  while (cursor.getTime() >= minTime) {
    const candidate = [
      String(cursor.getUTCFullYear()),
      String(cursor.getUTCMonth() + 1).padStart(2, "0"),
      String(cursor.getUTCDate()).padStart(2, "0"),
    ].join("");
    if (isAdaptiveCalendarDateAvailable(calendar, candidate)) return candidate;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return calendar.endDate.replaceAll("-", "");
}

const THEME_BADGE_TONES: Readonly<Record<string, string>> = {
  "马列毛经典": "is-tone-red",
  "党史文献": "is-tone-umber",
  "人物传记": "is-tone-plum",
  "哲学": "is-tone-teal",
  "政治经济学": "is-tone-green",
  "文学": "is-tone-ochre",
  "国际外事": "is-tone-indigo",
};

export function themeBadgeToneClass(theme: string): string {
  return THEME_BADGE_TONES[theme] ?? "is-tone-neutral";
}

export function isItemVisible(
  item: Pick<LibraryCatalogItem, "publicationStatus" | "access" | "librarySource">,
  signedIn: boolean,
  enabledSources: readonly LibrarySourceId[],
): boolean {
  return isLibraryBookVisible(item, signedIn, enabledSources);
}
