import {
  ARCHIVE_PUBLICATION_BY_ID,
  JOJO_AI_PERIODICAL_IDS,
  isLibraryBookVisible,
} from "@jojo/content";
import { useLibraryPreferencesStore } from "../library/preferencesStore";
import { useAccountSessionStore } from "../account/session";
import type { RagNotebook } from "./types";

export type RagContentType = "all" | "book" | "periodical";

export const ALL_RAG_SOURCES_LABEL = "全部报刊 + 书籍";

export function isPeriodicalNotebookType(type?: string): boolean {
  return type === "newspaper" || type === "magazine";
}

export function allSourcesSelected(availableIds: string[], selectedIds: string[]): boolean {
  return availableIds.length > 0 && availableIds.every((id) => selectedIds.includes(id));
}

export function selectedContentType(
  selectedIds: string[],
  notebooks: readonly RagNotebook[] = [],
): RagContentType {
  const byId = new Map(notebooks.map((notebook) => [notebook.id, notebook]));
  const isPeriodicalId = (id: string) => {
    const matched = byId.get(id);
    if (matched) return isPeriodicalNotebookType(matched.type);
    return JOJO_AI_PERIODICAL_IDS.some((paper) => paper === id);
  };
  const hasPeriodicals = selectedIds.some(isPeriodicalId);
  const hasBooks = selectedIds.some((id) => !isPeriodicalId(id));
  return hasBooks && hasPeriodicals ? "all" : hasBooks ? "book" : hasPeriodicals ? "periodical" : "all";
}

export function scopeNotebooks(notebooks: RagNotebook[], contentType: RagContentType): RagNotebook[] {
  const signedIn = Boolean(useAccountSessionStore.getState().userId);
  const enabledSources = useLibraryPreferencesStore.getState().enabledSources;
  const hasCatalogPeriodicals = notebooks.some((notebook) => isPeriodicalNotebookType(notebook.type));
  const periodicals = hasCatalogPeriodicals
    ? notebooks.filter((notebook) => (
        isPeriodicalNotebookType(notebook.type)
        && isLibraryBookVisible(notebook, signedIn, enabledSources)
      ))
    : JOJO_AI_PERIODICAL_IDS.map((id) => ({
        id,
        title: ARCHIVE_PUBLICATION_BY_ID[id].title,
        type: ARCHIVE_PUBLICATION_BY_ID[id].type,
      }));
  const books = notebooks.filter((notebook) => (
    (!notebook.type || notebook.type === "book" || notebook.type === "book-series")
    && isLibraryBookVisible(notebook, signedIn, enabledSources)
  ));
  return contentType === "all" ? [...periodicals, ...books] : contentType === "periodical" ? periodicals : books;
}
