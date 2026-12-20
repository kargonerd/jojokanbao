import {
  ARCHIVE_PUBLICATION_BY_ID,
  isValidIssueKey,
  type ArchivePublicationName,
} from "./archive";
import { bookFragmentAssetRefs } from "./book-assets";
import { resolveItemReadingModes, type ItemReadingCapabilities } from "./catalog-tags";
import { JoxClient, resolveJoxObject } from "./jox";
import {
  asJojoCatalog,
  asJojoDatasetIndex,
  asJojoFragment,
  asJojoItemManifest,
} from "./validation";
import type {
  JojoAdaptiveCalendar,
  JojoArticleDescriptor,
  JojoAssetDescriptor,
  JojoCatalog,
  JojoCatalogEntry,
  JojoDatasetIndex,
  JojoDatasetItemSummary,
  JojoFragment,
  JojoItemAvailability,
  JojoItemManifest,
} from "./types";

export interface ArchivePdfSource {
  url: string;
  objectKey: string;
}

export interface LoadedArchiveDataset {
  entry: JojoCatalogEntry;
  index: JojoDatasetIndex & { items: JojoDatasetItemSummary[] };
}

export interface LoadedArchiveIssue extends LoadedArchiveDataset {
  item?: JojoDatasetItemSummary;
  itemKey: string;
  manifestObject: string;
  manifest: JojoItemManifest;
  modes: ItemReadingCapabilities;
  pdfSource: ArchivePdfSource | null;
}

export interface ArchiveIssueEntry {
  itemId: string;
  itemKey: string;
  title: string;
  order: number;
  groupLabel: string;
  issueLabel: string;
  publishedDate?: string;
  availability?: JojoItemAvailability;
}

function isValidIsoCalendarDate(isoDay: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return false;
  const parsed = Date.parse(isoDay);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === isoDay;
}

function normalizeIssueKeyCandidates(issueId: string): string[] {
  if (/^\d{8}$/.test(issueId)) {
    const iso = `${issueId.slice(0, 4)}-${issueId.slice(4, 6)}-${issueId.slice(6, 8)}`;
    return [iso, issueId];
  }
  return [issueId];
}

function expandItemPath(template: string, issueId: string): { itemKey: string; path: string } | null {
  if (template.includes("{YYYY-MM-DD}")) {
    const iso = /^\d{8}$/.test(issueId)
      ? `${issueId.slice(0, 4)}-${issueId.slice(4, 6)}-${issueId.slice(6, 8)}`
      : issueId;
    if (!isValidIsoCalendarDate(iso)) return null;
    const path = template
      .replaceAll("{YYYY-MM-DD}", iso)
      .replaceAll("{YYYY}", iso.slice(0, 4))
      .replaceAll("{MM}", iso.slice(5, 7));
    if (/[{}]/.test(path)) return null;
    return { itemKey: iso, path };
  }
  if (template.includes("{itemKey}")) {
    if (!isValidIssueKey(issueId)) return null;
    const path = template.replaceAll("{itemKey}", issueId);
    if (/[{}]/.test(path)) return null;
    return { itemKey: issueId, path };
  }
  return null;
}

export function resolveArchivePdfSource(
  client: JoxClient,
  manifestObject: string,
  manifest: JojoItemManifest,
): ArchivePdfSource | null {
  if (manifest.availability?.pdf === "missing") return null;
  const pdfs = (manifest.assets ?? []).filter(
    (asset) => asset.type === "pdf" && asset.mediaType === "application/pdf",
  );
  const pdf = pdfs.find((asset) => asset.role === "issue-pdf")
    ?? pdfs.find((asset) => asset.role === "book-pdf")
    ?? (pdfs.length === 1 ? pdfs[0] : undefined);
  if (!pdf) return null;
  const objectKey = resolveJoxObject(manifestObject, pdf.object);
  const url = client.url(objectKey);
  url.searchParams.set("v", pdf.sha256);
  return { url: url.href, objectKey };
}

export async function loadDeliveryCatalog(
  client: JoxClient,
  signal?: AbortSignal,
  cache: RequestCache = "default",
): Promise<JojoCatalog> {
  return asJojoCatalog(await client.fetchJson("catalog.jox", signal, cache));
}

export async function fetchArchiveDatasetIndex(
  client: JoxClient,
  publication: string,
  signal?: AbortSignal,
): Promise<LoadedArchiveDataset> {
  const catalog = await loadDeliveryCatalog(client, signal);
  const entry = catalog.datasets.find(
    (row) => row.datasetId === publication && row.publicationStatus !== "draft",
  );
  if (!entry) throw new Error("该报刊尚未发布");
  const index = asJojoDatasetIndex(await client.fetchJson(entry.indexObject, signal));
  if (index.datasetId !== publication || index.publicationStatus === "draft") {
    throw new Error("报刊索引不匹配");
  }
  return { entry, index };
}

export async function loadArchiveIssueManifest(
  client: JoxClient,
  publication: string,
  issueId: string,
  signal?: AbortSignal,
): Promise<LoadedArchiveIssue> {
  if (!isValidIssueKey(issueId)) {
    throw new Error("报刊日期或期号无效");
  }
  const legacyKnown = publication in ARCHIVE_PUBLICATION_BY_ID
    ? ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName]
    : undefined;
  if (legacyKnown) {
    const day = issueId.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    if (legacyKnown.type === "newspaper"
      ? !/^\d{8}$/.test(issueId) || !isValidIsoCalendarDate(day)
      : !/^\d{6}$/.test(issueId)) {
      throw new Error("报刊日期或期号无效");
    }
  }

  const { entry, index } = await fetchArchiveDatasetIndex(client, publication, signal);
  const candidates = normalizeIssueKeyCandidates(issueId);
  const item = index.items.find((row) => candidates.some(
    (candidate) => row.itemKey === candidate || row.itemId === `${publication}:${candidate}`,
  ));

  let resolvedKey = item?.itemKey;
  let path = item?.manifestObject;
  if (!path && index.itemPath) {
    const expanded = expandItemPath(index.itemPath, issueId);
    if (!expanded) {
      throw new Error("报刊日期或期号无效");
    }
    resolvedKey = resolvedKey ?? expanded.itemKey;
    path = expanded.path;
  }

  if (!path || !resolvedKey || /[{}]/.test(path) || item?.publicationStatus === "draft") {
    throw new Error("该期报刊尚未发布");
  }

  const manifestObject = resolveJoxObject(entry.indexObject, path);
  const manifest = asJojoItemManifest(await client.fetchJson(manifestObject, signal));
  if (manifest.datasetId !== publication
    || manifest.itemId !== `${publication}:${resolvedKey}`
    || manifest.publicationStatus === "draft") {
    throw new Error("报刊内容不匹配");
  }

  const modes = resolveItemReadingModes(manifest);
  const pdfSource = modes.pdf ? resolveArchivePdfSource(client, manifestObject, manifest) : null;
  return {
    entry,
    index,
    ...(item ? { item } : {}),
    itemKey: resolvedKey,
    manifestObject,
    manifest,
    modes,
    pdfSource,
  };
}

/** Resolve the published PDF asset; filenames and directories belong to the manifest. */
export async function loadArchivePdf(
  client: JoxClient,
  publication: string,
  issueId: string,
  signal?: AbortSignal,
): Promise<ArchivePdfSource> {
  const loaded = await loadArchiveIssueManifest(client, publication, issueId, signal);
  if (!loaded.pdfSource) throw new Error("该期报刊暂无 PDF");
  return loaded.pdfSource;
}

/** Fetch one published periodical article fragment (`jojo-fragment/1`). */
export async function loadArchiveArticleFragment(
  client: JoxClient,
  manifestObject: string,
  manifest: JojoItemManifest,
  article: JojoArticleDescriptor,
  signal?: AbortSignal,
): Promise<JojoFragment> {
  if (article.status !== "available" || !article.object) {
    throw new Error("该文章暂无可阅读文本");
  }
  const objectKey = resolveJoxObject(manifestObject, article.object);
  const fragment = asJojoFragment(
    await client.fetchJson<JojoFragment>(objectKey, signal, "default", article.sha256),
  );
  if (fragment.itemId !== manifest.itemId || fragment.fragmentId !== article.id) {
    throw new Error("文章内容与当前刊期不匹配");
  }
  return { ...fragment, assetRefs: bookFragmentAssetRefs(fragment) };
}

export async function loadDeliveryAssetBytes(
  client: JoxClient,
  manifestObject: string,
  asset: JojoAssetDescriptor,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const objectKey = resolveJoxObject(manifestObject, asset.object);
  return client.fetchDecodedBytes(objectKey, signal, asset.sha256);
}

/**
 * Structured issue entries for any item-enumerated Dataset (supports 6-digit
 * legacy magazine IDs, weekly 52-issue series, volume-issue keys, and special issues).
 */
export async function loadArchiveIssueEntries(
  client: JoxClient,
  publication: string,
  signal?: AbortSignal,
): Promise<ArchiveIssueEntry[]> {
  const { index } = await fetchArchiveDatasetIndex(client, publication, signal);
  return index.items
    .filter((item) => item.publicationStatus !== "draft")
    .map((item) => {
      const legacy6 = /^\d{6}$/.test(item.itemKey);
      const dashedIssue = /^(\d{4})-(\d{1,3})$/.exec(item.itemKey);
      const specialIssue = /^(\d{4})-special-(\d+)$/i.exec(item.itemKey);
      const seq = legacy6
        ? Number(item.itemKey.slice(4))
        : dashedIssue
          ? Number(dashedIssue[2])
          : undefined;
      const defaultGroup = item.groupLabel
        || (legacy6
          ? `${item.itemKey.slice(0, 4)}年`
          : dashedIssue
            ? `${dashedIssue[1]}年`
            : specialIssue
              ? `${specialIssue[1]}年`
              : item.publishedDate
                ? `${item.publishedDate.slice(0, 4)}年`
                : "全部期次");
      const defaultLabel = item.issueLabel
        || (specialIssue
          ? `增刊${Number(specialIssue[2])}`
          : seq !== undefined
            ? (seq > 90 ? `增刊${seq % 90}` : `第${seq}期`)
            : item.title || item.itemKey);
      return {
        itemId: item.itemId,
        itemKey: item.itemKey,
        title: item.title,
        order: item.order,
        groupLabel: defaultGroup,
        issueLabel: defaultLabel,
        ...(item.publishedDate !== undefined ? { publishedDate: item.publishedDate } : {}),
        ...(item.availability !== undefined ? { availability: item.availability } : {}),
      };
    })
    .sort((left, right) => left.order - right.order || left.itemKey.localeCompare(right.itemKey));
}

/**
 * Published issue keys of a magazine Dataset (e.g. "hq" → "195801"…"198812"),
 * in ascending order. Magazines list every issue in the dataset index, unlike
 * itemPath-driven newspapers whose calendars are derived per date, so this is
 * what pickers should offer instead of a hardcoded issue table.
 */
export async function loadArchiveIssueKeys(
  client: JoxClient,
  publication: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const { entry, index } = await fetchArchiveDatasetIndex(client, publication, signal);
  if (!isMagazineDataset(publication, entry, index)) {
    throw new Error("该报刊不提供期数索引");
  }
  return index.items
    .filter((item) => item.publicationStatus !== "draft")
    .map((item) => item.itemKey)
    .sort();
}

function calendarFromIndex(
  index: JojoDatasetIndex,
  channel: "pdf" | "text",
): JojoAdaptiveCalendar | null {
  const periodical = index.availability && "formatVersion" in index.availability
    ? index.availability
    : null;
  const calendar = periodical?.[channel] ?? null;
  return calendar && calendar.format === "adaptive-calendar/1" ? calendar : null;
}

function isMagazineDataset(
  publication: string,
  entry: Pick<JojoCatalogEntry, "type">,
  index: Pick<JojoDatasetIndex, "type">,
): boolean {
  if (entry.type === "magazine" || index.type === "magazine") return true;
  if (entry.type !== undefined || index.type !== undefined) return false;
  return publication in ARCHIVE_PUBLICATION_BY_ID
    && ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName].type === "magazine";
}

function isNewspaperDataset(
  publication: string,
  entry: Pick<JojoCatalogEntry, "type">,
  index: Pick<JojoDatasetIndex, "type">,
): boolean {
  if (entry.type === "newspaper" || index.type === "newspaper") return true;
  if (entry.type !== undefined || index.type !== undefined) return false;
  return publication in ARCHIVE_PUBLICATION_BY_ID
    && ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName].type === "newspaper";
}

/**
 * The PDF availability calendar of a newspaper Dataset ("rmrb"/"ckxx"/"whb"/"jfjb").
 * Newspapers derive their items from itemPath instead of enumerating dates, so
 * the dataset index publishes a jojo-periodical-availability adaptive calendar
 * describing exactly which days have PDFs; date pickers should gate on it.
 */
export async function loadArchivePdfCalendar(
  client: JoxClient,
  publication: string,
  signal?: AbortSignal,
): Promise<JojoAdaptiveCalendar | null> {
  const { entry, index } = await fetchArchiveDatasetIndex(client, publication, signal);
  if (!isNewspaperDataset(publication, entry, index)) {
    throw new Error("该报刊不提供日期日历");
  }
  return calendarFromIndex(index, "pdf");
}

/**
 * The full-text availability calendar of a date-driven Dataset.
 */
export async function loadArchiveTextCalendar(
  client: JoxClient,
  publication: string,
  signal?: AbortSignal,
): Promise<JojoAdaptiveCalendar | null> {
  const { entry, index } = await fetchArchiveDatasetIndex(client, publication, signal);
  if (!isNewspaperDataset(publication, entry, index)) {
    throw new Error("该报刊不提供日期日历");
  }
  return calendarFromIndex(index, "text");
}
