import {
  ARCHIVE_CDN_ORIGIN,
  ARCHIVE_PUBLICATION_BY_ID,
  JoxClient,
  ResourceCache,
  isAdaptiveCalendarDateAvailable,
  isArchiveNewspaperIssueAvailable,
  isArchivePageOutlineAvailable,
  loadArchiveIssueKeys,
  loadArchivePdf,
  loadArchivePdfCalendar,
  normalizeArchivePageOutlineTitle,
  type ArchivePdfSource,
  type ArchivePublicationName,
  type JojoAdaptiveCalendar,
} from "@jojo/content";
import type { NativePdfOutlineNode } from "../../modules/jojo-pdf/src";
import { mobileContentCache } from "./contentCache";

const CONTENT_CDN = process.env.EXPO_PUBLIC_CONTENT_CDN_BASE?.trim()
  || `${ARCHIVE_CDN_ORIGIN}/`;

export const mobileArchiveClient = new JoxClient(
  CONTENT_CDN,
  (input, init) => fetch(input, init),
  new ResourceCache(mobileContentCache(), undefined, { staleWhileRevalidate: true }),
);

export interface MobileArchiveIssueOptions {
  years: string[];
  yearSeqMap: Record<string, number[]>;
  pdfCalendar: JojoAdaptiveCalendar | null;
}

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

export function validateMobileArchiveIssue(
  publication: ArchivePublicationName,
  issueId: string,
  options?: MobileArchiveIssueOptions | null,
): string | null {
  const pub = ARCHIVE_PUBLICATION_BY_ID[publication];
  const expectedShape = pub.type === "magazine" ? /^\d{6}$/.test(issueId) : /^\d{8}$/.test(issueId);
  if (!expectedShape) return "链接中的日期或期数格式不正确。";
  if (pub.type === "newspaper" && !isValidCalendarIssueId(issueId)) {
    return "链接中的日期不是有效日期。";
  }
  if (pub.type === "magazine" && options && Object.keys(options.yearSeqMap).length > 0) {
    const year = issueId.slice(0, 4);
    const seq = Number(issueId.slice(4, 6));
    if (!options.yearSeqMap[year]?.includes(seq)) {
      return "该年份没有对应的杂志期数。";
    }
  }
  return null;
}

export async function loadMobileArchivePdf(
  publication: ArchivePublicationName,
  issueId: string,
  signal?: AbortSignal,
): Promise<ArchivePdfSource> {
  return loadArchivePdf(mobileArchiveClient, publication, issueId, signal);
}

export async function loadMobileArchiveIssueOptions(
  publication: ArchivePublicationName,
  signal?: AbortSignal,
): Promise<MobileArchiveIssueOptions> {
  const pub = ARCHIVE_PUBLICATION_BY_ID[publication];
  if (pub.type === "newspaper") {
    const pdfCalendar = await loadArchivePdfCalendar(mobileArchiveClient, publication, signal);
    return { years: [], yearSeqMap: {}, pdfCalendar };
  }
  const keys = await loadArchiveIssueKeys(mobileArchiveClient, publication, signal);
  const yearSeqMap: Record<string, number[]> = {};
  for (const key of keys) {
    if (!/^\d{6}$/.test(key)) continue;
    const year = key.slice(0, 4);
    const seq = Number(key.slice(4, 6));
    (yearSeqMap[year] ??= []).push(seq);
  }
  for (const list of Object.values(yearSeqMap)) {
    list.sort((a, b) => a - b);
  }
  const years = Object.keys(yearSeqMap).sort();
  return { years, yearSeqMap, pdfCalendar: null };
}

export function isMobileNewspaperDateAvailable(
  publication: ArchivePublicationName,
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
  publication: ArchivePublicationName,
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
  publication: ArchivePublicationName,
  issueId: string,
  nodes: NativePdfOutlineNode[],
): MobileOutlineItem[] {
  if (!isArchivePageOutlineAvailable(publication, issueId) || !nodes.length) {
    return [];
  }
  return normalizeEditionOutlineTree(nodes);
}
