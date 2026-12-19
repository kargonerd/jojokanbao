import { useEffect, useState } from "react";
import {
  ARCHIVE_PUBLICATION_BY_ID,
  fetchArchiveDatasetIndex,
  loadArchiveIssueEntries,
  type ArchiveIssueEntry,
  type ArchivePublicationName,
  type JojoAdaptiveCalendar,
  type JojoCatalogEntry,
  type JojoDatasetIndex,
  type JojoDatasetType,
  type JojoPeriodicalDisplayConfig,
} from "@jojo/content";
import { archiveClient } from "./archiveClient";

export interface ArchiveIssueGroup {
  groupLabel: string;
  items: ArchiveIssueEntry[];
}

/**
 * Group magazine item keys ("196419" → year 1964, seq 19) into the per-year
 * issue lists the picker needs, derived from the Delivery dataset index so a
 * published backfill is offered without a frontend config change.
 */
export function yearSeqMapFromItemKeys(itemKeys: string[]): Record<string, number[]> {
  const map: Record<string, number[]> = {};
  for (const itemKey of itemKeys) {
    if (!/^\d{6}$/.test(itemKey)) continue;
    const year = itemKey.slice(0, 4);
    const seq = Number(itemKey.slice(4));
    const seqs = map[year] ?? (map[year] = []);
    if (!seqs.includes(seq)) seqs.push(seq);
  }
  for (const seqs of Object.values(map)) seqs.sort((a, b) => a - b);
  return map;
}

export function groupsFromIssueEntries(entries: ArchiveIssueEntry[]): ArchiveIssueGroup[] {
  const byGroup = new Map<string, ArchiveIssueEntry[]>();
  for (const item of entries) {
    const group = byGroup.get(item.groupLabel) ?? [];
    group.push(item);
    byGroup.set(item.groupLabel, group);
  }
  return Array.from(byGroup.entries()).map(([groupLabel, items]) => ({ groupLabel, items }));
}

export interface ArchiveIssueOptionsState {
  /** 杂志：年份 → 升序期数列表。 */
  yearSeqMap: Record<string, number[]>;
  years: string[];
  /** 分组期次：用于卷期、周刊、总期号及非自适应日历报刊的二级选择。 */
  groups?: ArchiveIssueGroup[];
  /** 报纸：PDF 自适应日历（含 startDate/endDate 与每年缺档）。 */
  pdfCalendar: JojoAdaptiveCalendar | null;
  /** 报纸：纯文本自适应日历。 */
  textCalendar?: JojoAdaptiveCalendar | null;
  datasetType?: JojoDatasetType;
  datasetEntry?: JojoCatalogEntry;
  datasetIndex?: JojoDatasetIndex;
  issueScheme?: JojoPeriodicalDisplayConfig["issueScheme"];
  loading: boolean;
  error: string | null;
}

const EMPTY_OPTIONS: ArchiveIssueOptionsState = {
  yearSeqMap: {},
  years: [],
  groups: [],
  pdfCalendar: null,
  textCalendar: null,
  loading: false,
  error: null,
};

// One in-flight/resolved request per publication; a failed fetch is dropped so
// retry() can start over. Successful results stay cached for the session, and
// archiveClient's resource cache revalidates the underlying objects.
const cache = new Map<string, Promise<ArchiveIssueOptionsState>>();

function fetchIssueOptions(publication: string): Promise<ArchiveIssueOptionsState> {
  let promise = cache.get(publication);
  if (!promise) {
    promise = fetchArchiveDatasetIndex(archiveClient, publication).then(async ({ entry, index }) => {
      const known = publication in ARCHIVE_PUBLICATION_BY_ID
        ? ARCHIVE_PUBLICATION_BY_ID[publication as ArchivePublicationName]
        : undefined;
      const datasetType = entry.type ?? index.type;
      const periodicalType: "newspaper" | "magazine" =
        datasetType === "newspaper" || datasetType === "magazine"
          ? datasetType
          : known?.type ?? "magazine";
      const periodical = index.availability && "formatVersion" in index.availability
        ? index.availability
        : null;
      const pdfCalendar = periodical?.pdf?.format === "adaptive-calendar/1" ? periodical.pdf : null;
      const textCalendar = periodical?.text?.format === "adaptive-calendar/1" ? periodical.text : null;
      const issueScheme = entry.periodical?.issueScheme ?? index.periodical?.issueScheme;

      if (periodicalType === "newspaper" && (pdfCalendar || textCalendar)) {
        return {
          yearSeqMap: {},
          years: [],
          groups: [],
          pdfCalendar,
          textCalendar,
          datasetType,
          datasetEntry: entry,
          datasetIndex: index,
          issueScheme: issueScheme ?? "calendar-date",
          loading: false,
          error: null,
        };
      }

      const entries = await loadArchiveIssueEntries(archiveClient, publication);
      const yearSeqMap = yearSeqMapFromItemKeys(entries.map((item) => item.itemKey));
      return {
        yearSeqMap,
        years: Object.keys(yearSeqMap).sort(),
        groups: groupsFromIssueEntries(entries),
        pdfCalendar,
        textCalendar,
        datasetType,
        datasetEntry: entry,
        datasetIndex: index,
        issueScheme,
        loading: false,
        error: null,
      };
    });
    cache.set(publication, promise);
    promise.catch(() => cache.delete(publication));
  }
  return promise;
}

export function useArchiveIssueOptions(publication: string | null): ArchiveIssueOptionsState & { retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ArchiveIssueOptionsState>({
    ...EMPTY_OPTIONS,
    loading: Boolean(publication),
  });
  useEffect(() => {
    if (!publication) {
      setState(EMPTY_OPTIONS);
      return;
    }
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: null }));
    void fetchIssueOptions(publication).then(
      (options) => { if (!cancelled) setState(options); },
      (error: unknown) => {
        if (cancelled) return;
        setState({
          ...EMPTY_OPTIONS,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => { cancelled = true; };
  }, [publication, attempt]);
  return { ...state, retry: () => setAttempt((current) => current + 1) };
}
