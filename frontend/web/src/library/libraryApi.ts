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
  tags: Required<JojoDatasetTags>;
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
    yearRange,
    yearsLabel,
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

function pickAvailableDateInYear(calendar: JojoAdaptiveCalendar, year: number): string {
  const startYear = Number(calendar.startDate.slice(0, 4));
  const endYear = Number(calendar.endDate.slice(0, 4));
  const startMonth = year === startYear ? Number(calendar.startDate.slice(5, 7)) : 1;
  const endMonth = year === endYear ? Number(calendar.endDate.slice(5, 7)) : 12;
  for (let month = startMonth; month <= endMonth; month += 1) {
    const startDay = year === startYear && month === startMonth ? Number(calendar.startDate.slice(8, 10)) : 1;
    const endDay = year === endYear && month === endMonth ? Number(calendar.endDate.slice(8, 10)) : 31;
    for (let day = startDay; day <= Math.min(endDay, 31); day += 1) {
      const candidate = `${year}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
      if (isAdaptiveCalendarDateAvailable(calendar, candidate)) return candidate;
    }
  }
  return "";
}

export function calendarYearLinks(
  calendar: JojoAdaptiveCalendar | null,
): Array<{ year: string; issueId: string }> {
  if (!calendar) return [];
  const startYear = Number(calendar.startDate.slice(0, 4));
  const endYear = Number(calendar.endDate.slice(0, 4));
  if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear < startYear) return [];
  const links: Array<{ year: string; issueId: string }> = [];
  for (let year = startYear; year <= endYear; year += 1) {
    const issueId = pickAvailableDateInYear(calendar, year);
    if (issueId) links.push({ year: String(year), issueId });
  }
  return links;
}

const THEME_BADGE_TONES: Readonly<Record<string, string>> = {
  "时政新闻": "is-tone-red",
  "国际外事": "is-tone-indigo",
  "文学艺术": "is-tone-ochre",
  "党史与文献": "is-tone-umber",
  "马列经典": "is-tone-plum",
  "哲学思想": "is-tone-teal",
  "政治经济学": "is-tone-green",
};

export function themeBadgeToneClass(theme: string): string {
  return THEME_BADGE_TONES[theme] ?? "is-tone-neutral";
}

export function formatCardSecondaryTag(
  capabilities: JojoDatasetCapabilities,
  type: JojoDatasetType,
  types: readonly string[],
): string {
  if (type === "newspaper" || type === "magazine") {
    const typeLabel = types.length > 1 ? "期刊 · 图书" : (types[0] || (type === "newspaper" ? "报纸" : "期刊"));
    if (capabilities.pdf && capabilities.text) return `${typeLabel} · 双轨`;
    if (capabilities.text && !capabilities.pdf) return `${typeLabel} · 纯文本`;
    return typeLabel;
  }
  if (capabilities.ebook && capabilities.pdf) return "电子书 + 影印";
  if (capabilities.pdf && !capabilities.ebook) return "原版影印";
  return types.length > 1 ? types.join(" · ") : "电子书";
}

export function formatCapabilitiesLabel(capabilities: JojoDatasetCapabilities, type: JojoDatasetType): string {
  if (capabilities.ebook && capabilities.pdf) return "电子书 + 影印";
  if (capabilities.ebook) return "电子书";
  if (capabilities.pdf && capabilities.text) return "双轨（影印 + 全文）";
  if (capabilities.text && !capabilities.pdf) return "纯文本";
  if (capabilities.pdf) return "原版影印";
  return type === "newspaper" || type === "magazine" ? "原版影印" : "电子书";
}

export function isItemVisible(
  item: Pick<LibraryCatalogItem, "publicationStatus" | "access" | "librarySource">,
  signedIn: boolean,
  enabledSources: readonly LibrarySourceId[],
): boolean {
  return isLibraryBookVisible(item, signedIn, enabledSources);
}
