import type {
  JojoAdaptiveCalendar,
  JojoAdaptiveCalendarMembers,
  JojoDatasetItemSummary,
  JojoDatasetType,
} from "./types";

export const ARCHIVE_WEB_ORIGIN = "https://reader.jojokanbao.cn";
export const ARCHIVE_CDN_ORIGIN = "https://blacknews.jojokanbao.cn";
// The legacy `/search` archive endpoint was retired in favour of the unified
// `/content/search` endpoint; every client now goes through CONTENT_SEARCH_API.
export const CONTENT_SEARCH_API = "https://s1.jojokanbao.cn/content/search";

export const ARCHIVE_PUBLICATION_NAMES = ["rmrb", "ckxx", "whb", "jfjb", "hq", "rmhb", "sjzs"] as const;
export type ArchivePublicationName = (typeof ARCHIVE_PUBLICATION_NAMES)[number];

export interface ArchivePublicationSummary {
  id: ArchivePublicationName;
  title: string;
  englishTitle: string;
  years: string;
  kind: "报纸" | "杂志";
  type: "newspaper" | "magazine";
  defaultIssueId: string;
}

export const ARCHIVE_PUBLICATIONS = [
  { id: "rmrb", title: "人民日报", englishTitle: "PEOPLE'S DAILY", years: "1946 — 至今", kind: "报纸", type: "newspaper", defaultIssueId: "19760910" },
  { id: "ckxx", title: "参考消息", englishTitle: "REFERENCE NEWS", years: "1957 — 1998", kind: "报纸", type: "newspaper", defaultIssueId: "19760910" },
  { id: "whb", title: "文汇报", englishTitle: "WEN HUI BAO", years: "1938 — 1999", kind: "报纸", type: "newspaper", defaultIssueId: "19760910" },
  { id: "jfjb", title: "解放军报", englishTitle: "JIEFANGJUN BAO", years: "1956 — 2014", kind: "报纸", type: "newspaper", defaultIssueId: "19760910" },
  { id: "hq", title: "红旗", englishTitle: "RED FLAG", years: "1958 — 1988", kind: "杂志", type: "magazine", defaultIssueId: "196419" },
  { id: "rmhb", title: "人民画报", englishTitle: "CHINA PICTORIAL", years: "1950 — 1976", kind: "杂志", type: "magazine", defaultIssueId: "197292" },
  { id: "sjzs", title: "世界知识", englishTitle: "WORLD AFFAIRS", years: "1934 — 2025", kind: "杂志", type: "magazine", defaultIssueId: "196513" },
] as const satisfies readonly ArchivePublicationSummary[];

export const ARCHIVE_PUBLICATION_BY_ID = Object.fromEntries(
  ARCHIVE_PUBLICATIONS.map((publication) => [publication.id, publication]),
) as Record<ArchivePublicationName, ArchivePublicationSummary>;

export function isValidDatasetId(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(value);
}

export function isValidIssueKey(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
}

export function getArchiveSearchPublications(config?: string): ArchivePublicationSummary[] {
  const ids = [...new Set(config?.split(",").map((id) => id.trim()))];
  const publications = ids
    .filter((id): id is ArchivePublicationName => Object.prototype.hasOwnProperty.call(ARCHIVE_PUBLICATION_BY_ID, id))
    .map((id) => ARCHIVE_PUBLICATION_BY_ID[id]);
  return publications.length ? publications : [ARCHIVE_PUBLICATION_BY_ID.rmrb];
}

export function archiveSearchScope(publications: readonly ArchivePublicationSummary[]) {
  return {
    datasetIds: publications.map((publication) => publication.id),
    types: [...new Set(publications.map((publication) => publication.type))],
  };
}

export function archiveWebIssueUrl(
  publication: string,
  issueId: string,
  page?: number,
  origin = ARCHIVE_WEB_ORIGIN,
): string {
  const base = origin.replace(/\/$/, "");
  if (!issueId) {
    return `${base}/archive/${encodeURIComponent(publication)}`;
  }
  const hash = page && page > 0 ? `#page-${Math.floor(page)}` : "";
  return `${base}/archive/${encodeURIComponent(publication)}/${encodeURIComponent(issueId)}${hash}`;
}

export function formatArchiveIssueLabel(
  issueId: string,
  item?: Pick<JojoDatasetItemSummary, "groupLabel" | "issueLabel" | "title">,
): string {
  if (item?.issueLabel) {
    return [item.groupLabel, item.issueLabel].filter(Boolean).join(" ");
  }
  if (/^\d{8}$/.test(issueId)) {
    return `${issueId.slice(0, 4)} 年 ${Number(issueId.slice(4, 6))} 月 ${Number(issueId.slice(6, 8))} 日`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(issueId)) {
    return `${issueId.slice(0, 4)} 年 ${Number(issueId.slice(5, 7))} 月 ${Number(issueId.slice(8, 10))} 日`;
  }
  if (/^\d{6}$/.test(issueId)) {
    const sequence = Number(issueId.slice(4));
    return `${issueId.slice(0, 4)} 年${sequence > 90 ? `增刊 ${sequence % 90}` : `第 ${sequence} 期`}`;
  }
  const dashedIssue = /^(\d{4})-(\d{1,3})$/.exec(issueId);
  if (dashedIssue) {
    const sequence = Number(dashedIssue[2]);
    return `${dashedIssue[1]} 年${sequence > 90 ? `增刊 ${sequence % 90}` : `第 ${sequence} 期`}`;
  }
  const specialIssue = /^(\d{4})-special-(\d+)$/i.exec(issueId);
  if (specialIssue) {
    return `${specialIssue[1]} 年增刊 ${Number(specialIssue[2])}`;
  }
  return item?.title || issueId;
}

export function isArchiveIssueId(
  publication: string,
  issueId: string,
  typeHint?: JojoDatasetType,
): boolean {
  if (!isValidIssueKey(issueId)) return false;
  if (publication in ARCHIVE_PUBLICATION_BY_ID && !typeHint) {
    return ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName].type === "newspaper"
      ? /^\d{8}$/.test(issueId)
      : /^\d{6}$/.test(issueId);
  }
  if (typeHint === "newspaper") return /^\d{8}$/.test(issueId) || /^\d{4}-\d{2}-\d{2}$/.test(issueId) || isValidIssueKey(issueId);
  return true;
}

export function archiveMagazineIssueId(publication: ArchivePublicationName, itemId: string): string | undefined {
  const prefix = `${publication}:`;
  if (ARCHIVE_PUBLICATION_BY_ID[publication].type !== "magazine" || !itemId.startsWith(prefix)) return undefined;
  const issueId = itemId.slice(prefix.length);
  return isArchiveIssueId(publication, issueId) ? issueId : undefined;
}

export function dateToIssueId(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("");
}

export function issueIdToDate(issueId: string): Date {
  if (!/^\d{8}$/.test(issueId)) return new Date();
  return new Date(Number(issueId.slice(0, 4)), Number(issueId.slice(4, 6)) - 1, Number(issueId.slice(6, 8)), 12);
}

const CHINA_TIME_OFFSET_MS = 8 * 60 * 60 * 1_000;
export const RMRB_DAILY_AVAILABLE_HOUR = 19;

export function getLatestRmrbAvailableDate(now = new Date()): string {
  const chinaNow = new Date(now.getTime() + CHINA_TIME_OFFSET_MS);
  if (chinaNow.getUTCHours() < RMRB_DAILY_AVAILABLE_HOUR) chinaNow.setUTCDate(chinaNow.getUTCDate() - 1);
  return [
    String(chinaNow.getUTCFullYear()).padStart(4, "0"),
    String(chinaNow.getUTCMonth() + 1).padStart(2, "0"),
    String(chinaNow.getUTCDate()).padStart(2, "0"),
  ].join("");
}

export const ARCHIVE_EARLIEST_ISSUE_ID = "19460515";

export interface SearchPeriodPreset {
  value: string;
  label: string;
  startDate: string;
  endDate: string;
}

// Search date shortcuts shared by Web and native clients so both offer the
// same historical boundaries. An empty `endDate` means "up to the latest
// available issue", which each client resolves at render time.
export const SEARCH_PERIOD_PRESETS: readonly SearchPeriodPreset[] = [
  { value: "new-democratic", label: "新民主主义革命", startDate: "19460515", endDate: "19490930" },
  { value: "socialist-construction", label: "社会主义革命和建设", startDate: "19491001", endDate: "19781217" },
  { value: "great-leap-forward", label: "大跃进", startDate: "19580101", endDate: "19601231" },
  { value: "cultural-revolution", label: "“文革”十年", startDate: "19660516", endDate: "19761006" },
  { value: "reform-opening", label: "改革开放新时期", startDate: "19781218", endDate: "20121107" },
  { value: "new-era", label: "新时代", startDate: "20121108", endDate: "" },
];

// Inclusive gaps in the protected archive. Keep this domain rule in the shared
// package so Web and native date pickers cannot offer known-missing issues.
const RMRB_MISSING_RANGES: ReadonlyArray<readonly [string, string]> = [
  ["19460628", "19460630"], ["19460708", "19460708"], ["19460902", "19460902"],
  ["19470102", "19470104"], ["19470123", "19470123"], ["19470516", "19470516"],
  ["19470702", "19470702"], ["19470902", "19470902"], ["19480102", "19480104"],
  ["19480210", "19480210"], ["19480516", "19480516"], ["19480902", "19480902"],
  ["19490102", "19490102"], ["19490130", "19490130"], ["19490502", "19490502"],
  ["19490708", "19490708"], ["19491007", "19491007"], ["19500102", "19500102"],
  ["19500218", "19500219"], ["19500502", "19500502"], ["19510102", "19510102"],
  ["19510206", "19510206"], ["19510502", "19510502"], ["19520102", "19520102"],
  ["19520127", "19520128"], ["19520502", "19520502"], ["19530102", "19530102"],
  ["19530215", "19530215"], ["19530502", "19530502"], ["19531002", "19531002"],
  ["19540102", "19540102"], ["19540203", "19540203"], ["19540502", "19540502"],
  ["20030417", "20030419"], ["20030421", "20030422"], ["20030424", "20030430"],
  ["20041206", "20041206"], ["20070101", "20070101"], ["20100611", "20100630"],
  ["20101224", "20101225"], ["20111030", "20111030"], ["20120524", "20120524"],
  ["20130101", "20140110"],
];

// CKXX's 925 missing dates encoded as a per-year day-of-year bitset. Each two
// hex characters represent eight days, least-significant bit first.
const CKXX_MISSING_DATE_BITS: Readonly<Record<string, string>> = {
  1957: "0000000000000000000000000000000200000000000000000000000000f0ffffffff070000000000000000000000",
  1958: "0200000000000e0000000000000000020000000000000008040280402010080402814c2010080402814020100804",
  1959: "12080402c1432010080402814020100a0402814020100804028140201008040281403c1008040281402010080402",
  1960: "030402794020100804028140201008060281402010080402814020100804028180201c0804028140201008040201",
  1961: "0381402010e801028140201008040283402010080402814020100804028140201008068140201008040281402010",
  1962: "412010083c0281402010080402814021100804028140201008040281402010080402874020100804028140201010",
  1963: "2110080f02814020ffff7f03814000130804028140201008040281402010080402014e2010080402814020100804",
  1964: "110804028178201008040281402010060402814020100804028140201008040281401c1008040285402010080402",
  1965: "010281802710080402814020100804038140201008040281402010080402814060710e0402814020100804028100",
  1966: "0381f0402010080402814020100804038140201008040281402010080402814020100e040281402010c8ffffff1f",
  1967: "03814020100804028140201008040283402010080402e1ffffff0f040281402010080e0281402010080402814000",
  1968: "834020e009040281402010080402014c201008040281402010080402814020100804388140201008040281402000",
  1969: "26100804028147201008040281402012080402814020100804028140201008040201040000000000000000000000",
  1971: "0000000000000000000000000000000000000000000000000000f0ffffffffffffff010000000000000000000000",
  1972: "00000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000",
  1973: "00000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000",
  1974: "0000000000000000000000000000000000000000000000000000000000000000000000000000000000c0ffffff1f",
  1980: "00000000004000000000000000000002000000000000000000000000000000000000040000000000000000000000",
  1981: "01000000080000000000000000000001000000000000000000000000000000000000020000000000000000000000",
  1982: "01000001000000000000000000000001000000000000000000000000000000000000020000000000000000000000",
  1983: "01000000000800000000000000000001000000000000000000000000000000000000020000000000000000000000",
  1984: "01000000010000000000000000000002000000000000000000000000000000000000040000000000000000000000",
  1985: "01000000000004000000000000000001000000000000000000000000000000000000020000000000000000000000",
  1986: "01000000800000000000000000000001000001000000000000000000000000000000020000000000000000000000",
  1987: "01000010000000000000000000000001000000000000000000000000000000000000020000000000000000000000",
  1988: "01000000008000000000000000000002000000000000000000000000000000040000000100000000000000000000",
  1990: "01000004000000000000000000000001000000000000000000000000000000000000000000000000000000000000",
  1991: "01000000000000000000000000000001000000000000000000000000000000000000020000000000000000000000",
  1992: "01000000040000000000000000000002000000000000000000000000000000000000040000000000000000000000",
  1996: "00000000000040000000000000000000000000000000000000000000000000000000000000000000000000000000",
};

function parseCalendarIssueId(issueId: string): { year: number; dayIndex: number } | null {
  if (!/^\d{8}$/.test(issueId)) return null;
  const year = Number(issueId.slice(0, 4));
  const month = Number(issueId.slice(4, 6));
  const day = Number(issueId.slice(6, 8));
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return { year, dayIndex: Math.floor((timestamp - Date.UTC(year, 0, 1)) / 86_400_000) };
}

function isCkxxMissing(_issueId: string, year: number, dayIndex: number): boolean {
  if (year === 1989) return true;
  const bits = CKXX_MISSING_DATE_BITS[String(year)];
  if (!bits) return false;
  const byte = Number.parseInt(bits.slice(Math.floor(dayIndex / 8) * 2, Math.floor(dayIndex / 8) * 2 + 2), 16);
  return (byte & (1 << (dayIndex % 8))) !== 0;
}

export function isArchiveNewspaperIssueAvailable(
  publication: "rmrb" | "ckxx",
  issueId: string,
  now = new Date(),
): boolean {
  const parsed = parseCalendarIssueId(issueId);
  if (!parsed) return false;
  if (publication === "rmrb") {
    if (issueId < "19460515" || issueId > getLatestRmrbAvailableDate(now)) return false;
    return !RMRB_MISSING_RANGES.some(([start, end]) => issueId >= start && issueId <= end);
  }
  if (issueId < "19570301" || issueId > "19981231") return false;
  return !isCkxxMissing(issueId, parsed.year, parsed.dayIndex);
}

function isAdaptiveCalendarMember(
  issueId: string,
  members: JojoAdaptiveCalendarMembers,
): boolean {
  const monthDay = issueId.slice(4, 6) + "-" + issueId.slice(6, 8);
  if (members.months?.includes(issueId.slice(4, 6))) return true;
  if (members.dates?.includes(monthDay)) return true;
  return members.ranges?.some(([start, end]) => monthDay >= start && monthDay <= end) ?? false;
}

/**
 * Evaluate a delivery adaptive calendar ("adaptive-calendar/1") for an
 * yyyyMMdd issue id. Mirrors the publisher's evaluator in
 * tools/content-pipeline/jojo_format.py: unlisted years inherit `default`,
 * `include` replaces the year's availability, `exclude` removes members.
 */
export function isAdaptiveCalendarDateAvailable(
  calendar: JojoAdaptiveCalendar,
  issueId: string,
): boolean {
  if (!/^\d{8}$/.test(issueId)) return false;
  const iso = `${issueId.slice(0, 4)}-${issueId.slice(4, 6)}-${issueId.slice(6, 8)}`;
  if (iso < calendar.startDate || iso > calendar.endDate) return false;
  const rule = calendar.years?.[issueId.slice(0, 4)];
  if (!rule) return calendar.default === "available";
  const member = isAdaptiveCalendarMember(issueId, "include" in rule ? rule.include : rule.exclude);
  return "include" in rule ? member : !member;
}

export function toSearchApiDate(issueId: string): string {
  return issueId.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
}

export function formatArchiveMagazineSeq(seq: number): string {
  if (seq > 90) return `增刊${seq % 90}`;
  return `第${seq}期`;
}

export function isArchivePageOutlineAvailable(
  publication: string,
  issueId: string,
): boolean {
  if (publication !== "rmrb" || !/^\d{8}$/.test(issueId)) return false;
  const year = Number(issueId.slice(0, 4));
  // Daily sync writes precise outlines from 2024-12-01, the earliest layout
  // page paper.people.com.cn still serves. Older issues rely on native bookmarks.
  return (year >= 1946 && year <= 1948)
    || (year >= 1949 && year <= 2007)
    || (year >= 2011 && year <= 2012)
    || issueId >= "20241201";
}

const ARCHIVE_PAGE_OUTLINE_TITLE = /^第\s*([〇零一二三四五六七八九十百\d０-９]+)\s*版(?:([（(:：\s].*))?$/u;
const ARCHIVE_CHINESE_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function toArchiveChinesePageNumber(value: string): string {
  const asciiValue = value.replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xfee0));
  if (!/^\d+$/.test(asciiValue)) return value;

  const pageNumber = Number(asciiValue);
  if (pageNumber < 10) return ARCHIVE_CHINESE_DIGITS[pageNumber] ?? asciiValue;
  if (pageNumber < 20) return `十${pageNumber === 10 ? "" : ARCHIVE_CHINESE_DIGITS[pageNumber % 10]}`;
  if (pageNumber < 100) {
    const ones = pageNumber % 10;
    return `${ARCHIVE_CHINESE_DIGITS[Math.floor(pageNumber / 10)]}十${ones === 0 ? "" : ARCHIVE_CHINESE_DIGITS[ones]}`;
  }
  return asciiValue;
}

export function normalizeArchivePageOutlineTitle(title: string): string | null {
  const match = ARCHIVE_PAGE_OUTLINE_TITLE.exec(title.trim());
  if (!match?.[1]) return null;

  const pageNumber = toArchiveChinesePageNumber(match[1]);
  let section = (match[2] ?? "").trim();
  if ((section.startsWith("（") && section.endsWith("）"))
    || (section.startsWith("(") && section.endsWith(")"))) {
    section = section.slice(1, -1).trim();
  } else {
    section = section.replace(/^[:：]\s*/, "").trim();
  }

  return `第${pageNumber}版${section ? `（${section}）` : ""}`;
}

export function normalizeArchiveSearchText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\u00ad\u200b]/gu, "");
}

const ARCHIVE_TRAILING_COLUMN_LABEL = /[（(][^（）()]{1,20}[）)]\s*$/u;

export function archiveOutlineTitleCandidates(title: string): string[] {
  const candidates: string[] = [];
  let value = title.trim();
  while (value && !candidates.includes(value)) {
    candidates.push(value);
    const next = value.replace(ARCHIVE_TRAILING_COLUMN_LABEL, "").trim();
    if (next === value) break;
    value = next;
  }
  return candidates;
}
