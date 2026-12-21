import { CONTENT_SEARCH_API, archiveSearchScope, getArchiveSearchPublications } from "@jojo/content";

export interface ArchiveSearchResult {
  title: string;
  content: string;
  date: string;
  itemId: string;
  type: string;
  itemTitle: string;
  page: number;
  datasetId: string;
  documentId: string;
}

export interface ArchiveSearchResponse {
  results: ArchiveSearchResult[];
  total: number;
}

interface SearchArchiveOptions {
  keyword: string;
  page?: number;
  size?: number;
  datasetIds?: readonly string[];
  types?: readonly ("newspaper" | "magazine")[];
  // Inclusive bounds as `YYYY-MM-DD`, the format the unified endpoint expects.
  // Both must be present or both omitted.
  startDate?: string;
  endDate?: string;
  signal?: AbortSignal;
}

export async function searchArchive({
  keyword,
  page = 1,
  size = 10,
  datasetIds,
  types,
  startDate,
  endDate,
  signal,
}: SearchArchiveOptions): Promise<ArchiveSearchResponse> {
  const scope = datasetIds?.length && types?.length
    ? { datasetIds: [...new Set(datasetIds)], types: [...new Set(types)] }
    : archiveSearchScope(getArchiveSearchPublications(
      datasetIds?.join(",") ?? process.env.EXPO_PUBLIC_ARCHIVE_SEARCH_DATASETS,
    ));
  const response = await fetch(CONTENT_SEARCH_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: keyword.trim(),
      page,
      size,
      ...scope,
      ...(startDate && endDate ? { startDate, endDate } : {}),
    }),
    signal,
  });
  if (!response.ok) throw new Error(`Search failed with HTTP ${response.status}`);

  const payload = await response.json() as {
    data?: { results?: unknown[]; total?: unknown };
  };
  if (!Array.isArray(payload.data?.results) || !Number.isFinite(payload.data?.total)) {
    throw new Error("Search returned an invalid response");
  }

  return {
    results: payload.data.results.map((item) => {
      const result = (item ?? {}) as Record<string, unknown>;
      const metadata = (result.metadata ?? {}) as Record<string, unknown>;
      const page = typeof metadata.page === "number" || typeof metadata.page === "string"
        ? Number(metadata.page)
        : 0;
      return {
        // The unified endpoint already returns plain text and exposes
        // highlighted fragments separately under `titleHighlights`/`highlights`.
        title: String(result.title ?? ""),
        content: String(result.content ?? ""),
        date: String(result.date ?? ""),
        itemId: String(result.itemId ?? ""),
        type: String(result.type ?? ""),
        itemTitle: String(metadata.itemTitle ?? ""),
        page: Number.isSafeInteger(page) && page > 0 ? page : 0,
        datasetId: String(result.datasetId ?? "rmrb"),
        // Stable ES document id so load-more pages can dedupe hits that shift
        // between requests while the index keeps updating.
        documentId: String(result.documentId ?? ""),
      };
    }),
    total: Math.max(0, Number(payload.data.total)),
  };
}

export interface BookSearchResult {
  title: string;
  snippet: string;
  datasetId: string;
  itemId: string;
  source: string;
  itemTitle: string;
  chapterId: string;
}

export interface BookSearchResponse {
  results: BookSearchResult[];
  total: number;
}

// Mobile readers render plain Text, so the server's <mark> highlight tags are
// stripped instead of converted like the web's @highlight@ tokens.
function plainText(value: string): string {
  return value.replaceAll("<mark>", "").replaceAll("</mark>", "").trim();
}

function bookSnippet(result: Record<string, unknown>): string {
  const highlights = Array.isArray(result.highlights)
    ? result.highlights.filter((value): value is string => typeof value === "string")
    : [];
  if (highlights.length > 0) return highlights.map(plainText).join("\n…\n");
  return plainText(String(result.content ?? "")).slice(0, 180);
}

export async function searchBooks({
  keyword,
  page = 1,
  size = 10,
  sources,
  signal,
}: {
  keyword: string;
  page?: number;
  size?: number;
  sources: readonly string[];
  signal?: AbortSignal;
}): Promise<BookSearchResponse> {
  const response = await fetch(CONTENT_SEARCH_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: keyword.trim(),
      page,
      size,
      sources: [...sources],
      types: ["book"],
    }),
    signal,
  });
  if (!response.ok) throw new Error(`Search failed with HTTP ${response.status}`);

  const payload = await response.json() as {
    data?: { results?: unknown[]; total?: unknown };
  };
  if (!Array.isArray(payload.data?.results) || !Number.isFinite(payload.data?.total)) {
    throw new Error("Search returned an invalid response");
  }

  return {
    results: payload.data.results.map((item) => {
      const result = (item ?? {}) as Record<string, unknown>;
      const metadata = (result.metadata ?? {}) as Record<string, unknown>;
      return {
        title: plainText(
          (Array.isArray(result.titleHighlights)
            ? result.titleHighlights.find((value): value is string => typeof value === "string")
            : undefined)
          ?? String(result.title ?? ""),
        ),
        snippet: bookSnippet(result),
        datasetId: String(result.datasetId ?? ""),
        itemId: String(result.itemId ?? ""),
        source: String(result.source ?? ""),
        itemTitle: String(metadata.itemTitle ?? ""),
        chapterId: String(metadata.chapterId ?? ""),
      };
    }),
    total: Math.max(0, Number(payload.data.total)),
  };
}
