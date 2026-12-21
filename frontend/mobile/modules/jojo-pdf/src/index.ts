import {
  NativeModule,
  requireNativeViewManager,
  requireOptionalNativeModule,
  type EventSubscription,
} from "expo-modules-core";
import { createElement, forwardRef, type ComponentType } from "react";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";

export interface NativePdfOutlineNode {
  title: string;
  /** 1-based page number, or 0 / undefined when the bookmark is a non-navigable group. */
  page?: number;
  top?: number;
  left?: number;
  items?: NativePdfOutlineNode[];
}

export interface JojoPdfLoadedEvent {
  numPages: number;
  outline: NativePdfOutlineNode[];
}

export interface JojoPdfErrorEvent {
  message: string;
}

export interface JojoPdfPageChangedEvent {
  page: number;
  numPages: number;
  showBackTop: boolean;
}

export interface JojoPdfZoomChangedEvent {
  zoom: number;
}

export interface JojoPdfSearchResultEvent {
  status: "outline" | "found" | "no-text" | "not-found" | "unavailable";
  matches: number;
  page: number;
}

export interface JojoPdfSelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface JojoPdfSelectionEvent {
  page: number;
  text: string;
  rect: JojoPdfSelectionRect;
  viewport: {
    width: number;
    height: number;
  };
}

export interface JojoPdfExportProgressEvent {
  exportId: string;
  loadedBytes: number;
  totalBytes: number;
}

export interface JojoPdfExportResult {
  uri: string;
  path: string;
  bytesWritten: number;
}

export interface JojoPdfViewHandle {
  goToPage: (page: number, offsetRatio?: number) => Promise<void>;
  setZoom: (zoom: number) => Promise<void>;
  scrollToTop: () => Promise<void>;
  clearSelection: () => Promise<void>;
}

export interface JojoPdfViewProps extends ViewProps {
  url: string;
  joxObjectKey?: string;
  initialPage?: number;
  quality?: number;
  zoom?: number;
  eInkMode?: boolean;
  searchQuery?: string;
  searchQuote?: string;
  searchPage?: number;
  highlightTitle?: string;
  highlightPage?: number;
  highlightToken?: number;
  style?: StyleProp<ViewStyle>;
  onDocumentLoaded?: (event: { nativeEvent: JojoPdfLoadedEvent }) => void;
  onDocumentError?: (event: { nativeEvent: JojoPdfErrorEvent }) => void;
  onPageChanged?: (event: { nativeEvent: JojoPdfPageChangedEvent }) => void;
  onZoomChanged?: (event: { nativeEvent: JojoPdfZoomChangedEvent }) => void;
  onSearchResult?: (event: { nativeEvent: JojoPdfSearchResultEvent }) => void;
  onSelectionChanged?: (event: { nativeEvent: JojoPdfSelectionEvent }) => void;
  onSelectionDismissed?: () => void;
}

declare class JojoPdfNativeModule extends NativeModule<{
  onExportProgress(event: JojoPdfExportProgressEvent): void;
}> {
  exportPdfAsync(
    exportId: string,
    url: string,
    joxObjectKey: string | null,
    filename: string,
  ): Promise<JojoPdfExportResult>;
}

const nativeModule = requireOptionalNativeModule<JojoPdfNativeModule>("JojoPdf");

let cachedNativeView: ComponentType<JojoPdfViewProps & { ref?: unknown }> | null = null;

function getNativeView(): ComponentType<JojoPdfViewProps & { ref?: unknown }> {
  cachedNativeView ??= requireNativeViewManager("JojoPdf") as ComponentType<JojoPdfViewProps & { ref?: unknown }>;
  return cachedNativeView;
}

export const JojoPdfView = forwardRef<JojoPdfViewHandle, JojoPdfViewProps>(function JojoPdfView(props, ref) {
  const NativeView = getNativeView();
  return createElement(NativeView, { ...props, ref });
});

export function isJojoPdfNativeAvailable(): boolean {
  return nativeModule !== null;
}

export async function exportArchivePdfToCacheAsync({
  url,
  joxObjectKey,
  filename,
  onProgress,
}: {
  url: string;
  joxObjectKey?: string;
  filename: string;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}): Promise<JojoPdfExportResult> {
  if (!nativeModule) {
    throw new Error("当前客户端未包含原生 PDF 模块，请升级安装包后重试");
  }
  const exportId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  let subscription: EventSubscription | undefined;
  if (onProgress) {
    subscription = nativeModule.addListener("onExportProgress", (event) => {
      if (event.exportId === exportId && event.totalBytes > 0) {
        onProgress(event.loadedBytes, event.totalBytes);
      }
    });
  }
  try {
    return await nativeModule.exportPdfAsync(exportId, url, joxObjectKey ?? null, filename);
  } finally {
    subscription?.remove();
  }
}
