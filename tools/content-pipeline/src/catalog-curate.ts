import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  gunzipJoxJson,
  parseYearRangeLabel,
  transformJoxBytes,
  type JojoCatalog,
  type JojoCatalogEntry,
  type JojoDatasetCapabilities,
  type JojoDatasetIndex,
  type JojoDatasetTags,
  type JojoDatasetType,
  type JojoPeriodicalDisplayConfig,
} from "@jojo/content";

export interface CatalogCurationEntry {
  type?: JojoDatasetType;
  title?: string;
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
  aiEnabled?: boolean;
  indexObject?: string;
}

export interface CatalogCurationFile {
  formatVersion: "jojo-catalog-curation/1";
  datasets: Record<string, CatalogCurationEntry>;
}

export type CatalogCurationMap = Record<string, CatalogCurationEntry>;

export async function loadCatalogCuration(filePath: string): Promise<CatalogCurationMap> {
  const raw = JSON.parse(await readFile(filePath, "utf8")) as Partial<CatalogCurationFile>;
  if (!raw || typeof raw !== "object" || !raw.datasets || typeof raw.datasets !== "object") {
    throw new Error(`Invalid catalog curation file: ${filePath}`);
  }
  return raw.datasets;
}

function normalizedCurationTags(
  curation: CatalogCurationEntry,
  existingTags: JojoDatasetTags | undefined,
): JojoDatasetTags | undefined {
  const types = curation.tags?.types ?? existingTags?.types;
  const themes = curation.tags?.themes !== undefined ? curation.tags.themes : existingTags?.themes;
  const labels = curation.tags?.labels !== undefined ? curation.tags.labels : existingTags?.labels;
  if (!types?.length && !themes?.length && !labels?.length) return undefined;
  return {
    ...(types?.length ? { types } : {}),
    ...(themes?.length ? { themes } : {}),
    ...(labels?.length ? { labels } : {}),
  };
}

export function applyCatalogCurationToEntry(
  entry: JojoCatalogEntry,
  curation?: CatalogCurationEntry,
): JojoCatalogEntry {
  if (!curation) return entry;
  const yearsLabel = curation.yearsLabel ?? entry.yearsLabel;
  const yearRange = curation.yearRange ?? entry.yearRange ?? parseYearRangeLabel(yearsLabel);
  const tags = normalizedCurationTags(curation, entry.tags);
  const capabilities = curation.capabilities || entry.capabilities
    ? { ...entry.capabilities, ...curation.capabilities }
    : undefined;
  const periodical = curation.periodical && entry.periodical
    ? { ...entry.periodical, ...curation.periodical }
    : (curation.periodical ?? entry.periodical);
  const aiEnabled = curation.aiEnabled ?? curation.capabilities?.ai ?? entry.aiEnabled;
  return {
    ...entry,
    ...(curation.title ? { title: curation.title } : {}),
    ...(curation.type ? { type: curation.type } : {}),
    ...(curation.description !== undefined ? { description: curation.description } : {}),
    ...(curation.authors ? { authors: curation.authors } : {}),
    ...(curation.publisher ? { publisher: curation.publisher } : {}),
    ...(yearsLabel ? { yearsLabel } : {}),
    ...(yearRange ? { yearRange } : {}),
    ...(curation.coverObject ? { coverObject: curation.coverObject } : {}),
    ...(curation.coverSha256 ? { coverSha256: curation.coverSha256 } : {}),
    ...(curation.sortWeight !== undefined ? { sortWeight: curation.sortWeight } : {}),
    ...(tags ? { tags } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(periodical ? { periodical } : {}),
    ...(aiEnabled !== undefined ? { aiEnabled } : {}),
  };
}

export function applyCatalogCurationToIndex(
  index: JojoDatasetIndex,
  curation?: CatalogCurationEntry,
): JojoDatasetIndex {
  if (!curation) return index;
  const yearsLabel = curation.yearsLabel ?? index.yearsLabel;
  const yearRange = curation.yearRange ?? index.yearRange ?? parseYearRangeLabel(yearsLabel);
  const tags = normalizedCurationTags(curation, index.tags);
  const capabilities = curation.capabilities || index.capabilities
    ? { ...index.capabilities, ...curation.capabilities }
    : undefined;
  const periodical = curation.periodical && index.periodical
    ? { ...index.periodical, ...curation.periodical }
    : (curation.periodical ?? index.periodical);
  const aiEnabled = curation.aiEnabled ?? curation.capabilities?.ai ?? index.aiEnabled;
  return {
    ...index,
    ...(curation.title ? { title: curation.title } : {}),
    ...(curation.type ? { type: curation.type } : {}),
    ...(curation.description !== undefined ? { description: curation.description } : {}),
    ...(curation.authors ? { authors: curation.authors } : {}),
    ...(curation.publisher ? { publisher: curation.publisher } : {}),
    ...(yearsLabel ? { yearsLabel } : {}),
    ...(yearRange ? { yearRange } : {}),
    ...(curation.coverObject ? { coverObject: curation.coverObject } : {}),
    ...(curation.coverSha256 ? { coverSha256: curation.coverSha256 } : {}),
    ...(curation.sortWeight !== undefined ? { sortWeight: curation.sortWeight } : {}),
    ...(tags ? { tags } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(periodical ? { periodical } : {}),
    ...(aiEnabled !== undefined ? { aiEnabled } : {}),
  };
}

export function sortCatalogEntries(entries: readonly JojoCatalogEntry[]): JojoCatalogEntry[] {
  return [...entries].sort((left, right) => (
    ((right.sortWeight ?? 0) - (left.sortWeight ?? 0))
    || left.title.localeCompare(right.title, "zh-CN")
  ));
}

async function readJoxOptional<T>(root: string, objectKey: string): Promise<T | undefined> {
  try {
    return await gunzipJoxJson<T>(
      new Uint8Array(await readFile(path.join(root, ...objectKey.split("/")))),
      objectKey,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeJox(root: string, objectKey: string, value: unknown): Promise<void> {
  const compressed = gzipSync(Buffer.from(`${JSON.stringify(value)}\n`, "utf8"), { level: 9 });
  const output = path.join(root, ...objectKey.split("/"));
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, transformJoxBytes(compressed, objectKey));
}

/**
 * Patch `catalog.jox` and any matching local `index.jox` files from a curation
 * registry without rebuilding chapters, EPUBs, or PDF payloads.
 */
export async function curateDeliveryCatalog(input: {
  deliveryRoot: string;
  curationPath: string;
  outputRoot?: string;
  updatedAt?: string;
}): Promise<{ datasets: number; curatedDatasets: number; indexesUpdated: number }> {
  const outputRoot = input.outputRoot ?? input.deliveryRoot;
  const curations = await loadCatalogCuration(input.curationPath);
  const catalog = await readJoxOptional<JojoCatalog>(input.deliveryRoot, "catalog.jox");
  if (!catalog) {
    throw new Error(`Missing catalog.jox in ${input.deliveryRoot}`);
  }

  let curatedDatasets = 0;
  let indexesUpdated = 0;
  const nextDatasets = sortCatalogEntries(
    catalog.datasets.map((entry) => {
      const curation = curations[entry.datasetId];
      if (curation) curatedDatasets += 1;
      return applyCatalogCurationToEntry(entry, curation);
    }),
  );

  for (const entry of nextDatasets) {
    const curation = curations[entry.datasetId];
    if (!curation) continue;
    const index = await readJoxOptional<JojoDatasetIndex>(input.deliveryRoot, entry.indexObject);
    if (!index) continue;
    const nextIndex = applyCatalogCurationToIndex(index, curation);
    await writeJox(outputRoot, entry.indexObject, {
      ...nextIndex,
      revision: nextIndex.revision + 1,
    });
    indexesUpdated += 1;
  }

  const nextCatalog: JojoCatalog = {
    formatVersion: "jojo-catalog/1",
    revision: catalog.revision + 1,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    datasets: nextDatasets,
  };
  await writeJox(outputRoot, "catalog.jox", nextCatalog);
  return { datasets: nextDatasets.length, curatedDatasets, indexesUpdated };
}
