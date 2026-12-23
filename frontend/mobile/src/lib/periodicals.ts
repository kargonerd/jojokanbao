import {
  ARCHIVE_PUBLICATIONS,
  isTimesNewsDataset,
  parseYearRangeLabel,
  resolveDatasetCapabilities,
  resolveDatasetTags,
  type ArchivePublicationSummary,
  type JojoCatalogEntry,
  type JojoDatasetCapabilities,
  type JojoDatasetTags,
  type JojoPeriodicalDisplayConfig,
} from "@jojo/content";
import { invalidateMobileDatasetCover, loadMobileDatasetCover, loadRawMobileCatalog } from "./contentClient";

export { invalidateMobileDatasetCover, loadMobileDatasetCover };

export const PERIODICAL_BOOKSHELF_ITEM_ID = "periodical";

export interface MobilePeriodical extends Omit<ArchivePublicationSummary, "id"> {
  id: string;
  datasetId: string;
  indexObject: string;
  description?: string;
  publisher?: string;
  yearsLabel?: string;
  yearRange?: [number, number | null];
  coverObject?: string;
  coverSha256?: string;
  sortWeight?: number;
  aiEnabled?: boolean;
  tags?: JojoDatasetTags;
  capabilities?: JojoDatasetCapabilities;
  periodical?: JojoPeriodicalDisplayConfig;
}

export function selectPublishedPeriodicals(entries: readonly JojoCatalogEntry[]): MobilePeriodical[] {
  const byKnown = new Map<string, ArchivePublicationSummary>(
    ARCHIVE_PUBLICATIONS.map((item) => [item.id, item]),
  );
  const byId = new Map<string, MobilePeriodical>();

  for (const entry of entries) {
    if (entry.publicationStatus === "draft" || isTimesNewsDataset(entry)) continue;
    if (entry.type !== "newspaper" && entry.type !== "magazine") continue;
    const known = byKnown.get(entry.datasetId);
    const kind = entry.type === "newspaper" ? "报纸" : "杂志";
    const defaultIssueId = entry.periodical?.defaultItemKey || known?.defaultIssueId || "";
    const yearsLabel = entry.yearsLabel || known?.years;
    byId.set(entry.datasetId, {
      id: entry.datasetId,
      datasetId: entry.datasetId,
      title: entry.title || known?.title || entry.datasetId,
      englishTitle: known?.englishTitle || entry.datasetId.toUpperCase(),
      years: yearsLabel || "",
      kind,
      type: entry.type,
      defaultIssueId,
      indexObject: entry.indexObject,
      description: entry.description,
      publisher: entry.publisher,
      yearsLabel,
      yearRange: entry.yearRange ?? parseYearRangeLabel(yearsLabel),
      coverObject: entry.coverObject,
      coverSha256: entry.coverSha256,
      sortWeight: entry.sortWeight,
      aiEnabled: entry.aiEnabled,
      tags: resolveDatasetTags(entry),
      capabilities: resolveDatasetCapabilities(entry),
      periodical: entry.periodical,
    });
  }

  for (const known of ARCHIVE_PUBLICATIONS) {
    if (byId.has(known.id)) continue;
    const yearRange = parseYearRangeLabel(known.years);
    byId.set(known.id, {
      ...known,
      datasetId: known.id,
      indexObject: `content/newspapers/${known.id}/index.jox`,
      yearsLabel: known.years,
      yearRange,
      tags: resolveDatasetTags({ type: known.type }),
      capabilities: resolveDatasetCapabilities({ datasetId: known.id, type: known.type }),
    });
  }

  return Array.from(byId.values()).sort((left, right) => {
    const weightDiff = (right.sortWeight ?? 0) - (left.sortWeight ?? 0);
    return weightDiff !== 0 ? weightDiff : left.title.localeCompare(right.title, "zh-CN");
  });
}

export async function loadMobilePeriodicals(): Promise<MobilePeriodical[]> {
  const catalog = await loadRawMobileCatalog();
  return selectPublishedPeriodicals(catalog.datasets);
}
