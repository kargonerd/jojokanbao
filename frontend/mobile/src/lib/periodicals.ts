import {
  ARCHIVE_PUBLICATIONS,
  applyStarterDatasetCuration,
  resolveCuratedDatasetTags,
  resolveDatasetCapabilities,
  type ArchivePublicationSummary,
  type JojoCatalogEntry,
  type JojoDatasetCapabilities,
  type JojoDatasetTags,
  type JojoPeriodicalDisplayConfig,
} from "@jojo/content";
import { loadMobileDatasetCover, loadRawMobileCatalog } from "./contentClient";

export { loadMobileDatasetCover };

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
    if (entry.publicationStatus === "draft") continue;
    if (entry.type !== "newspaper" && entry.type !== "magazine") continue;
    const known = byKnown.get(entry.datasetId);
    const curated = applyStarterDatasetCuration(entry);
    const kind = entry.type === "newspaper" ? "报纸" : "杂志";
    const defaultIssueId = entry.periodical?.defaultItemKey || known?.defaultIssueId || "";
    byId.set(entry.datasetId, {
      id: entry.datasetId,
      datasetId: entry.datasetId,
      title: entry.title || known?.title || entry.datasetId,
      englishTitle: known?.englishTitle || entry.datasetId.toUpperCase(),
      years: curated.yearsLabel || known?.years || "",
      kind,
      type: entry.type,
      defaultIssueId,
      indexObject: entry.indexObject,
      description: curated.description,
      publisher: entry.publisher,
      yearsLabel: curated.yearsLabel || known?.years,
      yearRange: curated.yearRange,
      coverObject: entry.coverObject,
      coverSha256: entry.coverSha256,
      sortWeight: curated.sortWeight,
      aiEnabled: entry.aiEnabled,
      tags: resolveCuratedDatasetTags(entry),
      capabilities: resolveDatasetCapabilities(curated),
      periodical: entry.periodical,
    });
  }

  for (const known of ARCHIVE_PUBLICATIONS) {
    if (byId.has(known.id)) continue;
    const yearMatch = known.years.match(/^(\d{4})/);
    const yearRange: [number, number | null] | undefined = yearMatch ? [Number(yearMatch[1]), null] : undefined;
    const curatedKnown = applyStarterDatasetCuration({ datasetId: known.id, type: known.type, yearRange, yearsLabel: known.years });
    byId.set(known.id, {
      ...known,
      datasetId: known.id,
      indexObject: `content/newspapers/${known.id}/index.jox`,
      yearsLabel: curatedKnown.yearsLabel || known.years,
      yearRange: curatedKnown.yearRange,
      description: curatedKnown.description,
      sortWeight: curatedKnown.sortWeight,
      tags: resolveCuratedDatasetTags({ datasetId: known.id, type: known.type, yearRange: curatedKnown.yearRange, yearsLabel: curatedKnown.yearsLabel }),
      capabilities: resolveDatasetCapabilities(curatedKnown),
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
