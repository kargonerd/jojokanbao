import { useEffect, useRef, useState } from "react";
import { loadBookCoverUrl } from "../rag/content";
import { cachedDatasetCoverUrl, loadDatasetCoverUrl } from "./datasetCover";

const loadedCoverUrls = new Map<string, string>();
const coverRetryDelays = [600, 1800];

export function BookCover({
  className = "library-cover",
  title,
  tone,
  datasetId,
  itemKey,
  coverObject,
  coverSha256,
  fallbackImage,
  disableBookCoverLookup = false,
  lazy = true,
}: {
  className?: string;
  title: string;
  tone: string;
  datasetId: string;
  itemKey?: string;
  coverObject?: string;
  coverSha256?: string;
  fallbackImage?: string;
  disableBookCoverLookup?: boolean;
  lazy?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const directCache = cachedDatasetCoverUrl(coverObject);
  const cacheKey = coverObject ? `obj:${coverObject}` : `${datasetId}:${itemKey ?? ""}`;
  const initialCachedUrl = directCache || loadedCoverUrls.get(cacheKey) || (!coverObject && fallbackImage) || "";
  const noCoverAvailable = !coverObject && !fallbackImage && disableBookCoverLookup;
  const [imageUrl, setImageUrl] = useState(initialCachedUrl);
  const [loaded, setLoaded] = useState(() => noCoverAvailable || Boolean(initialCachedUrl) || (!coverObject && Boolean(fallbackImage)) || loadedCoverUrls.has(cacheKey));
  const [inView, setInView] = useState(() => !lazy || Boolean(initialCachedUrl) || typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (inView || !lazy || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const element = containerRef.current;
    if (!element) {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [inView, lazy]);

  useEffect(() => {
    if (coverObject) {
      const direct = cachedDatasetCoverUrl(coverObject);
      if (direct) {
        loadedCoverUrls.set(cacheKey, direct);
        setImageUrl(direct);
        setLoaded(true);
        return;
      }
    } else if (fallbackImage) {
      setImageUrl(fallbackImage);
      setLoaded(true);
      return;
    } else if (disableBookCoverLookup) {
      setImageUrl("");
      setLoaded(true);
      return;
    } else {
      const cached = loadedCoverUrls.get(cacheKey);
      if (cached) {
        setImageUrl(cached);
        setLoaded(true);
        return;
      }
    }
    if (!inView) return;

    let active = true;
    let timer: number | undefined;
    setImageUrl("");
    setLoaded(false);

    const fetchCover = coverObject
      ? () => loadDatasetCoverUrl(coverObject, coverSha256)
      : () => loadBookCoverUrl(datasetId, itemKey);

    const attempt = (retry: number) => {
      void fetchCover().then((url) => {
        if (!active) return;
        if (url) {
          loadedCoverUrls.set(cacheKey, url);
          setImageUrl(url);
        } else if (fallbackImage) {
          setImageUrl(fallbackImage);
        }
        setLoaded(true);
      }).catch(() => {
        if (!active) return;
        const delay = coverRetryDelays[retry];
        if (delay === undefined) {
          if (fallbackImage) setImageUrl(fallbackImage);
          setLoaded(true);
          return;
        }
        timer = window.setTimeout(() => { if (active) attempt(retry + 1); }, delay);
      });
    };

    attempt(0);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [cacheKey, coverObject, coverSha256, datasetId, disableBookCoverLookup, fallbackImage, inView, itemKey]);

  return (
    <div
      ref={containerRef}
      className={`${className} book-cover book-cover-${tone}${imageUrl ? " has-image" : loaded ? "" : " is-loading"}`}
    >
      {imageUrl ? (
        <img
          src={imageUrl}
          alt=""
          loading={lazy ? "lazy" : undefined}
          onError={() => {
            loadedCoverUrls.delete(cacheKey);
            setImageUrl(fallbackImage && imageUrl !== fallbackImage ? fallbackImage : "");
            setLoaded(true);
          }}
        />
      ) : loaded ? <b>{title}</b> : null}
    </div>
  );
}
