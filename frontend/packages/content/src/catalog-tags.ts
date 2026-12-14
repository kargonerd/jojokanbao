import type {
  JojoCatalogEntry,
  JojoContentNatureTag,
  JojoDatasetIndex,
  JojoDatasetTags,
  JojoItemManifest,
  JojoItemReadingMode,
  JojoPeriodTag,
  JojoThemeTag,
} from "./types";

export const JOJO_NATURE_TAGS: readonly JojoContentNatureTag[] = [
  "报纸",
  "期刊",
  "图书文献",
];

export const JOJO_THEME_TAGS: readonly JojoThemeTag[] = [
  "时政新闻",
  "国际外事",
  "文学艺术",
  "党史与文献",
  "马列经典",
  "哲学思想",
  "政治经济学",
];

export interface JojoPeriodDefinition {
  id: JojoPeriodTag;
  label: string;
  startYear: number;
  endYear: number | null;
}

export const JOJO_PERIOD_DEFINITIONS: readonly JojoPeriodDefinition[] = [
  { id: "建党与早期", label: "建党与早期 (1915–1927)", startYear: 1915, endYear: 1927 },
  { id: "土地革命与抗战", label: "土地革命与抗战 (1927–1945)", startYear: 1927, endYear: 1945 },
  { id: "解放战争", label: "解放战争 (1945–1949)", startYear: 1945, endYear: 1949 },
  { id: "建国初期", label: "建国初期 (1949–1966)", startYear: 1949, endYear: 1966 },
  { id: "文革十年", label: "“文革”十年 (1966–1976)", startYear: 1966, endYear: 1976 },
  { id: "改革开放后", label: "改革开放后 (1978–)", startYear: 1978, endYear: null },
];

export interface NormalizedDatasetTags {
  types: string[];
  themes: string[];
  periods: string[];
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
 * Derive overlapping historical period tags from `[startYear, endYear]`.
 * Cross-1949 publications intentionally match every period they span.
 */
export function derivePeriodTags(
  yearRange?: readonly [number, number | null],
  nowYear = new Date().getFullYear(),
): JojoPeriodTag[] {
  if (!yearRange) return [];
  const [startYear, rawEndYear] = yearRange;
  if (!Number.isFinite(startYear)) return [];
  const endYear = rawEndYear ?? nowYear;
  if (endYear < startYear) return [];
  return JOJO_PERIOD_DEFINITIONS
    .filter((period) => {
      const periodEnd = period.endYear ?? Math.max(nowYear, endYear);
      return startYear <= periodEnd && endYear >= period.startYear;
    })
    .map((period) => period.id);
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

export function defaultNatureTagForDatasetType(type: JojoCatalogEntry["type"]): JojoContentNatureTag {
  if (type === "newspaper") return "报纸";
  if (type === "magazine") return "期刊";
  return "图书文献";
}

export function resolveDatasetTags(
  dataset: Pick<JojoCatalogEntry, "type" | "tags" | "yearRange" | "yearsLabel">,
): NormalizedDatasetTags {
  const tags: JojoDatasetTags = dataset.tags ?? {};
  const types = tags.types?.length ? uniqueStrings(tags.types) : [defaultNatureTagForDatasetType(dataset.type)];
  const themes = tags.themes?.length ? uniqueStrings(tags.themes) : [];
  const yearRange = dataset.yearRange ?? parseYearRangeLabel(dataset.yearsLabel);
  const periods = tags.periods?.length
    ? uniqueStrings(tags.periods)
    : derivePeriodTags(yearRange);
  return { types, themes, periods };
}

export function resolveDatasetCapabilities(
  dataset: Pick<JojoCatalogEntry | JojoDatasetIndex, "type" | "capabilities" | "aiEnabled">,
): NormalizedDatasetCapabilities {
  const explicit = dataset.capabilities ?? {};
  const isBook = dataset.type === "book" || dataset.type === "book-series";
  const ebook = explicit.ebook ?? isBook;
  const pdf = explicit.pdf ?? !isBook;
  const text = explicit.text ?? false;
  const ai = explicit.ai ?? dataset.aiEnabled === true;
  const search = explicit.search ?? (isBook || text);
  return { pdf, text, ebook, search, ai };
}

export function resolveItemReadingModes(manifest: JojoItemManifest): ItemReadingCapabilities {
  const content = manifest.content;
  const assets = manifest.assets ?? [];
  const ebook = content?.schema === "jojo-content/book/1"
    && (content.chapters?.length ?? 0) > 0;
  const hasPdfAsset = assets.some(
    (asset) => asset.type === "pdf" && asset.mediaType === "application/pdf",
  );
  const pdf = manifest.availability?.pdf !== "missing" && hasPdfAsset;
  const hasAvailableArticle = content?.articles?.some(
    (article) => article.status === "available" && Boolean(article.object),
  ) ?? false;
  const text = manifest.availability?.text !== "missing" && hasAvailableArticle;

  const availableModes: JojoItemReadingMode[] = [];
  if (pdf) availableModes.push("pdf");
  if (text) availableModes.push("text");
  if (ebook) availableModes.push("ebook");

  const defaultMode: JojoItemReadingMode | null = ebook
    ? "ebook"
    : pdf
      ? "pdf"
      : text
        ? "text"
        : null;
  return { ebook, pdf, text, availableModes, defaultMode };
}
