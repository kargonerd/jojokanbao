import type { JojoCatalogEntry } from "./types";

/** Fallback periodical IDs available to the AI when catalog capabilities are omitted. */
export const JOJO_AI_PERIODICAL_IDS = ["rmrb"] as const;

/** Fallback periodical IDs enabled for fulltext search when catalog capabilities are omitted. */
export const JOJO_SEARCH_PERIODICAL_IDS = ["rmrb"] as const;

type CapabilityInput = Pick<JojoCatalogEntry, "aiEnabled" | "capabilities"> & {
  datasetId?: string;
  type?: JojoCatalogEntry["type"];
};

/** Missing capability metadata is intentionally treated as disabled unless a fallback periodical applies. */
export function supportsJojoDatasetAi(dataset: CapabilityInput): boolean {
  if (typeof dataset.capabilities?.ai === "boolean") return dataset.capabilities.ai;
  if (dataset.aiEnabled === true) return true;
  if (dataset.aiEnabled === false) return false;
  if (dataset.datasetId) {
    return JOJO_AI_PERIODICAL_IDS.some((id) => id === dataset.datasetId);
  }
  return false;
}

/** Whether a dataset should appear in the fulltext ES search scope selector. */
export function supportsJojoDatasetSearch(
  dataset: Pick<JojoCatalogEntry, "datasetId" | "type" | "capabilities">,
): boolean {
  if (typeof dataset.capabilities?.search === "boolean") return dataset.capabilities.search;
  if (dataset.capabilities?.text === true) return true;
  if (dataset.type === "book" || dataset.type === "book-series") return true;
  return JOJO_SEARCH_PERIODICAL_IDS.some((id) => id === dataset.datasetId);
}
