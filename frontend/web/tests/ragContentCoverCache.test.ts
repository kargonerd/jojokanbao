import { afterEach, describe, expect, it, vi } from "vitest";

function installFakeCaches() {
  const entries = new Map<string, Response>();
  const key = (request: string | Request) => typeof request === "string" ? request : request.url;
  vi.stubGlobal("caches", {
    open: async () => ({
      match: async (request: string | Request) => entries.get(key(request))?.clone(),
      put: async (request: string | Request, response: Response) => { entries.set(key(request), response); },
      delete: async (request: string | Request) => entries.delete(key(request)),
      keys: async () => [...entries.keys()].map((url) => new Request(url)),
    }),
  });
  return entries;
}

const indexKey = "content/books/example/index.jox";
const manifestKey = "content/books/example/items/full-book/manifest.jox";

const catalog = {
  formatVersion: "jojo-catalog/1",
  revision: 1,
  updatedAt: "2026-12-19T00:00:00.000Z",
  datasets: [{
    datasetId: "example",
    type: "book",
    title: "示例书",
    language: "zh-CN",
    indexObject: indexKey,
    publicationStatus: "published",
    access: "public",
  }],
};

function index(access?: string) {
  return {
    formatVersion: "jojo-delivery-index/1",
    datasetId: "example",
    items: [{
      itemId: "example:full-book",
      itemKey: "full-book",
      type: "book",
      order: 1,
      title: "示例书",
      manifestObject: "items/full-book/manifest.jox",
      publicationStatus: "published",
      ...(access ? { access } : {}),
    }],
  };
}

function manifest(access?: string) {
  return {
    formatVersion: "jojo-item-manifest/1",
    revision: 1,
    itemId: "example:full-book",
    datasetId: "example",
    type: "book",
    title: "示例书",
    language: "zh-CN",
    metadata: {},
    content: { schema: "jojo-content/book/1", chapters: [] },
    contentStats: { chapterCount: 0, characterCount: 0 },
    assets: [{
      id: "cover",
      type: "image",
      role: "cover",
      object: "cover.jox",
      sha256: "cover-v1",
      mediaType: "image/png",
    }],
    exports: [],
    ...(access ? { access } : {}),
  };
}

async function loadModules() {
  vi.resetModules();
  const contentPackage = await import("@jojo/content");
  const content = await import("../src/rag/content");
  const session = await import("../src/account/session");
  return { contentPackage, content, session };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("library cover snapshot cache", () => {
  it("reuses a persisted public cover after reload without walking the content chain", async () => {
    const entries = installFakeCaches();
    let modules = await loadModules();
    const firstFetchJson = vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchJson")
      .mockImplementation(async (objectKey: string) => {
        if (objectKey === "catalog.jox") return catalog;
        if (objectKey === indexKey) return index();
        if (objectKey === manifestKey) return manifest();
        throw new Error(`unexpected ${objectKey}`);
      });
    const firstFetchDecoded = vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchDecodedBytes")
      .mockResolvedValue(new Uint8Array([1, 2, 3]));

    await expect(modules.content.loadBookCoverUrl("example", "full-book"))
      .resolves.toBe("data:image/png;base64,AQID");
    expect(firstFetchJson).toHaveBeenCalledTimes(3);
    expect(firstFetchDecoded).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect([...entries.keys()].some((key) => key.includes("/library-cover/example/full-book"))).toBe(true);
    });

    modules = await loadModules();
    const secondFetchJson = vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchJson")
      .mockImplementation(async (objectKey: string) => {
        if (objectKey === "catalog.jox") return catalog;
        throw new Error(`unexpected network ${objectKey}`);
      });
    const secondFetchDecoded = vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchDecodedBytes")
      .mockRejectedValue(new Error("no network"));

    await expect(modules.content.loadBookCoverUrl("example", "full-book"))
      .resolves.toBe("data:image/png;base64,AQID");
    expect(secondFetchJson).toHaveBeenCalledTimes(1);
    expect(secondFetchJson).toHaveBeenCalledWith("catalog.jox");
    expect(secondFetchDecoded).not.toHaveBeenCalled();
  });

  it("keeps stale public covers usable while a stalled refresh runs in the background", async () => {
    const entries = installFakeCaches();
    let modules = await loadModules();
    vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchJson")
      .mockImplementation(async (objectKey: string) => {
        if (objectKey === "catalog.jox") return catalog;
        if (objectKey === indexKey) return index();
        if (objectKey === manifestKey) return manifest();
        throw new Error(`unexpected ${objectKey}`);
      });
    vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchDecodedBytes")
      .mockResolvedValue(new Uint8Array([1, 2, 3]));
    await modules.content.loadBookCoverUrl("example", "full-book");
    const snapshotKey = [...entries.keys()].find((key) => key.includes("/library-cover/example/full-book"))!;
    await vi.waitFor(() => expect(entries.has(snapshotKey)).toBe(true));
    const cachedBytes = new Uint8Array(await entries.get(snapshotKey)!.clone().arrayBuffer());
    entries.set(snapshotKey, new Response(cachedBytes, { headers: {
      "content-length": String(cachedBytes.length),
      "x-jojo-expires": String(Date.now() - 1),
    } }));

    modules = await loadModules();
    let releaseIndex!: () => void;
    const stalledIndex = new Promise((resolve) => { releaseIndex = () => resolve(index()); });
    vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchJson")
      .mockImplementation(async (objectKey: string) => {
        if (objectKey === "catalog.jox") return catalog;
        if (objectKey === indexKey) return stalledIndex;
        if (objectKey === manifestKey) return manifest();
        throw new Error(`unexpected ${objectKey}`);
      });
    const refreshedCover = vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchDecodedBytes")
      .mockResolvedValue(new Uint8Array([9, 8, 7]));

    await expect(modules.content.loadBookCoverUrl("example", "full-book"))
      .resolves.toBe("data:image/png;base64,AQID");
    await vi.waitFor(() => expect(refreshedCover).not.toHaveBeenCalled());
    releaseIndex();
    await vi.waitFor(() => expect(refreshedCover).toHaveBeenCalledOnce());
    await vi.waitFor(async () => {
      const snapshot = entries.get(snapshotKey);
      expect(snapshot).toBeDefined();
      const text = new TextDecoder().decode(new Uint8Array(await snapshot!.clone().arrayBuffer()));
      expect(text).toBe("data:image/png;base64,CQgH");
    });
  });

  it("never persists a protected cover into the shared public snapshot cache", async () => {
    const entries = installFakeCaches();
    const modules = await loadModules();
    modules.session.useAccountSessionStore.setState({ initialized: true, userId: "reader-1", displayName: "测试读者" });
    vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchJson")
      .mockImplementation(async (objectKey: string) => {
        if (objectKey === "catalog.jox") return catalog;
        if (objectKey === indexKey) return index("authenticated");
        if (objectKey === manifestKey) return manifest("authenticated");
        throw new Error(`unexpected ${objectKey}`);
      });
    vi.spyOn(modules.contentPackage.JoxClient.prototype, "fetchDecodedBytes")
      .mockResolvedValue(new Uint8Array([4, 5, 6]));

    await expect(modules.content.loadBookCoverUrl("example", "full-book"))
      .resolves.toBe("data:image/png;base64,BAUG");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([...entries.keys()].some((key) => key.includes("/library-cover/example/full-book"))).toBe(false);
  });
});
