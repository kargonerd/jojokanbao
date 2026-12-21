import { supportsJojoDatasetAi, supportsJojoDatasetSearch } from "./capabilities";
import type {
  JojoCatalogEntry,
  JojoContentNatureTag,
  JojoDatasetIndex,
  JojoDatasetTags,
  JojoItemManifest,
  JojoItemReadingMode,
  JojoThemeTag,
} from "./types";

export const JOJO_NATURE_TAGS: readonly JojoContentNatureTag[] = [
  "报纸",
  "期刊",
  "图书",
];

/** Canonical ordering hint for library category tags (custom themes are also supported). */
export const JOJO_THEME_TAGS: readonly JojoThemeTag[] = [
  "马列毛经典",
  "哲学",
  "政治经济学",
  "党史文献",
  "人物传记",
  "文学",
];

export interface NormalizedDatasetTags {
  types: string[];
  themes: string[];
  labels: string[];
}

export interface NormalizedDatasetCapabilities {
  pdf: boolean;
  text: boolean;
  ebook: boolean;
  search: boolean;
  ai: boolean;
}

export interface ItemReadingCapabilities {
  ebook: boolean;
  pdf: boolean;
  text: boolean;
  availableModes: JojoItemReadingMode[];
  defaultMode: JojoItemReadingMode | null;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * Collect distinct category (`tags.themes`) values present in the given items,
 * prioritizing `preferredOrder` while retaining any custom catalog themes.
 */
export function collectAvailableThemeTags(
  items: readonly { tags?: Pick<JojoDatasetTags, "themes"> | null }[],
  preferredOrder: readonly string[] = JOJO_THEME_TAGS,
): string[] {
  const present = new Set<string>();
  for (const item of items) {
    for (const raw of item.tags?.themes ?? []) {
      const trimmed = raw.trim();
      if (trimmed) present.add(trimmed);
    }
  }
  const ordered: string[] = [];
  for (const candidate of preferredOrder) {
    if (present.has(candidate)) {
      ordered.push(candidate);
      present.delete(candidate);
    }
  }
  if (present.size > 0) {
    ordered.push(...[...present].sort((left, right) => left.localeCompare(right, "zh-CN")));
  }
  return ordered;
}

/**
 * Parse a display year span such as "1946 — 至今" or "1957 — 1998".
 */
export function parseYearRangeLabel(label?: string): [number, number | null] | undefined {
  if (!label) return undefined;
  const years = [...label.matchAll(/\b(\d{4})\b/g)].map((match) => Number(match[1]));
  if (years.length === 0) return undefined;
  if (/至今/.test(label)) return [years[0]!, null];
  if (years.length === 1) return [years[0]!, years[0]!];
  return [Math.min(years[0]!, years[1]!), Math.max(years[0]!, years[1]!)];
}

/**
 * JOJO Times publishes daily news feeds into `catalog.jox` under `news-*`
 * dataset IDs whose items use `jojo-news-source-date/1` for `/times`, rather
 * than Archive/Library `jojo-item-manifest/1` publications.
 */
export function isTimesNewsDataset(
  dataset: Pick<JojoCatalogEntry, "datasetId">,
): boolean {
  return dataset.datasetId.startsWith("news-");
}

export function defaultNatureTagForDatasetType(type: JojoCatalogEntry["type"]): JojoContentNatureTag {
  if (type === "newspaper") return "报纸";
  if (type === "magazine") return "期刊";
  return "图书";
}

export function resolveDatasetTags(
  dataset: Pick<JojoCatalogEntry, "type" | "tags">,
): NormalizedDatasetTags {
  const tags: JojoDatasetTags = dataset.tags ?? {};
  const types = tags.types?.length ? uniqueStrings(tags.types) : [defaultNatureTagForDatasetType(dataset.type)];
  const themes = tags.themes?.length ? uniqueStrings(tags.themes) : [];
  const labels = tags.labels?.length ? uniqueStrings(tags.labels) : [];
  return { types, themes, labels };
}

export function resolveDatasetCapabilities(
  dataset: Pick<JojoCatalogEntry | JojoDatasetIndex, "type" | "capabilities" | "aiEnabled"> & {
    datasetId?: string;
  },
): NormalizedDatasetCapabilities {
  const explicit = dataset.capabilities ?? {};
  const isBook = dataset.type === "book" || dataset.type === "book-series";
  const ebook = explicit.ebook ?? isBook;
  const pdf = explicit.pdf ?? !isBook;
  const text = explicit.text ?? false;
  const ai = supportsJojoDatasetAi(dataset);
  const search = dataset.datasetId
    ? supportsJojoDatasetSearch({
      datasetId: dataset.datasetId,
      type: dataset.type,
      ...(dataset.capabilities !== undefined ? { capabilities: dataset.capabilities } : {}),
    })
    : (explicit.search ?? (isBook || text));
  return { pdf, text, ebook, search, ai };
}

export function resolveItemReadingModes(manifest: JojoItemManifest): ItemReadingCapabilities {
  const content = manifest.content;
  const assets = manifest.assets ?? [];
  const ebook = (content?.chapters?.length ?? 0) > 0;
  const hasPdfAsset = assets.some(
    (asset) => asset.type === "pdf" && asset.mediaType === "application/pdf",
  );
  const pdf = manifest.availability?.pdf !== "missing" && hasPdfAsset;
  const hasAvailableArticle = content?.articles?.some(
    (article) => article.status === "available" && Boolean(article.object),
  ) ?? false;
  const text = manifest.availability?.text !== "missing" && hasAvailableArticle;

  const availableModes: JojoItemReadingMode[] = [];
  if (ebook) availableModes.push("ebook");
  if (pdf) availableModes.push("pdf");
  if (text) availableModes.push("text");

  const defaultMode: JojoItemReadingMode | null = availableModes[0] ?? null;
  return { ebook, pdf, text, availableModes, defaultMode };
}
