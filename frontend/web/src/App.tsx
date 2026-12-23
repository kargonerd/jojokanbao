import { LibrarySettingsPage } from "./library/LibrarySettingsPage";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ArchivePublicationRedirect } from "./archive/components/ArchivePublicationRedirect";
import { Layout } from "./archive/components/Layout";
import { SearchPage } from "./archive/pages/SearchPage";
import { DonationPage } from "./archive/pages/SupportPage";
import { PUBLICATION_NAMES } from "./archive/publications";
import { NotFoundPage } from "./NotFoundPage";
import { AppLayout } from "./shell/AppLayout";
import { NotificationsPage } from "./notifications/NotificationsPage";
import { PERIODICALS } from "./library/catalog";
import { ARCHIVE_ROOT } from "./routes";
import { AccountEntry } from "./account/AccountEntry";
import { TimesSourceSettingsPage } from "./account/pages/TimesSourceSettingsPage";
import { startAccountSessionSync, useAccountSessionStore } from "./account/session";
import { AnalyticsRuntime } from "./analytics/AnalyticsRuntime";
import { supportsOfflineBooks } from "./offline/platform";
import { RouteScrollMemory } from "./pwa/scrollRestoration";
import { isStandaloneWebApp } from "./pwa/standalone";

const AccountConfirmation = lazy(() => import("./account/AccountConfirmation"));
// Load the title search dictionary only on routes that search the book catalog.
const HomePage = lazy(() =>
  import("./home/HomePage").then(({ HomePage }) => ({ default: HomePage })),
);
const LibraryPage = lazy(() =>
  import("./library/LibraryPage").then(({ LibraryPage }) => ({ default: LibraryPage })),
);
// Keep the client download adapter out of the Web entry bundle.
const BookshelfPage = lazy(() =>
  import("./library/BookshelfPage").then(({ BookshelfPage }) => ({ default: BookshelfPage })),
);
const SupportPage = lazy(() =>
  import("./archive/pages/SupportPage").then(({ SupportPage }) => ({ default: SupportPage })),
);
const LaunchCommemoration = lazy(() =>
  import("./home/LaunchCommemoration").then(({ LaunchCommemoration }) => ({ default: LaunchCommemoration })),
);
const DownloadPage = lazy(() =>
  import("./download/DownloadPage").then(({ DownloadPage }) => ({ default: DownloadPage })),
);
const IphoneInstallPage = lazy(() =>
  import("./download/IphoneInstallPage").then(({ IphoneInstallPage }) => ({ default: IphoneInstallPage })),
);
const ReaderPage = lazy(() =>
  import("./archive/pages/ReaderPage").then(({ ReaderPage }) => ({ default: ReaderPage })),
);
const BookReaderPage = lazy(() =>
  import("./rag/pages/ReaderPage").then(({ ReaderPage }) => ({ default: ReaderPage })),
);
const RagRoutes = lazy(() => import("./rag/RagRoutes"));
const TimesRoutes = lazy(() => import("./times/TimesRoutes"));
const OpenSourceLicensesPage = lazy(() =>
  import("./archive/pages/OpenSourceLicensesPage").then(({ OpenSourceLicensesPage }) => ({ default: OpenSourceLicensesPage })),
);

const archivePaths = [...PUBLICATION_NAMES] as const;

function ArchiveRedirect({ stripPrefix = "" }: { stripPrefix?: string }) {
  const location = useLocation();
  const pathname = `${ARCHIVE_ROOT}${location.pathname.slice(stripPrefix.length)}`;
  return <Navigate to={{ pathname, search: location.search, hash: location.hash }} replace />;
}

function LazyRoute({ children }: { children: ReactNode }) {
  return <Suspense fallback={null}>{children}</Suspense>;
}

function RuntimeBootstrap() {
  useEffect(() => {
    if (supportsOfflineBooks()) {
      void import("./offline/books")
        .then(({ startOfflineAccountSync }) => startOfflineAccountSync())
        .catch(() => undefined);
    }
    let preloadTimer: number | undefined;
    if (isStandaloneWebApp()) {
      preloadTimer = window.setTimeout(() => {
        void import("./home/HomePage").catch(() => undefined);
        void import("./library/LibraryPage").catch(() => undefined);
        void import("./library/BookshelfPage").catch(() => undefined);
      }, 450);
    }
    const stopAccountSync = startAccountSessionSync();
    return () => {
      if (preloadTimer !== undefined) window.clearTimeout(preloadTimer);
      stopAccountSync();
    };
  }, []);
  return null;
}

function AuthenticatedRoute({ children }: { children: ReactNode }) {
  const initialized = useAccountSessionStore((state) => state.initialized);
  const userId = useAccountSessionStore((state) => state.userId);
  const location = useLocation();
  if (!initialized) return null;
  if (!userId) {
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/account?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }
  return children;
}

function AccountRoute() {
  const initialized = useAccountSessionStore((state) => state.initialized);
  const userId = useAccountSessionStore((state) => state.userId);
  return (
    <AppLayout showHeader={initialized && Boolean(userId)}>
      <AccountEntry />
    </AppLayout>
  );
}

function archiveRoute() {
  return (
    <Route path={ARCHIVE_ROOT} element={<Layout />}>
      <Route index element={<Navigate to="/library" replace />} />
      <Route path=":publication/:id" element={<LazyRoute><ReaderPage /></LazyRoute>} />
      <Route path=":publication" element={<ArchivePublicationRedirect />} />
      <Route path="search" element={<SearchPage />} />
      <Route path="support" element={<LazyRoute><SupportPage /></LazyRoute>} />
      <Route path="support/licenses" element={<LazyRoute><OpenSourceLicensesPage /></LazyRoute>} />
    </Route>
  );
}

function MainRoutes() {
  return (
    <>
      <Routes>
        <Route path="/account" element={<AccountRoute />} />
        <Route path="/account/library" element={<AppLayout><LibrarySettingsPage /></AppLayout>} />
        <Route path="/account/times-sources" element={<AuthenticatedRoute><AppLayout><TimesSourceSettingsPage /></AppLayout></AuthenticatedRoute>} />
        <Route path="/account/confirm" element={<LazyRoute><AccountConfirmation /></LazyRoute>} />
        <Route path="/login" element={<Navigate to="/account" replace />} />

        <Route element={<AppLayout />}>
          <Route index element={<><LazyRoute><HomePage periodicals={PERIODICALS} /></LazyRoute><LazyRoute><LaunchCommemoration /></LazyRoute></>} />
          <Route path="bookshelf" element={<LazyRoute><BookshelfPage /></LazyRoute>} />
          <Route path="library" element={<LazyRoute><LibraryPage periodicals={PERIODICALS} /></LazyRoute>} />
          <Route path="library/:datasetId" element={<LazyRoute><LibraryPage periodicals={PERIODICALS} /></LazyRoute>} />
          <Route path="search" element={<div className="h-[calc(var(--app-viewport-height)-58px)] min-[721px]:h-[calc(var(--app-viewport-height)-64px)] overflow-hidden"><SearchPage /></div>} />
          <Route path="download" element={<LazyRoute><DownloadPage /></LazyRoute>} />
          <Route path="download/iphone" element={<LazyRoute><IphoneInstallPage /></LazyRoute>} />
          <Route path="support" element={<LazyRoute><SupportPage /></LazyRoute>} />
          <Route path="donate" element={<DonationPage />} />
          <Route path="support/licenses" element={<LazyRoute><OpenSourceLicensesPage /></LazyRoute>} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="rag/*" element={<AuthenticatedRoute><LazyRoute><RagRoutes /></LazyRoute></AuthenticatedRoute>} />
          <Route path="times/*" element={<AuthenticatedRoute><LazyRoute><TimesRoutes /></LazyRoute></AuthenticatedRoute>} />
        </Route>

        <Route path="/book/:notebookId/:sourceId" element={<LazyRoute><BookReaderPage /></LazyRoute>} />
        {archiveRoute()}
        <Route path="/reader/*" element={<ArchiveRedirect stripPrefix="/reader" />} />
        <Route path="/legacy/*" element={<Navigate to="/" replace />} />

        {archivePaths.map((path) => (
          <Route key={path} path={`/${path}/*`} element={<ArchiveRedirect />} />
        ))}

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}

export function AppRoutes() {
  return <><RuntimeBootstrap /><RouteScrollMemory /><AnalyticsRuntime /><MainRoutes /></>;
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
