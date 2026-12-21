import {
  ARCHIVE_EARLIEST_ISSUE_ID,
  ARCHIVE_PUBLICATION_BY_ID,
  ARCHIVE_PUBLICATION_NAMES,
  SEARCH_PERIOD_PRESETS,
  asJojoDatasetIndex,
  asJojoItemManifest,
  getArchiveSearchPublications,
  getLatestRmrbAvailableDate,
  isAdaptiveCalendarDateAvailable,
  isLibraryBookVisible,
  isTimesNewsDataset,
  libraryBookPolicy,
  parseYearRangeLabel,
  resolveDatasetCapabilities,
  resolveDatasetTags,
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
  type SearchPeriodPreset,
} from "@jojo/content";
import type { DatePickerShortcut } from "@jojo/ui";
import { archiveClient } from "../archive/archiveClient";
import { loadCatalog, type LoadedItem } from "../rag/content";
import type { PeriodicalEntry } from "./catalog";
export { cachedDatasetCoverUrl, loadDatasetCoverUrl } from "./datasetCover";

export const PERIODICAL_BOOKSHELF_ITEM_ID = "periodical";

export function isPeriodicalBookshelfEntry(
  entry: { datasetId: string; itemId: string },
  catalogEntry?: Pick<JojoCatalogEntry, "type">,
): boolean {
  if (catalogEntry) return catalogEntry.type === "newspaper" || catalogEntry.type === "magazine";
  return entry.itemId === PERIODICAL_BOOKSHELF_ITEM_ID || entry.datasetId in ARCHIVE_PUBLICATION_BY_ID;
}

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
  const yearsLabel = entry.yearsLabel ?? periodicalFallback?.years;
  const yearRange = entry.yearRange ?? parseYearRangeLabel(yearsLabel);
  const tags = resolveDatasetTags({
    type: entry.type,
    tags: entry.tags,
  });
  const baseCapabilities = resolveDatasetCapabilities({
    datasetId: entry.datasetId,
    type: entry.type,
    capabilities: entry.capabilities,
    aiEnabled: entry.aiEnabled,
  });
  const envSearchEnabled = entry.capabilities?.search === undefined
    && (entry.type === "newspaper" || entry.type === "magazine")
    && getArchiveSearchPublications(import.meta.env.VITE_ARCHIVE_SEARCH_DATASETS)
      .some((pub) => pub.id === entry.datasetId);
  const capabilities = envSearchEnabled
    ? { ...baseCapabilities, search: true }
    : baseCapabilities;
  return {
    ...entry,
    title: entry.title || periodicalFallback?.title || entry.datasetId,
    description: entry.description,
    yearsLabel,
    yearRange,
    sortWeight: entry.sortWeight ?? 0,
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
    if (raw.publicationStatus === "draft" || isTimesNewsDataset(raw)) continue;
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

const PRE_ARCHIVE_DATE_PERIOD_PRESETS: readonly SearchPeriodPreset[] = [
  { value: "party-founding", label: "建党与早期", startDate: "19150101", endDate: "19270731" },
  { value: "agrarian-anti-japanese", label: "土地革命与抗战", startDate: "19270801", endDate: "19450902" },
];

function formatCompactIso(dateStr: string): string {
  return dateStr.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

function firstAvailableCalendarDateFrom(
  calendar: JojoAdaptiveCalendar,
  fromDateStr: string,
  maxScanDays = 400,
): string {
  const startIso = formatCompactIso(fromDateStr);
  const start = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${calendar.endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return fromDateStr;
  }
  const cursor = new Date(start.getTime());
  const maxTime = Math.min(end.getTime(), start.getTime() + maxScanDays * 86_400_000);
  while (cursor.getTime() <= maxTime) {
    const candidate = [
      String(cursor.getUTCFullYear()),
      String(cursor.getUTCMonth() + 1).padStart(2, "0"),
      String(cursor.getUTCDate()).padStart(2, "0"),
    ].join("");
    if (isAdaptiveCalendarDateAvailable(calendar, candidate)) return candidate;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return fromDateStr;
}

export function earliestAvailableCalendarDate(
  calendar: JojoAdaptiveCalendar | null,
): string {
  if (!calendar) return "";
  const compactStart = calendar.startDate.replaceAll("-", "");
  if (!/^\d{8}$/.test(compactStart)) return "";
  return firstAvailableCalendarDateFrom(calendar, compactStart);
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

export function buildNewspaperDateShortcuts(
  calendar: JojoAdaptiveCalendar | null,
): DatePickerShortcut[] {
  if (!calendar) return [];
  const latest = latestAvailableCalendarDate(calendar);
  const earliest = earliestAvailableCalendarDate(calendar);
  if (!latest || !earliest) return [];

  const shortcuts: DatePickerShortcut[] = [
    { value: "latest", label: "最新一期", date: latest, title: formatCompactIso(latest) },
  ];
  if (earliest !== latest) {
    shortcuts.push({ value: "earliest", label: "最早一期", date: earliest, title: formatCompactIso(earliest) });
  }

  for (const period of [...PRE_ARCHIVE_DATE_PERIOD_PRESETS, ...SEARCH_PERIOD_PRESETS]) {
    const effectiveStart = period.value === "new-democratic" && earliest < ARCHIVE_EARLIEST_ISSUE_ID
      ? "19450903"
      : period.startDate;
    const effectiveEnd = period.endDate || latest;
    if (effectiveEnd < earliest || effectiveStart > latest) continue;
    const clampedStart = effectiveStart < earliest ? earliest : effectiveStart;
    const clampedEnd = effectiveEnd > latest ? latest : effectiveEnd;
    if (clampedEnd < clampedStart) continue;
    const jumpDate = firstAvailableCalendarDateFrom(calendar, clampedStart);
    shortcuts.push({
      value: period.value,
      label: period.label,
      date: jumpDate,
      title: `${formatCompactIso(clampedStart)} 至 ${formatCompactIso(clampedEnd)}`,
      viewOnly: true,
    });
  }

  return shortcuts;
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
