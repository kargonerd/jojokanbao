import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  gunzipJoxJson,
  transformJoxBytes,
  type JojoCatalog,
  type JojoDatasetIndex,
} from "@jojo/content";
import {
  applyCatalogCurationToEntry,
  applyCatalogCurationToIndex,
  loadCatalogCuration,
  sortCatalogEntries,
  type CatalogCurationMap,
} from "./catalog-curate";

async function readJox<T>(root: string, objectKey: string): Promise<T | undefined> {
  try {
    return await gunzipJoxJson<T>(
      new Uint8Array(await readFile(path.join(root, ...objectKey.split("/")))),
      objectKey,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeJox(root: string, objectKey: string, value: unknown): Promise<void> {
  const compressed = gzipSync(Buffer.from(`${JSON.stringify(value)}\n`, "utf8"), { level: 9 });
  const output = path.join(root, ...objectKey.split("/"));
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, transformJoxBytes(compressed, objectKey));
}

export async function mergeDeliveryMetadata(input: {
  localRoot: string;
  remoteRoot: string;
  outputRoot: string;
  updatedAt?: string;
  removeDatasetIds?: string[];
  curation?: CatalogCurationMap;
  curationPath?: string;
}): Promise<{ datasets: number; indexes: number }> {
  const local = await readJox<JojoCatalog>(input.localRoot, "catalog.jox");
  if (!local) throw new Error("本次构建缺少 delivery/catalog.jox");
  const remote = await readJox<JojoCatalog>(input.remoteRoot, "catalog.jox");
  const curations = input.curation
    ?? (input.curationPath ? await loadCatalogCuration(input.curationPath) : undefined);

  const entries = new Map((remote?.datasets ?? []).map((entry) => [entry.datasetId, entry]));
  for (const datasetId of input.removeDatasetIds ?? []) entries.delete(datasetId);
  for (const entry of local.datasets) {
    let remoteMatch = entries.get(entry.datasetId);
    for (const [remoteId, remoteEntry] of entries) {
      const bothBooks = [entry.type, remoteEntry.type].every((type) => type === "book" || type === "book-series");
      if (remoteId !== entry.datasetId && bothBooks && remoteEntry.title === entry.title) {
        remoteMatch ??= remoteEntry;
        entries.delete(remoteId);
      }
    }
    const mergedEntry = {
      ...(remoteMatch?.description !== undefined && entry.description === undefined ? { description: remoteMatch.description } : {}),
      ...(remoteMatch?.publisher && !entry.publisher ? { publisher: remoteMatch.publisher } : {}),
      ...(remoteMatch?.coverObject && !entry.coverObject ? { coverObject: remoteMatch.coverObject } : {}),
      ...(remoteMatch?.coverSha256 && !entry.coverSha256 ? { coverSha256: remoteMatch.coverSha256 } : {}),
      ...(remoteMatch?.tags && !entry.tags ? { tags: remoteMatch.tags } : {}),
      ...(remoteMatch?.capabilities && !entry.capabilities ? { capabilities: remoteMatch.capabilities } : {}),
      ...(remoteMatch?.periodical && !entry.periodical ? { periodical: remoteMatch.periodical } : {}),
      ...(remoteMatch?.yearsLabel && !entry.yearsLabel ? { yearsLabel: remoteMatch.yearsLabel } : {}),
      ...(remoteMatch?.yearRange && !entry.yearRange ? { yearRange: remoteMatch.yearRange } : {}),
      ...(remoteMatch?.sortWeight !== undefined && entry.sortWeight === undefined ? { sortWeight: remoteMatch.sortWeight } : {}),
      ...entry,
    };
    entries.set(entry.datasetId, applyCatalogCurationToEntry(mergedEntry, curations?.[entry.datasetId]));
  }
  const catalog: JojoCatalog = {
    formatVersion: "jojo-catalog/1",
    revision: Math.max(local.revision, remote?.revision ?? 0) + (remote ? 1 : 0),
    updatedAt: input.updatedAt ?? new Date().toISOString(),
    datasets: sortCatalogEntries(
      [...entries.values()].map((entry) => applyCatalogCurationToEntry(entry, curations?.[entry.datasetId])),
    ),
  };

  let indexes = 0;
  for (const entry of local.datasets) {
    const objectKey = entry.indexObject;
    const localIndex = await readJox<JojoDatasetIndex>(input.localRoot, objectKey);
    if (!localIndex) throw new Error(`本次构建缺少 ${objectKey}`);
    const remoteIndex = await readJox<JojoDatasetIndex>(input.remoteRoot, objectKey);
    const items = new Map((remoteIndex?.items ?? []).map((item) => [item.itemId, item]));
    for (const item of localIndex.items ?? []) items.set(item.itemId, item);
    const merged: JojoDatasetIndex = applyCatalogCurationToIndex({
      ...(remoteIndex?.description !== undefined && localIndex.description === undefined ? { description: remoteIndex.description } : {}),
      ...(remoteIndex?.publisher && !localIndex.publisher ? { publisher: remoteIndex.publisher } : {}),
      ...(remoteIndex?.coverObject && !localIndex.coverObject ? { coverObject: remoteIndex.coverObject } : {}),
      ...(remoteIndex?.coverSha256 && !localIndex.coverSha256 ? { coverSha256: remoteIndex.coverSha256 } : {}),
      ...(remoteIndex?.tags && !localIndex.tags ? { tags: remoteIndex.tags } : {}),
      ...(remoteIndex?.capabilities && !localIndex.capabilities ? { capabilities: remoteIndex.capabilities } : {}),
      ...(remoteIndex?.periodical && !localIndex.periodical ? { periodical: remoteIndex.periodical } : {}),
      ...(remoteIndex?.yearsLabel && !localIndex.yearsLabel ? { yearsLabel: remoteIndex.yearsLabel } : {}),
      ...(remoteIndex?.yearRange && !localIndex.yearRange ? { yearRange: remoteIndex.yearRange } : {}),
      ...(remoteIndex?.sortWeight !== undefined && localIndex.sortWeight === undefined ? { sortWeight: remoteIndex.sortWeight } : {}),
      ...localIndex,
      revision: Math.max(localIndex.revision, remoteIndex?.revision ?? 0) + (remoteIndex ? 1 : 0),
      type: items.size > 1 && localIndex.type === "book" ? "book-series" : localIndex.type,
      items: [...items.values()].sort((left, right) => left.order - right.order || left.title.localeCompare(right.title, "zh-CN")),
    }, curations?.[entry.datasetId]);
    await writeJox(input.outputRoot, objectKey, merged);
    indexes += 1;
  }
  await writeJox(input.outputRoot, "catalog.jox", catalog);
  return { datasets: catalog.datasets.length, indexes };
}
