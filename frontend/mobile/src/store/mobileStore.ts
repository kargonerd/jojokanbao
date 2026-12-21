import { DEFAULT_LIBRARY_SOURCES, normalizeLibrarySources, type LibrarySourceId } from "@jojo/content";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ReadingHistoryData } from "@jojo/content";
import type { BookReadingMode } from "../lib/bookReaderBridge";
import type { MobileBookAgentMessage } from "../lib/bookAgent";

export type BookPaperColor = "ivory" | "white" | "dark";

export interface BookAnnotation {
  id: string;
  /** Unowned entries are legacy/guest notes and never published automatically. */
  ownerId?: string | null;
  datasetId: string;
  itemKey: string;
  chapterId: string;
  chapterTitle: string;
  start: number;
  end: number;
  quote: string;
  prefix?: string;
  suffix?: string;
  note?: string;
  /** Missing on older local notes; false keeps the thought without its underline. */
  underlined?: boolean;
  createdAt: number;
}

type BookAnnotationInput = Omit<BookAnnotation, "id" | "createdAt">;

export interface RecentIssue {
  publication: string;
  issueId: string;
  title: string;
  subtitle: string;
  currentPage: number;
  totalPages: number;
  progress: number;
  updatedAt: number;
}

export interface RecentBook {
  datasetId: string;
  itemKey: string;
  title: string;
  subtitle: string;
  progress: number;
  chapterId?: string;
  spreadIndex?: number;
  scrollProgress?: number;
  chapterProgress?: number;
  updatedAt: number;
}

export interface MobileAiConversation {
  contentType?: "all" | "book" | "periodical";
  scopeMode?: "all" | "selected";
  id: string;
  ownerId: string;
  title: string;
  createdAt: number;
  lastMessageAt: number;
  selectedDatasetIds: string[];
  messages: MobileBookAgentMessage[];
}

interface RememberIssueInput extends Omit<RecentIssue, "progress" | "updatedAt"> {}

export function dedupeRecentIssues(issues: readonly RecentIssue[]): RecentIssue[] {
  const sorted = [...issues].sort((left, right) => right.updatedAt - left.updatedAt);
  const seen = new Set<string>();
  const out: RecentIssue[] = [];
  for (const item of sorted) {
    if (!item?.publication || seen.has(item.publication)) continue;
    seen.add(item.publication);
    out.push(item);
  }
  return out.slice(0, 8);
}

interface MobileState {
  analyticsEnabled: boolean;
  setAnalyticsEnabled: (enabled: boolean) => void;
  hapticsEnabled: boolean;
  textScale: 0.9 | 1 | 1.12;
  bookLineHeight: 1.75 | 1.95 | 2.15;
  bookReadingMode: BookReadingMode;
  bookPaperColor: BookPaperColor;
  bookFirstLineIndent: boolean;
  keepScreenAwake: boolean;
  allowLandscape: boolean;
  leftTapNext: boolean;
  recentIssues: RecentIssue[];
  recentBooks: RecentBook[];
  bookReadingSeconds: Record<string, number>;
  historyOwnerId?: string | null;
  historyClearedAt: number;
  historyAccounts: Record<string, ReadingHistoryData>;
  bookAnnotations: BookAnnotation[];
  aiConversations: MobileAiConversation[];
  timesLanguage: "zh-CN" | "original";
  timesReadArticleIds: string[];
  timesDisabledSourceIds: string[];
  librarySources: LibrarySourceId[];
  pdfClarity: 1 | 2 | 3 | null;
  setPdfClarity: (clarity: 1 | 2 | 3) => void;
  pdfSaveDirectoryUri: string | null;
  setPdfSaveDirectoryUri: (uri: string | null) => void;
  setLibrarySourceEnabled: (source: LibrarySourceId, enabled: boolean) => void;
  setHapticsEnabled: (enabled: boolean) => void;
  setTextScale: (scale: MobileState["textScale"]) => void;
  setBookLineHeight: (lineHeight: MobileState["bookLineHeight"]) => void;
  setBookReadingMode: (mode: BookReadingMode) => void;
  setBookPaperColor: (color: BookPaperColor) => void;
  setBookFirstLineIndent: (enabled: boolean) => void;
  setKeepScreenAwake: (enabled: boolean) => void;
  setAllowLandscape: (enabled: boolean) => void;
  setLeftTapNext: (enabled: boolean) => void;
  rememberIssue: (issue: RememberIssueInput) => void;
  rememberBook: (book: Omit<RecentBook, "updatedAt">) => void;
  addBookReadingSeconds: (key: string, seconds: number) => void;
  addBookAnnotation: (annotation: BookAnnotationInput) => BookAnnotation;
  updateBookAnnotationNote: (id: string, note: string) => void;
  claimLegacyBookAnnotations: (datasetId: string, itemKey: string, ownerId: string) => void;
  removeBookAnnotation: (id: string) => void;
  removeBookAnnotationMark: (id: string) => void;
  upsertAiConversation: (conversation: MobileAiConversation) => void;
  removeAiConversation: (id: string, ownerId: string) => void;
  setTimesLanguage: (language: MobileState["timesLanguage"]) => void;
  setTimesSourceEnabled: (sourceId: string, enabled: boolean, availableSourceIds: string[]) => boolean;
  setAllTimesSourcesEnabled: (enabled: boolean, availableSourceIds: string[]) => void;
  enableAllTimesSources: () => void;
  markTimesArticleRead: (articleId: string) => void;
  clearRecentIssues: () => void;
  clearRecentReading: () => void;
}

export const useMobileStore = create<MobileState>()(
  persist(
    (set) => ({
      analyticsEnabled: true,
      setAnalyticsEnabled: (analyticsEnabled) => set({ analyticsEnabled }),
      hapticsEnabled: true,
      textScale: 1,
      bookLineHeight: 1.95,
      bookReadingMode: "paged",
      bookPaperColor: "ivory",
      bookFirstLineIndent: true,
      keepScreenAwake: true,
      allowLandscape: true,
      leftTapNext: false,
      recentIssues: [],
      recentBooks: [],
      bookReadingSeconds: {},
      historyClearedAt: 0,
      historyAccounts: {},
      bookAnnotations: [],
      aiConversations: [],
      timesLanguage: "zh-CN",
      timesReadArticleIds: [],
      timesDisabledSourceIds: [],
      librarySources: [...DEFAULT_LIBRARY_SOURCES],
      pdfClarity: null,
      setPdfClarity: (pdfClarity) => set({ pdfClarity }),
      pdfSaveDirectoryUri: null,
      setPdfSaveDirectoryUri: (pdfSaveDirectoryUri) => set({ pdfSaveDirectoryUri }),
      setLibrarySourceEnabled: (source, enabled) => set((state) => ({ librarySources: normalizeLibrarySources(enabled ? [...state.librarySources, source] : state.librarySources.filter((id) => id !== source)) })),
      setHapticsEnabled: (hapticsEnabled) => set({ hapticsEnabled }),
      setTextScale: (textScale) => set({ textScale }),
      setBookLineHeight: (bookLineHeight) => set({ bookLineHeight }),
      setBookReadingMode: (bookReadingMode) => set({ bookReadingMode }),
      setBookPaperColor: (bookPaperColor) => set({ bookPaperColor }),
      setBookFirstLineIndent: (bookFirstLineIndent) => set({ bookFirstLineIndent }),
      setKeepScreenAwake: (keepScreenAwake) => set({ keepScreenAwake }),
      setAllowLandscape: (allowLandscape) => set({ allowLandscape }),
      setLeftTapNext: (leftTapNext) => set({ leftTapNext }),
      rememberIssue: (issue) => set((state) => {
        const currentPage = Math.max(1, Math.floor(issue.currentPage || 1));
        const totalPages = Math.max(0, Math.floor(issue.totalPages || 0));
        const progress = totalPages > 0 ? Math.min(100, Math.round((currentPage / totalPages) * 100)) : 0;
        const entry: RecentIssue = { ...issue, currentPage, totalPages, progress, updatedAt: Date.now() };
        return {
          recentIssues: [
            entry,
            ...state.recentIssues.filter((candidate) => candidate.publication !== issue.publication),
          ].slice(0, 8),
        };
      }),
      rememberBook: (book) => set((state) => {
        const entry: RecentBook = {
          ...book,
          progress: Math.max(0, Math.min(100, Math.round(book.progress || 0))),
          spreadIndex: typeof book.spreadIndex === "number"
            ? Math.max(0, Math.floor(book.spreadIndex))
            : undefined,
          scrollProgress: typeof book.scrollProgress === "number"
            ? Math.max(0, Math.min(1, book.scrollProgress))
            : undefined,
          updatedAt: Date.now(),
        };
        return {
          recentBooks: [
            entry,
            ...state.recentBooks.filter((candidate) => (
              candidate.datasetId !== book.datasetId || candidate.itemKey !== book.itemKey
            )),
          ].slice(0, 8),
        };
      }),
      addBookReadingSeconds: (key, seconds) => {
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        set((state) => ({ bookReadingSeconds: {
          ...state.bookReadingSeconds,
          [key]: (state.bookReadingSeconds[key] ?? 0) + seconds,
        } }));
      },
      addBookAnnotation: (annotation) => {
        const created: BookAnnotation = {
          ...annotation,
          id: `annotation_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          createdAt: Date.now(),
        };
        set((state) => ({ bookAnnotations: [created, ...state.bookAnnotations] }));
        return created;
      },
      updateBookAnnotationNote: (id, note) => set((state) => ({
        bookAnnotations: state.bookAnnotations.map((annotation) => (
          annotation.id === id ? { ...annotation, note: note.trim() || undefined } : annotation
        )),
      })),
      claimLegacyBookAnnotations: (datasetId, itemKey, ownerId) => {
        if (!ownerId) return;
        set((state) => ({ bookAnnotations: state.bookAnnotations.map((annotation) => (
          annotation.ownerId == null && annotation.datasetId === datasetId && annotation.itemKey === itemKey
            ? { ...annotation, ownerId } : annotation
        )) }));
      },
      removeBookAnnotation: (id) => set((state) => ({
        bookAnnotations: state.bookAnnotations.filter((annotation) => annotation.id !== id),
      })),
      removeBookAnnotationMark: (id) => set((state) => ({
        bookAnnotations: state.bookAnnotations.flatMap((annotation) => annotation.id !== id
          ? [annotation] : annotation.note?.trim() ? [{ ...annotation, underlined: false }] : []),
      })),
      upsertAiConversation: (conversation) => set((state) => ({
        aiConversations: [
          conversation,
          ...state.aiConversations.filter((candidate) => (
            candidate.id !== conversation.id || candidate.ownerId !== conversation.ownerId
          )),
        ]
          .sort((left, right) => right.lastMessageAt - left.lastMessageAt)
          .slice(0, 30),
      })),
      removeAiConversation: (id, ownerId) => set((state) => ({
        aiConversations: state.aiConversations.filter((candidate) => (
          candidate.id !== id || candidate.ownerId !== ownerId
        )),
      })),
      setTimesLanguage: (timesLanguage) => set({ timesLanguage }),
      setTimesSourceEnabled: (sourceId, enabled, availableSourceIds) => {
        let changed = false;
        set((state) => {
          const disabled = new Set(state.timesDisabledSourceIds);
          if (enabled) {
            changed = disabled.delete(sourceId);
          } else {
            const enabledCount = availableSourceIds.filter((id) => !disabled.has(id)).length;
            if (enabledCount <= 1 || disabled.has(sourceId)) return state;
            disabled.add(sourceId);
            changed = true;
          }
          return changed ? { timesDisabledSourceIds: [...disabled] } : state;
        });
        return changed;
      },
      setAllTimesSourcesEnabled: (enabled, availableSourceIds) => set({
        timesDisabledSourceIds: enabled ? [] : availableSourceIds.slice(1),
      }),
      enableAllTimesSources: () => set({ timesDisabledSourceIds: [] }),
      markTimesArticleRead: (articleId) => set((state) => ({
        timesReadArticleIds: [
          ...state.timesReadArticleIds.filter((candidate) => candidate !== articleId),
          articleId,
        ].slice(-500),
      })),
      clearRecentIssues: () => set({ recentIssues: [] }),
      clearRecentReading: () => set({ recentIssues: [], recentBooks: [], historyClearedAt: Date.now() }),
    }),
    {
      name: "jojo-mobile-preferences-v1",
      storage: createJSONStorage(() => AsyncStorage),
      merge: (saved, current) => {
        const persisted = saved as Partial<MobileState> | undefined;
        return {
          ...current,
          ...persisted,
          recentIssues: Array.isArray(persisted?.recentIssues)
            ? dedupeRecentIssues(persisted.recentIssues)
            : current.recentIssues,
          librarySources: normalizeLibrarySources(persisted?.librarySources ?? current.librarySources),
        };
      },
      partialize: ({ analyticsEnabled, hapticsEnabled, textScale, bookLineHeight, bookReadingMode, bookPaperColor, bookFirstLineIndent, keepScreenAwake, allowLandscape, leftTapNext, recentIssues, recentBooks, historyOwnerId, historyClearedAt, historyAccounts, bookReadingSeconds, bookAnnotations, aiConversations, timesLanguage, timesReadArticleIds, timesDisabledSourceIds, librarySources, pdfClarity, pdfSaveDirectoryUri }) => ({
        analyticsEnabled,
        historyOwnerId, historyClearedAt, historyAccounts,
        hapticsEnabled,
        textScale,
        bookLineHeight,
        bookReadingMode,
        bookPaperColor,
        bookFirstLineIndent,
        keepScreenAwake,
        allowLandscape,
        leftTapNext,
        recentIssues,
        recentBooks,
        bookReadingSeconds,
        bookAnnotations,
        aiConversations,
        timesLanguage,
        timesReadArticleIds,
        timesDisabledSourceIds,
        librarySources,
        pdfClarity,
        pdfSaveDirectoryUri,
      }),
    },
  ),
);
