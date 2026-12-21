export {};

declare global {
  type DesktopUpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error';

  interface DesktopUpdateState {
    supported: boolean;
    kind?: 'native' | 'renderer';
    phase: DesktopUpdatePhase;
    currentVersion: string;
    availableVersion?: string;
    progress?: number;
    message: string;
    checkedAt?: string;
  }

  interface DesktopSearchResponse {
    ok: boolean;
    status?: number;
    data?: unknown;
    error?: string;
  }

  interface DesktopArchivePdfSaveProgress {
    saveId: string;
    loadedBytes: number;
    totalBytes: number;
  }

  interface DesktopArchivePdfSaveResult {
    canceled: boolean;
    bytesWritten?: number;
  }

  interface JojoDesktopBridge {
    appName: string;
    platform?: NodeJS.Platform;
    getAppInfo?: () => Promise<{ version: string; rendererVersion?: string; platform: string; arch: string }>;
    resolveArchivePdfUrl?: (url: string, joxObjectKey?: string) => string;
    saveArchivePdf?: (payload: { saveId: string; url: string; joxObjectKey?: string; filename: string }) => Promise<DesktopArchivePdfSaveResult>;
    onArchivePdfSaveProgress?: (callback: (progress: DesktopArchivePdfSaveProgress) => void) => () => void;
    setFeatureAvailability?: (features: { rag: boolean; times: boolean }) => void;
    onNavigate?: (callback: (path: string) => void) => () => void;
    onCopyRequested?: (callback: () => void) => () => void;
    writeClipboardText?: (text: string) => Promise<boolean>;
    onCloseChoiceRequested?: (callback: () => void) => () => void;
    respondToCloseChoice?: (choice: 'tray' | 'quit' | 'cancel') => void;
    search?: (payload: Record<string, unknown>) => Promise<DesktopSearchResponse>;
    settings?: {
      getCloseBehavior: () => Promise<'ask' | 'tray' | 'quit'>;
      saveCloseBehavior: (behavior: 'ask' | 'tray' | 'quit') => Promise<'ask' | 'tray' | 'quit'>;
      getLaunchAtLogin: () => Promise<boolean>;
      saveLaunchAtLogin: (enabled: boolean) => Promise<boolean>;
    };
    updates?: {
      getState: () => Promise<DesktopUpdateState>;
      check: () => Promise<DesktopUpdateState>;
      install: () => Promise<void>;
      markRendererHealthy?: () => Promise<unknown>;
      onState: (callback: (state: DesktopUpdateState) => void) => () => void;
    };
  }

  interface Window {
    jojoDesktop?: JojoDesktopBridge;
  }
}
