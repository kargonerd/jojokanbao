import { PUBLICATIONS, isKnownPublicationName } from "./archive/publications";

export const ARCHIVE_ROOT = "/archive";

export function archivePath(...segments: string[]): string {
  return [ARCHIVE_ROOT, ...segments.filter(Boolean)].join("/");
}

export function archiveIssuePath(publication: string, issue: string): string {
  return archivePath(publication, issue);
}

export function defaultArchiveIssuePath(publication: string, fallbackIssue?: string): string {
  if (isKnownPublicationName(publication)) {
    return archiveIssuePath(publication, PUBLICATIONS[publication].defaultId);
  }
  return fallbackIssue ? archiveIssuePath(publication, fallbackIssue) : archivePath(publication);
}
