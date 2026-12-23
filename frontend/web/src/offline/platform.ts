import { isStandaloneWebApp } from "../pwa/standalone";

let desktopBooksEnabled = false;

/**
 * Enabled explicitly by the Electron desktop entry, and automatically when the
 * Web client runs as an installed Home Screen / Standalone Web App.
 * Ordinary browser tabs keep downloads disabled to avoid silent 7-day eviction.
 */
export function enableDesktopOfflineBooks(): void { desktopBooksEnabled = true; }
export function resetDesktopOfflineBooksForTest(): void { desktopBooksEnabled = false; }
export function supportsOfflineBooks(): boolean { return desktopBooksEnabled || isStandaloneWebApp(); }
