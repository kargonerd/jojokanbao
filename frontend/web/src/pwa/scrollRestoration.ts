import { useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

const MAX_SAVED_POSITIONS = 48;
const savedPositions = new Map<string, number>();

export function isWindowScrolledRoute(pathname: string): boolean {
  if (
    pathname.startsWith("/book/")
    || pathname.startsWith("/archive/")
    || pathname === "/search"
    || pathname.startsWith("/rag")
    || pathname === "/times"
  ) {
    return false;
  }
  return true;
}

function safeScrollWindowTo(top: number): void {
  if (typeof window === "undefined" || typeof window.scrollTo !== "function") return;
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent) && window.scrollY === top) {
    return;
  }
  try {
    window.scrollTo(0, top);
  } catch {
    // Ignore environments without a full window scroll implementation.
  }
}

export function rememberScrollPosition(key: string, y: number): void {
  if (!key) return;
  savedPositions.delete(key);
  savedPositions.set(key, Math.max(0, Math.round(y)));
  while (savedPositions.size > MAX_SAVED_POSITIONS) {
    const oldest = savedPositions.keys().next().value;
    if (oldest === undefined) break;
    savedPositions.delete(oldest);
  }
}

export function getSavedScrollPosition(key: string): number | undefined {
  return savedPositions.get(key);
}

export function clearSavedScrollPositionsForTest(): void {
  savedPositions.clear();
}

export function RouteScrollMemory() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const activeRouteRef = useRef({ key: location.key, pathname: location.pathname, hash: location.hash });

  useEffect(() => {
    activeRouteRef.current = { key: location.key, pathname: location.pathname, hash: location.hash };
  }, [location.hash, location.key, location.pathname]);

  useEffect(() => {
    const onScroll = () => {
      const { key, pathname, hash } = activeRouteRef.current;
      if (!isWindowScrolledRoute(pathname) || hash) return;
      rememberScrollPosition(key, window.scrollY);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!isWindowScrolledRoute(location.pathname) || location.hash) return;
    if (navigationType === "POP") {
      const targetY = savedPositions.get(location.key);
      if (targetY === undefined) return;
      safeScrollWindowTo(targetY);
      const frame = window.requestAnimationFrame(() => {
        if (Math.abs(window.scrollY - targetY) > 4) safeScrollWindowTo(targetY);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    if (navigationType === "PUSH") {
      safeScrollWindowTo(0);
    }
  }, [location.hash, location.key, location.pathname, navigationType]);

  return null;
}
