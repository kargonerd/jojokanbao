import {
  ARCHIVE_EARLIEST_ISSUE_ID,
  ARCHIVE_PUBLICATION_BY_ID,
  SEARCH_PERIOD_PRESETS,
  fetchArchiveDatasetIndex,
  getLatestRmrbAvailableDate,
  isAdaptiveCalendarDateAvailable,
  isArchiveNewspaperIssueAvailable,
  isArchivePageOutlineAvailable,
  isValidIssueKey,
  loadArchiveIssueEntries,
  loadArchiveIssueManifest,
  normalizeArchivePageOutlineTitle,
  type ArchiveIssueEntry,
  type ArchivePdfSource,
  type ArchivePublicationName,
  type JojoAdaptiveCalendar,
  type JojoDatasetItemSummary,
  type JojoPeriodicalDisplayConfig,
  type SearchPeriodPreset,
} from "@jojo/content";
import type { NativePdfOutlineNode } from "../../modules/jojo-pdf/src";
import { contentClient } from "./contentClient";

export const mobileArchiveClient = contentClient;

export interface MobileArchiveIssueGroup {
  groupLabel: string;
  items: ArchiveIssueEntry[];
}

export type MobilePickerKind = "date" | "year-seq" | "group-issue";

export interface MobileArchiveIssueOptions {
  years: string[];
  yearSeqMap: Record<string, number[]>;
  groups?: MobileArchiveIssueGroup[];
  pdfCalendar: JojoAdaptiveCalendar | null;
  textCalendar?: JojoAdaptiveCalendar | null;
  datasetType?: "newspaper" | "magazine";
  datasetTitle?: string;
  issueScheme?: JojoPeriodicalDisplayConfig["issueScheme"];
  pickerKind?: MobilePickerKind;
  resolutionControl?: boolean;
}

export type MobileArchivePdfResolution =
  | (ArchivePdfSource & {
      mode?: "pdf";
      item?: JojoDatasetItemSummary;
      datasetTitle?: string;
    })
  | {
      url: "";
      objectKey: "";
      mode: "web";
      item?: JojoDatasetItemSummary;
      datasetTitle?: string;
    };

export interface MobileOutlineItem {
  title: string;
  page: number;
  items: MobileOutlineItem[];
}

const RESTRICTED_STATUSES = new Set(["403", "429", "567"]);

export function isMobileAccessRestrictedError(error: string | null | undefined): boolean {
  const status = /\bHTTP\s+(\d{3})\b/.exec(error ?? "")?.[1];
  return status ? RESTRICTED_STATUSES.has(status) : false;
}

export function isValidCalendarIssueId(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const parsed = new Date(year, month - 1, day);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

export function resolveMobilePublicationTitle(
  publicationId: string,
  fallbackTitle?: string,
  datasetTitle?: string,
): string {
  if (datasetTitle) return datasetTitle;
  if (fallbackTitle) return fallbackTitle;
  if (publicationId in ARCHIVE_PUBLICATION_BY_ID) {
    return ARCHIVE_PUBLICATION_BY_ID[publicationId as ArchivePublicationName].title;
  }
  return publicationId;
}

export function resolveMobilePickerKind(
  publication: string,
  options?: MobileArchiveIssueOptions | null,
): MobilePickerKind {
  if (options?.pickerKind) return options.pickerKind;
  if (options?.groups && options.groups.length > 0) {
    const allSixDigit = options.groups.every((group) =>
      group.items.every((item) => /^\d{6}$/.test(item.itemKey)),
    );
    if (!allSixDigit || options.issueScheme === "group-issue") {
      return "group-issue";
    }
  }
  const known = publication in ARCHIVE_PUBLICATION_BY_ID
    ? ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName]
    : undefined;
  const type = options?.datasetType ?? known?.type ?? "magazine";
  return type === "magazine" ? "year-seq" : "date";
}

export function validateMobileArchiveIssue(
  publication: string,
  issueId: string,
  options?: MobileArchiveIssueOptions | null,
): string | null {
  if (!publication) return "链接中的报刊名称缺失。";
  const known = publication in ARCHIVE_PUBLICATION_BY_ID
    ? ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName]
    : undefined;

  if (!known && !options) {
    return isValidIssueKey(issueId) ? null : "链接中的日期或期数格式不正确。";
  }

  const pickerKind = resolveMobilePickerKind(publication, options);
  if (pickerKind === "group-issue") {
    if (!isValidIssueKey(issueId)) return "链接中的期号格式不正确。";
    const groups = options?.groups ?? [];
    if (groups.length > 0 && !groups.some((group) => group.items.some((item) => item.itemKey === issueId))) {
      return "该报刊没有对应的期次。";
    }
    return null;
  }

  if (pickerKind === "year-seq") {
    if (!/^\d{6}$/.test(issueId)) return "链接中的日期或期数格式不正确。";
    if (options && Object.keys(options.yearSeqMap).length > 0) {
      const year = issueId.slice(0, 4);
      const seq = Number(issueId.slice(4, 6));
      if (!options.yearSeqMap[year]?.includes(seq)) {
        return "该年份没有对应的杂志期数。";
      }
    }
    return null;
  }

  if (!/^\d{8}$/.test(issueId)) return "链接中的日期或期数格式不正确。";
  if (!isValidCalendarIssueId(issueId)) return "链接中的日期不是有效日期。";
  return null;
}

export async function loadMobileArchivePdf(
  publication: string,
  issueId: string,
  signal?: AbortSignal,
): Promise<MobileArchivePdfResolution> {
  const loaded = await loadArchiveIssueManifest(mobileArchiveClient, publication, issueId, signal);
  const datasetTitle = loaded.entry.title || loaded.index.title;
  if (loaded.pdfSource) {
    return {
      ...loaded.pdfSource,
      mode: "pdf",
      item: loaded.item,
      datasetTitle,
    };
  }
  if (loaded.modes.text || loaded.modes.ebook) {
    return {
      url: "",
      objectKey: "",
      mode: "web",
      item: loaded.item,
      datasetTitle,
    };
  }
  throw new Error("该期报刊暂无 PDF");
}

function groupsFromIssueEntries(entries: ArchiveIssueEntry[]): MobileArchiveIssueGroup[] {
  const byGroup = new Map<string, ArchiveIssueEntry[]>();
  for (const item of entries) {
    const group = byGroup.get(item.groupLabel) ?? [];
    group.push(item);
    byGroup.set(item.groupLabel, group);
  }
  return Array.from(byGroup.entries()).map(([groupLabel, items]) => ({ groupLabel, items }));
}

export async function loadMobileArchiveIssueOptions(
  publication: string,
  signal?: AbortSignal,
): Promise<MobileArchiveIssueOptions> {
  const { entry, index } = await fetchArchiveDatasetIndex(mobileArchiveClient, publication, signal);
  const known = publication in ARCHIVE_PUBLICATION_BY_ID
    ? ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName]
    : undefined;
  const rawType = entry.type ?? index.type;
  const datasetType: "newspaper" | "magazine" =
    rawType === "newspaper" || rawType === "magazine"
      ? rawType
      : known?.type ?? "magazine";
  const datasetTitle = entry.title || index.title || known?.title;
  const periodical = index.availability && "formatVersion" in index.availability
    ? index.availability
    : null;
  const pdfCalendar = periodical?.pdf?.format === "adaptive-calendar/1" ? periodical.pdf : null;
  const textCalendar = periodical?.text?.format === "adaptive-calendar/1" ? periodical.text : null;
  const issueScheme = entry.periodical?.issueScheme ?? index.periodical?.issueScheme;
  const resolutionControl = entry.periodical?.resolutionControl ?? index.periodical?.resolutionControl ?? (publication === "rmrb");

  if (datasetType === "newspaper" && (pdfCalendar || textCalendar)) {
    return {
      years: [],
      yearSeqMap: {},
      groups: [],
      pdfCalendar,
      textCalendar,
      datasetType,
      datasetTitle,
      issueScheme: issueScheme ?? "calendar-date",
      pickerKind: "date",
      resolutionControl,
    };
  }

  const entries = await loadArchiveIssueEntries(mobileArchiveClient, publication, signal);
  const yearSeqMap: Record<string, number[]> = {};
  for (const item of entries) {
    if (!/^\d{6}$/.test(item.itemKey)) continue;
    const year = item.itemKey.slice(0, 4);
    const seq = Number(item.itemKey.slice(4, 6));
    const list = yearSeqMap[year] ?? (yearSeqMap[year] = []);
    if (!list.includes(seq)) list.push(seq);
  }
  for (const list of Object.values(yearSeqMap)) {
    list.sort((a, b) => a - b);
  }
  const years = Object.keys(yearSeqMap).sort();
  const groups = groupsFromIssueEntries(entries);
  const allLegacySixDigit = groups.length > 0
    && groups.every((group) => group.items.every((item) => /^\d{6}$/.test(item.itemKey)));
  const isCalendarNewspaper = datasetType === "newspaper"
    && Boolean(index.itemPath?.includes("{YYYY-MM-DD}"))
    && issueScheme !== "group-issue";
  const pickerKind: MobilePickerKind =
    groups.length > 0 && issueScheme !== "calendar-date" && !isCalendarNewspaper
      && (datasetType !== "magazine" || !allLegacySixDigit || issueScheme === "group-issue")
      ? "group-issue"
      : datasetType === "magazine"
        ? "year-seq"
        : "date";

  return {
    years,
    yearSeqMap,
    groups,
    pdfCalendar,
    textCalendar,
    datasetType,
    datasetTitle,
    issueScheme,
    pickerKind,
    resolutionControl,
  };
}

export function isMobileNewspaperDateAvailable(
  publication: string,
  issueId: string,
  calendar: JojoAdaptiveCalendar | null,
): boolean {
  if (!isValidCalendarIssueId(issueId)) return false;
  if (calendar) return isAdaptiveCalendarDateAvailable(calendar, issueId);
  if (publication === "rmrb" || publication === "ckxx") {
    return isArchiveNewspaperIssueAvailable(publication, issueId);
  }
  return true;
}

export function stepAdjacentNewspaperIssue(
  publication: string,
  currentIssueId: string,
  deltaDays: -1 | 1,
  calendar: JojoAdaptiveCalendar | null,
): string | null {
  if (!isValidCalendarIssueId(currentIssueId)) return null;
  const cursor = new Date(
    Number(currentIssueId.slice(0, 4)),
    Number(currentIssueId.slice(4, 6)) - 1,
    Number(currentIssueId.slice(6, 8)),
    12,
  );
  for (let step = 0; step < 45; step += 1) {
    cursor.setDate(cursor.getDate() + deltaDays);
    const candidate = [
      String(cursor.getFullYear()).padStart(4, "0"),
      String(cursor.getMonth() + 1).padStart(2, "0"),
      String(cursor.getDate()).padStart(2, "0"),
    ].join("");
    if (isMobileNewspaperDateAvailable(publication, candidate, calendar)) {
      return candidate;
    }
  }
  return null;
}

export interface MobileDateShortcut {
  value: string;
  label: string;
  date: string; // yyyyMMdd
  title?: string;
  viewOnly?: boolean;
}

const PRE_ARCHIVE_DATE_PERIOD_PRESETS: readonly SearchPeriodPreset[] = [
  { value: "party-founding", label: "建党与早期", startDate: "19150101", endDate: "19270731" },
  { value: "agrarian-anti-japanese", label: "土地革命与抗战", startDate: "19270801", endDate: "19450902" },
];

function formatCompactIso(dateStr: string): string {
  return dateStr.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

function firstAvailableDateFrom(
  publication: string,
  calendar: JojoAdaptiveCalendar | null,
  fromDateStr: string,
  endDateStr: string,
  maxScanDays = 400,
): string {
  const start = new Date(`${formatCompactIso(fromDateStr)}T00:00:00Z`);
  const end = new Date(`${formatCompactIso(endDateStr)}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return fromDateStr;
  }
  const cursor = new Date(start.getTime());
  const maxTime = Math.min(end.getTime(), start.getTime() + maxScanDays * 86_400_000);
  while (cursor.getTime() <= maxTime) {
    const candidate = [
      String(cursor.getUTCFullYear()).padStart(4, "0"),
      String(cursor.getUTCMonth() + 1).padStart(2, "0"),
      String(cursor.getUTCDate()).padStart(2, "0"),
    ].join("");
    if (isMobileNewspaperDateAvailable(publication, candidate, calendar)) return candidate;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return fromDateStr;
}

function lastAvailableDateBefore(
  publication: string,
  calendar: JojoAdaptiveCalendar | null,
  endDateStr: string,
  startDateStr: string,
  maxScanDays = 400,
): string {
  const end = new Date(`${formatCompactIso(endDateStr)}T00:00:00Z`);
  const start = new Date(`${formatCompactIso(startDateStr)}T00:00:00Z`);
  if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime()) || end < start) {
    return "";
  }
  const cursor = new Date(end.getTime());
  const minTime = Math.max(start.getTime(), end.getTime() - maxScanDays * 86_400_000);
  while (cursor.getTime() >= minTime) {
    const candidate = [
      String(cursor.getUTCFullYear()).padStart(4, "0"),
      String(cursor.getUTCMonth() + 1).padStart(2, "0"),
      String(cursor.getUTCDate()).padStart(2, "0"),
    ].join("");
    if (isMobileNewspaperDateAvailable(publication, candidate, calendar)) return candidate;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return endDateStr;
}

export function buildMobileNewspaperDateShortcuts(
  publication: string,
  calendar: JojoAdaptiveCalendar | null,
): MobileDateShortcut[] {
  let rawStart = calendar ? calendar.startDate.replaceAll("-", "") : "";
  let rawEnd = calendar ? calendar.endDate.replaceAll("-", "") : "";
  if (!/^\d{8}$/.test(rawStart) || !/^\d{8}$/.test(rawEnd)) {
    if (publication === "rmrb") {
      rawStart = ARCHIVE_EARLIEST_ISSUE_ID;
      rawEnd = getLatestRmrbAvailableDate();
    } else if (publication === "ckxx") {
      rawStart = "19570301";
      rawEnd = "19981231";
    } else {
      return [];
    }
  }

  const earliest = firstAvailableDateFrom(publication, calendar, rawStart, rawEnd);
  const latest = lastAvailableDateBefore(publication, calendar, rawEnd, rawStart);
  if (!earliest || !latest) return [];

  const shortcuts: MobileDateShortcut[] = [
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
    const jumpDate = firstAvailableDateFrom(publication, calendar, clampedStart, clampedEnd);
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

function navigableOutlineChildren(nodes: NativePdfOutlineNode[]): MobileOutlineItem[] {
  const out: MobileOutlineItem[] = [];
  for (const node of nodes) {
    const title = (node.title ?? "").trim();
    const page = Number.isInteger(node.page) && (node.page ?? 0) > 0 ? node.page! : 0;
    const children = navigableOutlineChildren(node.items ?? []);
    if (title && (page > 0 || children.length > 0)) {
      out.push({ title, page, items: children });
    } else {
      out.push(...children);
    }
  }
  return out;
}

function normalizeEditionOutlineTree(nodes: NativePdfOutlineNode[]): MobileOutlineItem[] {
  const out: MobileOutlineItem[] = [];
  for (const node of nodes) {
    const editionTitle = normalizeArchivePageOutlineTitle(node.title ?? "");
    const page = Number.isInteger(node.page) && (node.page ?? 0) > 0 ? node.page! : 0;
    const children = navigableOutlineChildren(node.items ?? []);
    if (editionTitle) {
      if (page > 0 || children.length > 0) {
        out.push({ title: editionTitle, page, items: children });
      }
      continue;
    }
    out.push(...normalizeEditionOutlineTree(node.items ?? []));
  }
  return out;
}

export function filterMobilePageOutline(
  publication: string,
  issueId: string,
  nodes: NativePdfOutlineNode[],
): MobileOutlineItem[] {
  if (!isArchivePageOutlineAvailable(publication, issueId) || !nodes.length) {
    return [];
  }
  return normalizeEditionOutlineTree(nodes);
}
