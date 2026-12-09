import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { fetchArchiveDatasetIndex, isValidDatasetId } from "@jojo/content";
import { NotFoundPage } from "../../NotFoundPage";
import { archiveIssuePath, defaultArchiveIssuePath } from "../../routes";
import { archiveClient } from "../archiveClient";
import { isKnownPublicationName } from "../publications";

export function ArchivePublicationRedirect() {
  const { publication = "" } = useParams<{ publication: string }>();
  const [target, setTarget] = useState<string | null>(() => (
    isKnownPublicationName(publication) ? defaultArchiveIssuePath(publication) : null
  ));
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (!publication) {
      setNotFound(true);
      return;
    }
    if (isKnownPublicationName(publication)) {
      setTarget(defaultArchiveIssuePath(publication));
      setNotFound(false);
      return;
    }
    if (!isValidDatasetId(publication)) {
      setNotFound(true);
      return;
    }
    let cancelled = false;
    setTarget(null);
    setNotFound(false);
    void fetchArchiveDatasetIndex(archiveClient, publication).then(
      ({ entry, index }) => {
        if (cancelled) return;
        const publishedItems = index.items.filter((item) => item.publicationStatus !== "draft");
        const periodical = index.availability && "formatVersion" in index.availability
          ? index.availability
          : null;
        const calEnd = periodical?.pdf?.endDate || periodical?.text?.endDate;
        const fallbackIssue = entry.periodical?.defaultItemKey
          || index.periodical?.defaultItemKey
          || publishedItems[0]?.itemKey
          || (calEnd ? calEnd.replace(/-/g, "") : undefined);
        if (fallbackIssue) {
          setTarget(archiveIssuePath(publication, fallbackIssue));
        } else {
          setNotFound(true);
        }
      },
      () => {
        if (!cancelled) setNotFound(true);
      },
    );
    return () => { cancelled = true; };
  }, [publication]);

  if (target) return <Navigate to={target} replace />;
  if (notFound) return <NotFoundPage />;
  return null;
}
