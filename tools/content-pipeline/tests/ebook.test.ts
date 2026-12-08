import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";
import { convertWereadChapter, decodeEbookFile, palmDocDecompress } from "../src";
import { buildEpub } from "../src/epub";

describe("Kindle PalmDOC decoding", () => {
  it("decodes literals, space shortcuts, and back references", () => {
    const encoded = Uint8Array.from([
      3, 0x61, 0x62, 0x63,
      0xc4,
      0x80, 0x2a,
    ]);
    expect(Buffer.from(palmDocDecompress(encoded)).toString("utf8")).toBe("abc Dabc D");
  });

  it("exports semantic inline images and controlled book layout to EPUB", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-semantic-epub-test-"));
    try {
      await mkdir(path.join(directory, "assets"));
      await writeFile(path.join(directory, "assets", "glyph.png"), Uint8Array.from([137, 80, 78, 71]));
      const bytes = await buildEpub({
        itemId: "book:test",
        title: "语义书",
        language: "zh-CN",
        author: "作者",
        chapters: [{
          id: "chapter:1",
          order: 1,
          title: "第一章",
          body: {
            format: "html",
            profile: "jojo-semantic-html/1",
            value: `<p data-role="poem" data-indent="none" data-break-before="page">甲<span data-asset-id="asset:glyph" data-role="inline-image"></span>乙</p>
              <p><a href="#section-two" data-target-id="chapter:2" data-anchor-id="section-two">第二章第二节</a></p>
              <figure data-asset-id="asset:glyph" data-width="70"><figcaption>图一</figcaption></figure>
              <figure data-asset-id="asset:glyph" data-role="cover"></figure>`,
          },
          assetRefs: ["asset:glyph"],
        }, {
          id: "chapter:2",
          order: 2,
          title: "第二章",
          body: { format: "html", profile: "jojo-semantic-html/1", value: '<h2 id="section-two">第二节</h2><p>乙</p>' },
          assetRefs: [],
        }],
        toc: [{ id: "toc:1", order: 1, title: "第一章", targetId: "chapter:1" }],
        annotations: [],
        assets: [{
          id: "asset:glyph",
          type: "image",
          role: "inline",
          mediaType: "image/png",
          path: "assets/glyph.png",
          size: 4,
          sha256: "test",
          alt: "符号",
        }],
        canonicalDatasetDirectory: directory,
      });
      const epub = await JSZip.loadAsync(bytes);
      const chapter = await epub.file("OEBPS/chapters/chapter-0001.xhtml")!.async("string");
      const $ = cheerio.load(chapter, { xmlMode: true });
      expect($("img.jojo-inline-image").attr("src")).toBe("../assets/glyph.png");
      expect($("img.jojo-inline-image").attr("alt")).toBe("符号");
      expect($('figure[data-width="70"] figcaption').text()).toBe("图一");
      expect($('figure[data-role="cover"] img').attr("src")).toBe("../assets/glyph.png");
      expect($("img.jojo-inline-image")[0]?.next?.type).toBe("text");
      expect(chapter).toContain('[data-role="poem"]');
      expect(chapter).toContain('[data-break-before="page"]');
      expect(chapter).toContain('href="chapter-0002.xhtml#section-two"');
      expect(chapter).not.toContain("data-target-id");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves prose, captions, anchors and nested images in legacy EPUB placeholders", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-legacy-epub-test-"));
    try {
      await writeFile(path.join(directory, "image.png"), Uint8Array.from([137, 80, 78, 71]));
      const body = `<p>开头</p><figure id="outer" data-asset-id="asset:image" data-width="70">
        <figcaption id="caption">图一</figcaption><p id="prose">图片后的正文 &amp; 符号</p>
        <figure id="inner" data-asset-id="asset:image"><p>第二张图后的正文</p></figure>
        混排文字<figcaption id="late-caption">后置说明</figcaption><p>末段</p></figure>
        <p>甲<span id="inline" data-asset-id="asset:image"></span>乙<span data-asset-id="asset:image">保留子节点</span></p>
        <p><a id="note-wrapper" href="#old-note"><sup id="note-ref" data-annotation-id="annotation:1">尾随正文</sup></a></p>
        <a href="#prose">返回正文</a><sup data-annotation-id="missing">(0)</sup><a href="#annotation:1">再见原注</a>`;
      const bytes = await buildEpub({
        itemId: "book:legacy", title: "旧数据", author: "", language: "zh-CN",
        chapters: [{ id: "chapter:1", order: 1, title: "第一章", assetRefs: ["asset:image"],
          body: { format: "html", profile: "jojo-semantic-html/1", value: body } }],
        toc: [{ id: "toc:1", order: 1, title: "正文", targetId: "chapter:1", anchorId: "prose" }],
        annotations: [{ id: "annotation:1", targetId: "chapter:1", kind: "footnote", label: "1", body: { format: "text", value: "注释正文" } }],
        assets: [{ id: "asset:image", type: "image", mediaType: "image/png", path: "image.png", size: 4, sha256: "test" }],
        canonicalDatasetDirectory: directory,
      });
      const zip = await JSZip.loadAsync(bytes);
      const xhtml = await zip.file("OEBPS/chapters/chapter-0001.xhtml")!.async("string");
      const $ = cheerio.load(xhtml, { xmlMode: true });
      expect($("img")).toHaveLength(4);
      expect($("figure p, figure figure")).toHaveLength(0);
      expect($("#outer > figcaption").text()).toBe("图一");
      expect($("p#late-caption").text()).toBe("后置说明");
      expect($("#inline").prop("tagName")).toBe("IMG");
      expect($("a a")).toHaveLength(0);
      expect($("#note-wrapper").prop("tagName")).toBe("SPAN");
      expect($("#note-ref").attr("href")).toBe("#annotation-1");
      expect($('a[href="#annotation-1"]').map((_, e) => $(e).text()).get()).toEqual(["[1]", "再见原注"]);
      expect($('a[href="#prose"]').text()).toBe("返回正文");
      expect($('sup[data-annotation-id="missing"]').text()).toBe("(0)");
      $("body > h1").first().remove();
      $('a[epub\\:type="noteref"], aside[epub\\:type="footnote"]').remove();
      expect($("body").text().replace(/\s/g, "")).toBe(cheerio.load(body)("body").text().replace(/\s/g, ""));
      // Reading systems parse the serialized result again: HTML recovery must
      // not move or drop any of the retained text or image nodes.
      const reparsed = cheerio.load(xhtml);
      expect(reparsed("img")).toHaveLength(4);
      expect(reparsed("body").text().replace(/\s/g, "")).toContain("图一图片后的正文&符号第二张图后的正文混排文字后置说明末段");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("imports an EPUB spine, navigation, and embedded image", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-epub-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
      zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>测试书</dc:title><dc:creator>作者</dc:creator><dc:identifier>book-id</dc:identifier><dc:language>zh-CN</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="img" href="image.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/></spine></package>`);
      zip.file("OEBPS/nav.xhtml", `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">第一章</a></li></ol></nav></body></html>`);
      zip.file("OEBPS/chapter.xhtml", `<html><body><h1>第一章</h1><p>正文</p><img src="image.png"/></body></html>`);
      zip.file("OEBPS/image.png", Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const file = path.join(directory, "book.epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      expect(decoded).toMatchObject({ sourceKind: "epub", title: "测试书", author: "作者" });
      expect(decoded.chapters).toHaveLength(1);
      expect(decoded.chapters[0]!.content).toContain("data:image/png;base64,");
      expect(decoded.toc[0]).toMatchObject({ title: "第一章", targetId: decoded.chapters[0]!.id });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("strips printed page numbers from EPUB navigation titles", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-epub-page-number-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
      zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>页码书</dc:title><dc:creator>作者</dc:creator><dc:identifier>page-number-id</dc:identifier></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`);
      zip.file("OEBPS/nav.xhtml", `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml#start">第一章 起步（12）</a></li></ol></nav></body></html>`);
      zip.file("OEBPS/chapter.xhtml", `<html><body><section id="start"><h1>第一章 起步（12）</h1><p>正文。</p></section></body></html>`);
      const file = path.join(directory, "页码书.epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      expect(decoded.chapters[0]!.title).toBe("第一章 起步");
      expect(decoded.toc[0]!.title).toBe("第一章 起步");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not import a navigation document that is also listed in the spine", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-epub-nav-spine-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
      zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>导航书</dc:title><dc:creator>作者</dc:creator><dc:identifier>nav-spine-id</dc:identifier></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="nav"/><itemref idref="c1"/></spine></package>`);
      zip.file("OEBPS/nav.xhtml", `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><h1>导航书</h1><ol><li><a href="chapter.xhtml">第一章</a></li></ol></nav></body></html>`);
      zip.file("OEBPS/chapter.xhtml", `<html><body><h1>第一章</h1><p>正文</p></body></html>`);
      const file = path.join(directory, "导航书.epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      expect(decoded.chapters).toHaveLength(1);
      expect(decoded.chapters[0]!.title).toBe("第一章");
      expect(decoded.diagnostics.errors).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rewrites a printed EPUB contents chapter to stable chapter and anchor targets", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-epub-links-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
      zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>目录链接书</dc:title><dc:creator>作者</dc:creator><dc:identifier>links-id</dc:identifier></metadata><manifest><item id="toc" href="contents.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="toc"/><itemref idref="c1"/></spine></package>`);
      zip.file("OEBPS/contents.xhtml", `<html><body><h1>目录</h1><p><a href="chapter.xhtml#section-two">第二节</a></p></body></html>`);
      zip.file("OEBPS/chapter.xhtml", `<html><body><h1>第一章</h1><h2 id="section-two">第二节</h2><p>正文</p></body></html>`);
      const file = path.join(directory, "目录链接书.epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      const targetId = decoded.chapters[1]!.id;
      const semantic = convertWereadChapter(decoded.chapters[0]!, []);
      expect(semantic.chapter.body.value).toContain(`data-target-id="${targetId}"`);
      expect(semantic.chapter.body.value).toContain('data-anchor-id="section-two"');
      expect(semantic.chapter.body.value).toContain('href="#section-two"');
      expect(decoded.sourceDetails).toMatchObject({ internalLinks: 1, resolvedInternalLinks: 1 });
      expect(decoded.diagnostics.errors).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("resolves cross-document EPUB footnotes and excludes note-only spine files", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-epub-footnote-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
      zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>脚注书</dc:title><dc:creator>作者</dc:creator><dc:identifier>footnote-id</dc:identifier></metadata><manifest><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="n1" href="note.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="n1"/></spine></package>`);
      zip.file("OEBPS/chapter.xhtml", `<html><body><p>正文<a href="note.xhtml#note_12"><sup>12</sup></a></p></body></html>`);
      zip.file("OEBPS/note.xhtml", `<html><body><dl class="footnote" id="note_12"><dt><a href="chapter.xhtml#back_note_12">←12</a></dt><dd><p>第十二条原注。</p></dd></dl></body></html>`);
      const file = path.join(directory, "脚注书.epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      expect(decoded.chapters).toHaveLength(1);
      expect(decoded.chapters[0]!.content).toContain('data-jojo-footnote-label="12"');
      const semantic = convertWereadChapter(decoded.chapters[0]!, []);
      expect(semantic.annotations).toMatchObject([
        { label: "12", body: { value: "第十二条原注。" } },
      ]);
      expect(semantic.chapter.body.value).not.toContain("<sup><sup");
      expect(decoded.sourceDetails).toMatchObject({ footnoteFiles: 1 });
      expect(decoded.diagnostics.chapterCoverage).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("coalesces a highly fragmented EPUB spine by navigation boundaries", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-fragmented-epub-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`);
      const manifest = Array.from({ length: 30 }, (_value, index) => (
        `<item id="p${index + 1}" href="p${index + 1}.xhtml" media-type="application/xhtml+xml"/>`
      )).join("");
      const spine = Array.from({ length: 30 }, (_value, index) => `<itemref idref="p${index + 1}"/>`).join("");
      zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>碎片书</dc:title><dc:creator>作者</dc:creator><dc:identifier>fragmented-id</dc:identifier></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest}</manifest><spine>${spine}</spine></package>`);
      zip.file("OEBPS/nav.xhtml", `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="p1.xhtml">第一章</a></li><li><a href="p11.xhtml">第二章</a></li><li><a href="p21.xhtml">第三章</a></li></ol></nav></body></html>`);
      for (let index = 1; index <= 30; index += 1) {
        zip.file(`OEBPS/p${index}.xhtml`, `<html><body><p>第 ${index} 个正文片段</p></body></html>`);
      }
      const file = path.join(directory, "碎片书 (作者) (z-library.sk).epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      expect(decoded.chapters).toHaveLength(3);
      expect(decoded.chapters[0]).toMatchObject({ title: "第一章", sourceFiles: expect.arrayContaining(["OEBPS/p1.xhtml", "OEBPS/p10.xhtml"]) });
      expect(decoded.chapters[1]!.sourceFiles).toContain("OEBPS/p20.xhtml");
      expect(decoded.toc[1]).toMatchObject({ title: "第二章", targetId: decoded.chapters[1]!.id });
      expect(decoded.toc[1]!.anchorId).toMatch(/^epub-source-/);
      expect(decoded.diagnostics).toMatchObject({ sourceChapterRecords: 30, presentChapterRecords: 30, chapterCoverage: 1 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("uses useful filename metadata when EPUB package metadata is suspicious", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "jojo-epub-metadata-test-"));
    try {
      const zip = new JSZip();
      zip.file("mimetype", "application/epub+zip");
      zip.file("META-INF/container.xml", `<?xml version="1.0"?><container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`);
      zip.file("content.opf", `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>十年非梦</dc:title><dc:creator>iPhone</dc:creator><dc:identifier>metadata-id</dc:identifier></metadata><manifest><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`);
      zip.file("chapter.xhtml", "<html><body><p>正文</p></body></html>");
      const file = path.join(directory, "十年非梦——黄金海回忆录(修订版) (黄金海) (z-library.sk, 1lib.sk).epub");
      await writeFile(file, await zip.generateAsync({ type: "uint8array" }));

      const decoded = await decodeEbookFile(file);
      expect(decoded).toMatchObject({ title: "十年非梦——黄金海回忆录(修订版)", author: "黄金海" });
      expect(decoded.sourceDetails).toMatchObject({ packageTitle: "十年非梦", packageAuthor: "iPhone" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
