import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { PdfViewer, selectResidentPages } from "../../packages/pdf-viewer/src/PdfViewer";
import {
  computePdfViewportTile,
  getOversizedPdfPageCrop,
  getSafePdfRenderScale,
  isAppleWebKitCanvasConstrained,
  MAX_PDF_CANVAS_PIXELS,
  WEBKIT_MAX_PDF_CANVAS_DIMENSION,
  WEBKIT_MAX_PDF_CANVAS_PIXELS,
} from "../../packages/pdf-viewer/src/PdfPage";

const textLayerMocks = vi.hoisted(() => ({
  instances: [] as Array<{ container: HTMLElement; viewport: unknown }>,
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  normalizeUnicode: (value: string) => value.normalize("NFKC"),
  stopEvent: (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  },
  TextLayer: class MockTextLayer {
    private readonly container: HTMLElement;

    constructor({ container, viewport }: { container: HTMLElement; viewport: unknown }) {
      this.container = container;
      textLayerMocks.instances.push({ container, viewport });
    }

    async render() {
      const span = window.document.createElement("span");
      span.textContent = "可复制文本";
      this.container.append(span);
    }

    cancel() {}
  },
}));

interface ObserverRecord {
  callback: IntersectionObserverCallback;
  options?: IntersectionObserverInit;
  elements: Set<Element>;
}

const observers: ObserverRecord[] = [];

class MockIntersectionObserver {
  readonly root: Element | Document | null = null;
  readonly rootMargin = "0px";
  readonly thresholds: readonly number[] = [0];
  private readonly record: ObserverRecord;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.record = { callback, options, elements: new Set() };
    observers.push(this.record);
  }

  observe = (element: Element) => this.record.elements.add(element);
  unobserve = (element: Element) => this.record.elements.delete(element);
  disconnect = () => this.record.elements.clear();
  takeRecords = (): IntersectionObserverEntry[] => [];
}

function createDocument(numPages: number) {
  const getPage = vi.fn(() => new Promise(() => {}));
  return {
    document: { numPages, getPage } as unknown as PDFDocumentProxy,
    getPage,
  };
}

async function renderViewer(
  document: PDFDocumentProxy,
  initialPage = 1,
  suppressPageLoading = false,
  zoomEnabled = false,
  zoom = 1,
) {
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <PdfViewer
        document={document}
        initialPage={initialPage}
        suppressPageLoading={suppressPageLoading}
        zoomEnabled={zoomEnabled}
        zoom={zoom}
      />,
    );
  });
  return {
    host,
    rerender: async (nextZoomEnabled = zoomEnabled, nextZoom = zoom) => {
      await act(async () => {
        root.render(
          <PdfViewer
            document={document}
            initialPage={initialPage}
            suppressPageLoading={suppressPageLoading}
            zoomEnabled={nextZoomEnabled}
            zoom={nextZoom}
          />,
        );
      });
    },
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

function dispatchPointer(
  element: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: { pointerId: number; clientX: number; clientY: number; pointerType?: string },
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId },
    pointerType: { value: init.pointerType ?? "touch" },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
    button: { value: 0 },
    shiftKey: { value: false },
  });
  element.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  observers.length = 0;
  textLayerMocks.instances.length = 0;
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
    callback(new Blob(["tile"], { type: "image/png" }));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  window.document.body.innerHTML = "";
});

describe("PdfViewer demand loading", () => {
  it("shows a full-height page loading state before the first canvas resolves", async () => {
    const { document } = createDocument(1);
    const view = await renderViewer(document);

    expect(view.host.textContent).toContain("正在加载第 1 页");
    expect(view.host.querySelector("[data-pdf-page-content]")?.className).toContain("h-full");
    const loadingMessage = view.host.querySelector("[data-pdf-page-loading] > div");
    expect(loadingMessage?.className).toContain("sticky");
    expect(loadingMessage?.className).toContain("top-[50vh]");
    expect(loadingMessage?.className).toContain("-translate-y-1/2");

    await view.unmount();
  });

  it("suppresses the page-level loading prompt while a parent overlay is visible", async () => {
    const { document } = createDocument(1);
    const view = await renderViewer(document, 1, true);

    expect(view.host.querySelector("[data-pdf-page-loading]")).toBeNull();

    await view.unmount();
  });

  it("keeps the page loading prompt centered in the visible width after zooming", async () => {
    const { document } = createDocument(1);
    const view = await renderViewer(document, 1, false, true, 2);

    const loadingMessage = view.host.querySelector<HTMLElement>("[data-pdf-page-loading-message]");
    expect(loadingMessage?.className).toContain("left-0");
    expect(loadingMessage?.style.width).toBe("50%");

    await view.unmount();
  });

  it("renders an aligned selectable text layer for loaded pages", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    const streamTextContent = vi.fn(() => new ReadableStream());
    const page = {
      getViewport: ({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
        scale,
        rotation: 0,
        rawDims: { pageWidth: 600, pageHeight: 800, pageX: 0, pageY: 0 },
      }),
      render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
      streamTextContent,
      cleanup: vi.fn(),
    };
    const document = {
      numPages: 1,
      getPage: vi.fn().mockResolvedValue(page),
    } as unknown as PDFDocumentProxy;
    const view = await renderViewer(document);

    await vi.waitFor(() => {
      expect(view.host.querySelector("[data-pdf-text-layer] span")?.textContent).toBe("可复制文本");
    });
    expect(streamTextContent).toHaveBeenCalledWith({
      includeMarkedContent: true,
      disableNormalization: true,
    });
    expect(textLayerMocks.instances).toHaveLength(1);
    expect(textLayerMocks.instances[0]?.container.style.getPropertyValue("--total-scale-factor")).toBe("0.5");
    expect(textLayerMocks.instances[0]?.container.style.getPropertyValue("--scale-round-x")).toBe("1px");
    expect(textLayerMocks.instances[0]?.container.style.getPropertyValue("--scale-round-y")).toBe("1px");

    await view.rerender(true, 2);
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 220));
    });
    expect(textLayerMocks.instances[0]?.container.style.getPropertyValue("--total-scale-factor")).toBe("0.5");
    expect(view.host.querySelector<HTMLElement>("[data-pdf-text-layer-scale]")?.style.transform).toBe("scale(2)");
    expect(view.host.querySelector("[data-pdf-viewer]")?.getAttribute("data-render-zoom")).toBe("2");
    expect(textLayerMocks.instances).toHaveLength(1);
    expect(streamTextContent).toHaveBeenCalledTimes(1);
    expect(page.render).toHaveBeenCalledTimes(2);
    expect(view.host.querySelector("[data-pdf-page-loading]")).toBeNull();

    await view.unmount();
  });

  it("waits for zoom to settle before upgrading the canvas resolution", async () => {
    const { document } = createDocument(1);
    const view = await renderViewer(document);

    expect(view.host.querySelector("[data-pdf-viewer]")?.getAttribute("data-render-zoom")).toBe("1");
    await view.rerender(true, 3);
    expect(view.host.querySelector("[data-pdf-viewer]")?.getAttribute("data-zoom")).toBe("3");
    expect(view.host.querySelector("[data-pdf-viewer]")?.getAttribute("data-render-zoom")).toBe("1");

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 220));
    });
    expect(view.host.querySelector("[data-pdf-viewer]")?.getAttribute("data-render-zoom")).toBe("3");

    await view.unmount();
  });

  it("keeps an observable lightweight slot for every page", async () => {
    const { document, getPage } = createDocument(100);
    const view = await renderViewer(document);

    expect(view.host.querySelectorAll("[data-pdf-page]")).toHaveLength(100);
    expect(view.host.querySelector("#page-100")).not.toBeNull();
    expect(view.host.querySelector("[data-page-state='placeholder']")).not.toBeNull();
    expect((view.host.querySelector("#page-1") as HTMLElement).style.minHeight).toBe("");
    expect((view.host.querySelector("#page-1") as HTMLElement).style.aspectRatio).not.toBe("");
    expect(getPage).toHaveBeenCalledWith(1);

    await view.unmount();
  });

  it("loads a far page when fast scrolling brings its slot into range", async () => {
    const { document, getPage } = createDocument(100);
    const view = await renderViewer(document);
    const page80 = view.host.querySelector("#page-80");
    const loadingObserver = observers.find((observer) => observer.options?.rootMargin === "25% 0px");

    expect(page80).not.toBeNull();
    expect(loadingObserver?.elements.has(page80!)).toBe(true);

    await act(async () => {
      loadingObserver?.callback([
        {
          target: page80!,
          isIntersecting: true,
          boundingClientRect: { top: 100, bottom: 900 },
        } as IntersectionObserverEntry,
      ], {} as IntersectionObserver);
    });

    expect(getPage).toHaveBeenCalledWith(80);
    expect(view.host.querySelector("#page-80")?.getAttribute("data-page-state")).toBe("loaded");

    await act(async () => {
      loadingObserver?.callback([
        {
          target: page80!,
          isIntersecting: false,
          boundingClientRect: { top: -2_000, bottom: -1_200 },
        } as IntersectionObserverEntry,
      ], {} as IntersectionObserver);
    });

    expect(view.host.querySelector("#page-80")?.getAttribute("data-page-state")).toBe("placeholder");
    expect(view.host.querySelector("#page-80 canvas")).toBeNull();

    await view.unmount();
  });

  it("keeps at most three nearby rendered pages and mounts only the active page text layer on mobile", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: true,
      media: "(max-width: 767px)",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })));
    const { document } = createDocument(10);
    const view = await renderViewer(document);
    const loadingObserver = observers.find((observer) => observer.options?.rootMargin === "5% 0px");
    const pages = [2, 3, 4].map((pageNumber) => view.host.querySelector(`#page-${pageNumber}`)!);

    await act(async () => {
      loadingObserver?.callback(pages.map((target, index) => ({
        target,
        isIntersecting: true,
        boundingClientRect: { top: 100 + index * 800, bottom: 900 + index * 800 },
      } as IntersectionObserverEntry)), {} as IntersectionObserver);
    });

    const loadedPages = [...view.host.querySelectorAll("[data-page-state='loaded']")]
      .map((element) => element.getAttribute("data-page"));
    expect(loadedPages).toEqual(["1", "2", "3"]);
    expect(view.host.querySelectorAll("[data-pdf-text-layer]")).toHaveLength(1);
    expect(view.host.querySelector("#page-1 [data-pdf-text-layer]")).not.toBeNull();
    expect(view.host.querySelector("#page-2 [data-pdf-text-layer]")).toBeNull();
    expect(view.host.querySelector("#page-3 [data-pdf-text-layer]")).toBeNull();

    await view.unmount();
  });

  it("clamps an invalid initial page instead of rendering a blank document", async () => {
    const { document, getPage } = createDocument(12);
    const view = await renderViewer(document, 500);

    expect(getPage).toHaveBeenCalledWith(12);
    expect(view.host.querySelector("#page-12")?.getAttribute("data-page-state")).toBe("loaded");

    await view.unmount();
  });

  it("caps oversized render requests to a safe canvas pixel budget", () => {
    const pageWidth = 1_065;
    const pageHeight = 1_501;
    const scale = getSafePdfRenderScale({
      pageWidth,
      pageHeight,
      containerWidth: 1_248,
      devicePixelRatio: 2,
      requestedScale: 10,
    });

    expect(pageWidth * scale * pageHeight * scale).toBeLessThanOrEqual(MAX_PDF_CANVAS_PIXELS + 1);
    expect(scale).toBeLessThan(10);
  });

  it("crops a double-width page only when recorded content stays inside the reference page", () => {
    const referencePage = { width: 1_068.8, height: 1_500.8, rotation: 0 };
    const crop = getOversizedPdfPageCrop({
      pageWidth: 2_195.72,
      pageHeight: 1_500.28,
      pageRotation: 0,
      referencePage,
      contentBounds: { minX: 0.01, minY: 0.02, maxX: 0.47, maxY: 0.98 },
    });

    expect(crop).toEqual({ width: referencePage.width, height: 1_500.28 });
    expect(getOversizedPdfPageCrop({
      pageWidth: 2_195.72,
      pageHeight: 1_500.28,
      pageRotation: 0,
      referencePage,
      contentBounds: { minX: 0.01, minY: 0.02, maxX: 0.98, maxY: 0.98 },
    })).toBeNull();
  });

  it("automatically restores a left-anchored double-width page to the reference page size", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    const referencePage = {
      getViewport: ({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 840 * scale,
        scale,
        rotation: 0,
        rawDims: { pageWidth: 600, pageHeight: 840, pageX: 0, pageY: 0 },
      }),
    };
    const recordedBBoxes = {
      length: 1,
      isEmpty: () => false,
      minX: () => 0.01,
      minY: () => 0.02,
      maxX: () => 0.47,
      maxY: () => 0.98,
    };
    const oversizedPage = {
      recordedBBoxes,
      getViewport: ({ scale }: { scale: number }) => ({
        width: 1_230 * scale,
        height: 840 * scale,
        scale,
        rotation: 0,
        rawDims: { pageWidth: 1_230, pageHeight: 840, pageX: 0, pageY: 0 },
      }),
      render: vi.fn((_params?: unknown) => ({ promise: Promise.resolve(), cancel: vi.fn() })),
      streamTextContent: vi.fn(() => new ReadableStream()),
      cleanup: vi.fn(),
    };
    const document = {
      numPages: 10,
      getPage: vi.fn((pageNumber: number) => Promise.resolve(
        pageNumber === 1 ? referencePage : oversizedPage,
      )),
    } as unknown as PDFDocumentProxy;

    const view = await renderViewer(document, 10);

    await vi.waitFor(() => {
      expect(view.host.querySelector<HTMLCanvasElement>("#page-10 canvas")?.width).toBe(300);
    });
    const pageSlot = view.host.querySelector<HTMLElement>("#page-10");
    const canvas = view.host.querySelector<HTMLCanvasElement>("#page-10 canvas");
    expect(Number(pageSlot?.style.aspectRatio)).toBeCloseTo(600 / 840);
    expect(canvas?.height).toBe(420);
    expect(oversizedPage.render).toHaveBeenCalledTimes(2);
    expect(oversizedPage.render.mock.calls[0]?.[0]).toMatchObject({ recordOperations: true });

    await view.unmount();
  });

  it("falls back to the original page size when content-bound analysis fails", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    const referencePage = {
      getViewport: ({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 840 * scale,
        scale,
        rotation: 0,
        rawDims: { pageWidth: 600, pageHeight: 840, pageX: 0, pageY: 0 },
      }),
    };
    const oversizedPage = {
      getViewport: ({ scale }: { scale: number }) => ({
        width: 1_230 * scale,
        height: 840 * scale,
        scale,
        rotation: 0,
        rawDims: { pageWidth: 1_230, pageHeight: 840, pageX: 0, pageY: 0 },
      }),
      render: vi.fn()
        .mockReturnValueOnce({ promise: Promise.reject(new Error("recording failed")), cancel: vi.fn() })
        .mockReturnValueOnce({ promise: Promise.resolve(), cancel: vi.fn() }),
      streamTextContent: vi.fn(() => new ReadableStream()),
      cleanup: vi.fn(),
    };
    const document = {
      numPages: 10,
      getPage: vi.fn((pageNumber: number) => Promise.resolve(
        pageNumber === 1 ? referencePage : oversizedPage,
      )),
    } as unknown as PDFDocumentProxy;

    const view = await renderViewer(document, 10);

    await vi.waitFor(() => {
      expect(oversizedPage.render).toHaveBeenCalledTimes(2);
    });
    expect(Number(view.host.querySelector<HTMLElement>("#page-10")?.style.aspectRatio))
      .toBeCloseTo(1_230 / 840);
    expect(view.host.querySelector<HTMLCanvasElement>("#page-10 canvas")?.width).toBe(300);

    await view.unmount();
  });

  it("caps automatic device pixel ratio at two", () => {
    const base = {
      pageWidth: 600,
      pageHeight: 800,
      containerWidth: 300,
    };

    expect(getSafePdfRenderScale({ ...base, devicePixelRatio: 4 }))
      .toBe(getSafePdfRenderScale({ ...base, devicePixelRatio: 2 }));
  });

  it("uses quality three as the highest useful reader quality", () => {
    const base = {
      pageWidth: 1_065,
      pageHeight: 1_501,
      containerWidth: 1_248,
      devicePixelRatio: 1,
    };
    const standard = getSafePdfRenderScale({ ...base, quality: 1 });
    const highest = getSafePdfRenderScale({ ...base, quality: 3 });

    expect(highest).toBeGreaterThan(standard);
    expect(base.pageWidth * highest * base.pageHeight * highest).toBeLessThanOrEqual(MAX_PDF_CANVAS_PIXELS + 1);
  });

  it("keeps all three explicit quality levels distinct on high-DPR screens", () => {
    const base = {
      pageWidth: 600,
      pageHeight: 800,
      containerWidth: 300,
      devicePixelRatio: 3,
    };

    const qualityOne = getSafePdfRenderScale({ ...base, quality: 1 });
    const qualityTwo = getSafePdfRenderScale({ ...base, quality: 2 });
    const qualityThree = getSafePdfRenderScale({ ...base, quality: 3 });

    expect(qualityTwo).toBeGreaterThan(qualityOne);
    expect(qualityThree).toBeGreaterThan(qualityTwo);
  });

  it("preserves high-resolution output at the settled zoom without exceeding canvas limits", () => {
    const base = {
      pageWidth: 600,
      pageHeight: 800,
      containerWidth: 300,
      devicePixelRatio: 2,
      quality: 3,
    };

    const fittedScale = getSafePdfRenderScale(base);
    const zoomReadyScale = getSafePdfRenderScale({ ...base, renderZoom: 3 });

    expect(zoomReadyScale).toBeGreaterThan(fittedScale);
    expect(base.pageWidth * zoomReadyScale * base.pageHeight * zoomReadyScale)
      .toBeLessThanOrEqual(MAX_PDF_CANVAS_PIXELS + 1);
  });

  it("uses zoom-ready layout and starts a continuous pinch gesture from reading mode", async () => {
    const { document } = createDocument(1);
    const scrollContainer = window.document.createElement("div");
    const host = window.document.createElement("div");
    scrollContainer.append(host);
    window.document.body.append(scrollContainer);
    const root = createRoot(host);
    const onZoomChange = vi.fn();
    const onZoomEnabledChange = vi.fn();

    await act(async () => {
      root.render(
        <PdfViewer
          document={document}
          zoom={1.5}
          onZoomChange={onZoomChange}
          onZoomEnabledChange={onZoomEnabledChange}
          scrollContainerRef={{ current: scrollContainer }}
        />,
      );
    });

    const zoomContent = host.querySelector<HTMLElement>("[data-pdf-zoom-content]")!;
    expect(zoomContent.style.width).toBe("100%");
    expect(zoomContent.style.touchAction).toBe("pan-y");

    await act(async () => {
      dispatchPointer(zoomContent, "pointerdown", { pointerId: 1, clientX: 100, clientY: 120 });
      dispatchPointer(zoomContent, "pointerdown", { pointerId: 2, clientX: 200, clientY: 120 });
      dispatchPointer(zoomContent, "pointermove", { pointerId: 2, clientX: 300, clientY: 120 });
      dispatchPointer(zoomContent, "pointermove", { pointerId: 2, clientX: 200, clientY: 120 });
      dispatchPointer(zoomContent, "pointerup", { pointerId: 2, clientX: 200, clientY: 120 });
    });

    expect(onZoomEnabledChange).toHaveBeenNthCalledWith(1, true);
    expect(onZoomChange).toHaveBeenNthCalledWith(1, 1);
    expect(onZoomChange).toHaveBeenNthCalledWith(2, 2);
    expect(onZoomChange).toHaveBeenLastCalledWith(1);
    expect(onZoomEnabledChange).toHaveBeenLastCalledWith(false);

    await act(async () => root.unmount());
    scrollContainer.remove();
  });

  it("leaves a stationary touch available for native selection before panning a zoomed page", async () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
      matches: query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })));
    const { document } = createDocument(1);
    const scrollContainer = window.document.createElement("div");
    const host = window.document.createElement("div");
    scrollContainer.append(host);
    window.document.body.append(scrollContainer);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <PdfViewer
          document={document}
          zoomEnabled
          zoom={2}
          onZoomChange={vi.fn()}
          scrollContainerRef={{ current: scrollContainer }}
        />,
      );
    });

    const zoomContent = host.querySelector<HTMLElement>("[data-pdf-zoom-content]")!;
    expect(zoomContent.style.userSelect).toBe("");
    const down = dispatchPointer(zoomContent, "pointerdown", { pointerId: 1, clientX: 120, clientY: 160 });
    const stationaryMove = dispatchPointer(zoomContent, "pointermove", { pointerId: 1, clientX: 122, clientY: 162 });
    expect(down.defaultPrevented).toBe(false);
    expect(stationaryMove.defaultPrevented).toBe(false);
    expect(scrollContainer.scrollLeft).toBe(0);

    const range = window.document.createRange();
    range.selectNodeContents(zoomContent);
    window.getSelection()?.addRange(range);
    const selectingMove = dispatchPointer(zoomContent, "pointermove", { pointerId: 1, clientX: 70, clientY: 130 });
    expect(selectingMove.defaultPrevented).toBe(false);
    expect(scrollContainer.scrollLeft).toBe(0);
    window.getSelection()?.removeAllRanges();

    const panMove = dispatchPointer(zoomContent, "pointermove", { pointerId: 1, clientX: 70, clientY: 130 });
    expect(panMove.defaultPrevented).toBe(true);
    expect(scrollContainer.scrollLeft).toBe(50);

    await act(async () => root.unmount());
    scrollContainer.remove();
  });

  it("leaves desktop text drags to native selection when zoomed", async () => {
    const { document } = createDocument(1);
    const scrollContainer = window.document.createElement("div");
    const host = window.document.createElement("div");
    scrollContainer.append(host);
    window.document.body.append(scrollContainer);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <PdfViewer
          document={document}
          zoomEnabled
          zoom={2}
          scrollContainerRef={{ current: scrollContainer }}
        />,
      );
    });

    const zoomContent = host.querySelector<HTMLElement>("[data-pdf-zoom-content]")!;
    const textLayer = host.querySelector<HTMLElement>("[data-pdf-text-layer]")!;
    const text = window.document.createElement("span");
    text.textContent = "可框选文字";
    textLayer.append(text);

    expect(zoomContent.style.userSelect).toBe("");
    const down = dispatchPointer(text, "pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 120,
      clientY: 160,
    });
    const move = dispatchPointer(text, "pointermove", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 70,
      clientY: 130,
    });
    dispatchPointer(text, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 70, clientY: 130 });

    expect(down.defaultPrevented).toBe(false);
    expect(move.defaultPrevented).toBe(false);
    expect(scrollContainer.scrollLeft).toBe(0);

    await act(async () => root.unmount());
    scrollContainer.remove();
  });
});


describe("PdfViewer desktop click zoom", () => {
  async function renderZoomedViewer() {
    const { document } = createDocument(1);
    const scrollContainer = window.document.createElement("div");
    const host = window.document.createElement("div");
    scrollContainer.append(host);
    window.document.body.append(scrollContainer);
    const root = createRoot(host);
    const onZoomChange = vi.fn();
    await act(async () => {
      root.render(
        <PdfViewer
          document={document}
          zoomEnabled
          zoom={2}
          onZoomChange={onZoomChange}
          scrollContainerRef={{ current: scrollContainer }}
        />,
      );
    });
    const textLayer = host.querySelector<HTMLElement>("[data-pdf-text-layer]")!;
    const text = window.document.createElement("span");
    text.textContent = "可选中文字";
    textLayer.append(text);
    return {
      host,
      text,
      onZoomChange,
      unmount: async () => {
        await act(async () => root.unmount());
        scrollContainer.remove();
      },
    };
  }

  it("does not zoom when a mouse click only clears the current selection", async () => {
    const view = await renderZoomedViewer();

    const range = window.document.createRange();
    range.selectNodeContents(view.text);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    dispatchPointer(view.text, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });
    dispatchPointer(view.text, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });

    expect(view.onZoomChange).not.toHaveBeenCalled();
    window.getSelection()?.removeAllRanges();
    await view.unmount();
  });

  it("zooms after a short delay when a mouse click lands on selectable text", async () => {
    const view = await renderZoomedViewer();

    dispatchPointer(view.text, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });
    dispatchPointer(view.text, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });
    expect(view.onZoomChange).not.toHaveBeenCalled();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(view.onZoomChange).toHaveBeenCalledWith(2.5);
    await view.unmount();
  });

  it("does not zoom when double-clicking selectable text", async () => {
    const view = await renderZoomedViewer();

    dispatchPointer(view.text, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });
    dispatchPointer(view.text, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });
    dispatchPointer(view.text, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 121, clientY: 161 });
    dispatchPointer(view.text, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 121, clientY: 161 });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(view.onZoomChange).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("still zooms on a mouse click outside the text layer", async () => {
    const view = await renderZoomedViewer();
    const zoomContent = view.host.querySelector<HTMLElement>("[data-pdf-zoom-content]")!;
    window.getSelection()?.removeAllRanges();

    dispatchPointer(zoomContent, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });
    dispatchPointer(zoomContent, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: 120, clientY: 160 });

    expect(view.onZoomChange).toHaveBeenCalledWith(2.5);
    await view.unmount();
  });
});

describe("PDF search on touch devices", () => {
  it("keeps the pending search page resident when other pages enter the viewport", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
    const { document } = createDocument(100);
    const host = window.document.createElement("div");
    window.document.body.append(host);
    const root = createRoot(host);
    const onPageChange = vi.fn();
    await act(async () => root.render(<PdfViewer document={document} initialPage={1} onPageChange={onPageChange} searchTarget={{ page: 80, query: "", quote: "完整标题" }} />));
    const loadingObserver = observers.find((observer) => observer.options?.rootMargin === "5% 0px")!;
    const entries = [1, 2, 3].map((page) => ({
      target: host.querySelector(`#page-${page}`)!, isIntersecting: true,
      boundingClientRect: { top: 100, bottom: 900 },
    } as IntersectionObserverEntry));
    await act(async () => loadingObserver.callback(entries, {} as IntersectionObserver));
    expect(host.querySelector("#page-80")?.getAttribute("data-page-state")).toBe("loaded");
    expect(host.querySelectorAll('[data-page-state="loaded"]').length).toBeLessThanOrEqual(3);
    const visibleObserver = observers.find((observer) => Array.isArray(observer.options?.threshold))!;
    await act(async () => visibleObserver.callback([entries[1]!], {} as IntersectionObserver));
    expect(onPageChange).toHaveBeenCalledWith(2);
    expect(host.querySelector("#page-80")?.getAttribute("data-page-state")).toBe("loaded");
    await act(async () => root.render(<PdfViewer document={document} initialPage={1} />));
    await act(async () => loadingObserver.callback(entries, {} as IntersectionObserver));
    expect(host.querySelector("#page-80")?.getAttribute("data-page-state")).toBe("placeholder");
    await act(async () => root.unmount());
    host.remove();
  });

  it("enables text only for the requested search page even when normal text layers are disabled", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
    const { document } = createDocument(3);
    const host = window.document.createElement("div");
    window.document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<PdfViewer document={document} initialPage={2} enableTextLayer={false} searchTarget={{ page: 2, query: "铁路" }} />));
    expect(host.querySelector('[data-page="2"] [data-pdf-text-layer]')).not.toBeNull();
    expect(host.querySelector('[data-page="1"] [data-pdf-text-layer]')).toBeNull();
    await act(async () => root.render(<PdfViewer document={document} initialPage={3} enableTextLayer={false} searchTarget={{ page: 2, query: "铁路" }} />));
    expect(host.querySelector('[data-page="2"] [data-pdf-text-layer]')).not.toBeNull();
    await act(async () => root.unmount());
    host.remove();
  });
});

describe("iOS WebKit canvas limits and viewport tile overlay", () => {
  it("detects iPhone, iPad, and iPadOS touch user agents without matching desktop Macs", () => {
    expect(isAppleWebKitCanvasConstrained({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15",
      maxTouchPoints: 5,
    })).toBe(true);
    expect(isAppleWebKitCanvasConstrained({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      maxTouchPoints: 5,
    })).toBe(true);
    expect(isAppleWebKitCanvasConstrained({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      maxTouchPoints: 0,
    })).toBe(false);
    expect(isAppleWebKitCanvasConstrained({
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36",
      maxTouchPoints: 5,
    })).toBe(false);
  });

  it("caps iOS WebKit base canvases under 16MP and 4096px and prunes resident pages under zoom", () => {
    const pageWidth = 1_068;
    const pageHeight = 1_500;
    const scale = getSafePdfRenderScale({
      pageWidth,
      pageHeight,
      containerWidth: 800,
      devicePixelRatio: 2,
      quality: 3,
      renderZoom: 3,
      appleWebKitConstrained: true,
    });

    expect(pageWidth * scale * pageHeight * scale).toBeLessThanOrEqual(WEBKIT_MAX_PDF_CANVAS_PIXELS + 1);
    expect(pageWidth * scale).toBeLessThanOrEqual(WEBKIT_MAX_PDF_CANVAS_DIMENSION + 0.01);
    expect(pageHeight * scale).toBeLessThanOrEqual(WEBKIT_MAX_PDF_CANVAS_DIMENSION + 0.01);
    expect([...selectResidentPages([1, 2, 3, 4], 2, true, null, 2)]).toEqual([2, 1]);
  });

  it("computes aligned viewport tile geometry only when desired scale exceeds the base canvas cap", () => {
    expect(computePdfViewportTile({
      pageMetrics: { width: 1_000, height: 1_500 },
      pageRect: { left: 0, top: 0, width: 400, height: 600 },
      viewportRect: { left: 0, top: 0, width: 400, height: 700 },
      desiredScale: 1.2,
      baseScale: 1.2,
      appleWebKitConstrained: true,
    })).toBeNull();

    const tile = computePdfViewportTile({
      pageMetrics: { width: 1_000, height: 1_500 },
      pageRect: { left: -300, top: -450, width: 1_200, height: 1_800 },
      viewportRect: { left: 0, top: 0, width: 400, height: 600 },
      desiredScale: 3.6,
      baseScale: 2.4,
      appleWebKitConstrained: true,
    });
    expect(tile).not.toBeNull();
    expect(tile!.scale).toBeCloseTo(3.6, 1);
    expect(tile!.canvasWidth).toBeLessThanOrEqual(WEBKIT_MAX_PDF_CANVAS_DIMENSION);
    expect(tile!.canvasHeight).toBeLessThanOrEqual(WEBKIT_MAX_PDF_CANVAS_DIMENSION);
    expect(tile!.leftPercent).toBeGreaterThan(15);
    expect(tile!.topPercent).toBeGreaterThan(15);
    expect(tile!.leftPercent + tile!.widthPercent).toBeLessThanOrEqual(100.01);
    expect(tile!.topPercent + tile!.heightPercent).toBeLessThanOrEqual(100.01);
  });

  it("renders a crisp viewport tile overlay when zoomed beyond the iOS base cap and clears it on zoom out", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15",
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-pdf-page-content") ? 1_200 : 400;
    });
    const viewportCalls: Array<{ scale: number; offsetX?: number; offsetY?: number }> = [];
    const page = {
      getViewport: (params: { scale: number; offsetX?: number; offsetY?: number }) => {
        viewportCalls.push(params);
        return {
          width: 1_068 * params.scale,
          height: 1_500 * params.scale,
          scale: params.scale,
          rotation: 0,
          rawDims: { pageWidth: 1_068, pageHeight: 1_500, pageX: 0, pageY: 0 },
        };
      },
      render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
      streamTextContent: vi.fn(() => new ReadableStream()),
      cleanup: vi.fn(),
    };
    const document = {
      numPages: 3,
      getPage: vi.fn().mockResolvedValue(page),
    } as unknown as PDFDocumentProxy;

    const scrollContainer = window.document.createElement("div");
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 700, width: 400, height: 700, x: 0, y: 0, toJSON: () => ({}),
    });
    window.document.body.append(scrollContainer);
    const host = window.document.createElement("div");
    scrollContainer.append(host);
    const root = createRoot(host);
    const scrollContainerRef = { current: scrollContainer };

    await act(async () => {
      root.render(
        <PdfViewer
          document={document}
          initialPage={1}
          quality={3}
          zoomEnabled
          zoom={3}
          enableTextLayer={false}
          scrollContainerRef={scrollContainerRef}
        />,
      );
    });

    const pageContent = host.querySelector<HTMLElement>("[data-pdf-page-content]")!;
    vi.spyOn(pageContent, "getBoundingClientRect").mockReturnValue({
      left: -240, top: -300, right: 960, bottom: 1_385, width: 1_200, height: 1_685, x: -240, y: -300, toJSON: () => ({}),
    });

    await act(async () => {
      scrollContainer.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => window.setTimeout(resolve, 180));
    });
    const tileOverlay = host.querySelector<HTMLImageElement>("[data-pdf-tile-canvas]");
    expect(tileOverlay).not.toBeNull();
    expect(tileOverlay?.getAttribute("src")).toBeTruthy();

    // Keep strictly a single <canvas> element inside each PDF page container.
    expect(host.querySelectorAll("#page-1 canvas")).toHaveLength(1);
    const baseCanvas = host.querySelector<HTMLCanvasElement>("#page-1 canvas")!;
    expect(baseCanvas.height).toBeLessThanOrEqual(WEBKIT_MAX_PDF_CANVAS_DIMENSION);
    expect(viewportCalls.some((call) => (call.offsetX ?? 0) < 0 && (call.offsetY ?? 0) < 0)).toBe(true);

    await act(async () => {
      root.render(
        <PdfViewer
          document={document}
          initialPage={1}
          quality={3}
          zoomEnabled={false}
          zoom={1}
          enableTextLayer={false}
          scrollContainerRef={scrollContainerRef}
        />,
      );
      await new Promise((resolve) => window.setTimeout(resolve, 220));
    });

    expect(host.querySelector("[data-pdf-tile-canvas]")).toBeNull();

    await act(async () => root.unmount());
    scrollContainer.remove();
  });
});
