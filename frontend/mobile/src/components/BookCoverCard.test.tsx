import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileBook } from "../lib/books";
import { BookCoverCard } from "./BookCoverCard";

const mocks = vi.hoisted(() => ({
  eInk: false,
  cachedCover: vi.fn<(book: MobileBook | string, itemKey?: string) => string>(() => ""),
  loadCover: vi.fn<(book: MobileBook | string, itemKey?: string) => Promise<string | undefined>>(async () => undefined),
  invalidateCover: vi.fn<(book: MobileBook | string, itemKey?: string) => Promise<void>>(async () => undefined),
}));

vi.mock("react-native", () => ({
  Image: "img",
  Pressable: "button",
  Text: "span",
  View: "div",
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Platform: { OS: "android", select: (values: { android: string }) => values.android },
}));
vi.mock("../config/appVariant", () => ({ get IS_EINK_RELEASE() { return mocks.eInk; } }));
vi.mock("../lib/books", () => ({
  cachedMobileBookCover: (book: MobileBook | string, itemKey?: string) => mocks.cachedCover(book, itemKey),
  loadMobileBookCover: (book: MobileBook | string, itemKey?: string) => mocks.loadCover(book, itemKey),
  invalidateMobileBookCover: (book: MobileBook | string, itemKey?: string) => mocks.invalidateCover(book, itemKey),
}));
vi.mock("../lib/useRetryOnFailure", () => ({ useRetryOnFailure: vi.fn() }));

const sampleBook: MobileBook = {
  datasetId: "manifesto",
  title: "共产党宣言：纪念版",
  itemCount: 1,
  type: "book",
  indexObject: "books/manifesto/index.jox",
};

let view: ReactTestRenderer | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.eInk = false;
  mocks.cachedCover.mockReturnValue("");
  mocks.loadCover.mockResolvedValue(undefined);
  mocks.invalidateCover.mockResolvedValue(undefined);
});

afterEach(async () => {
  if (view) await act(async () => view!.unmount());
  view = undefined;
});

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("BookCoverCard", () => {
  it("renders LibraryTagList badges when tags are provided", async () => {
    await act(async () => {
      view = create(
        <BookCoverCard
          book={sampleBook}
          title={sampleBook.title}
          subtitle="单册 · 直接阅读"
          tags={{ themes: ["马列毛经典"], labels: ["纪念版"] }}
          onPress={vi.fn()}
        />,
      );
    });
    const labels = view!.root.findAllByType("span").map((node) => node.props.children);
    expect(labels).toContain("马列毛经典");
    expect(labels).toContain("纪念版");
  });

  it("falls back to the title immediately on image error, invalidates cache once, and stops looping if retry fails", async () => {
    const poisonedUri = "data:image/jpeg;base64,BAD";
    mocks.cachedCover
      .mockReturnValueOnce(poisonedUri)
      .mockReturnValueOnce(poisonedUri)
      .mockReturnValue("");
    mocks.loadCover.mockResolvedValue(poisonedUri);

    await act(async () => {
      view = create(<BookCoverCard book={sampleBook} title={sampleBook.title} onPress={vi.fn()} />);
    });
    const image = view!.root.findByType("img");
    expect(image.props.source).toEqual({ uri: poisonedUri });

    await act(async () => { image.props.onError(); });
    await flushPromises();

    expect(mocks.invalidateCover).toHaveBeenCalledTimes(1);
    expect(mocks.invalidateCover).toHaveBeenCalledWith(sampleBook, undefined);
    expect(mocks.loadCover).toHaveBeenCalledTimes(2);
    expect(view!.root.findAllByType("img")).toHaveLength(0);
    expect(view!.root.findAllByType("span").map((node) => node.props.children)).toContain(sampleBook.title);
  });

  it("recovers when retry returns a valid cover URI and stops looping if a second distinct URI also fails", async () => {
    const poisonedUri = "data:image/jpeg;base64,BAD";
    const secondBadUri = "data:image/jpeg;base64,ALSO_BAD";
    mocks.cachedCover.mockReturnValue("");
    mocks.loadCover
      .mockResolvedValueOnce(poisonedUri)
      .mockResolvedValueOnce(secondBadUri);

    await act(async () => {
      view = create(<BookCoverCard book={sampleBook} title={sampleBook.title} onPress={vi.fn()} />);
    });
    await flushPromises();

    await act(async () => { view!.root.findByType("img").props.onError(); });
    await flushPromises();

    expect(mocks.invalidateCover).toHaveBeenCalledTimes(1);
    const retriedImage = view!.root.findByType("img");
    expect(retriedImage.props.source).toEqual({ uri: secondBadUri });

    await act(async () => { retriedImage.props.onError(); });
    await flushPromises();

    expect(mocks.invalidateCover).toHaveBeenCalledTimes(1);
    expect(mocks.loadCover).toHaveBeenCalledTimes(2);
    expect(view!.root.findAllByType("img")).toHaveLength(0);
    expect(view!.root.findAllByType("span").map((node) => node.props.children)).toContain(sampleBook.title);
  });
});
