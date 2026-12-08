import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as cheerio from "cheerio";
import JSZip from "jszip";
import postcss from "postcss";
import type { JojoTocNode } from "@jojo/content";
import type { DecodedWereadBook, DecodedWereadChapter } from "./models";
import { isExternalEpubReference, loadEpubXml, resolveEpubReference as zipPath } from "./epub-xml";
import { preserveSourceFontWeight } from "./source-font-weight";
import { stripPrintedPageNumber } from "./printed-page-numbers";

type SourceFormat = "epub" | "azw" | "mobi" | "prc";

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function shortHash(value: string): string {
  return sha256(value).slice(0, 16);
}

function cleanText(value: string): string {
  return cheerio.load(value).text().replace(/\s+/g, " ").trim();
}

function normalizedMetadata(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function filenameMetadata(sourcePath: string): { title: string; author: string } {
  const stem = path.basename(sourcePath, path.extname(sourcePath));
  const matches = [...stem.matchAll(/\s*\(([^()]*)\)/g)];
  const candidates = matches.filter((match) => !/(?:z-library|1lib|z-lib)\.sk/i.test(match[1] ?? ""));
  const authorMatch = candidates.at(-1);
  if (!authorMatch || authorMatch.index === undefined) return { title: stem.trim(), author: "" };
  return {
    title: stem.slice(0, authorMatch.index).trim(),
    author: (authorMatch[1] ?? "").trim(),
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function dataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

function xmlValue($: cheerio.CheerioAPI, localName: string): string {
  const match = $("*").filter((_index, element) => (
    element.type === "tag" && element.name.toLowerCase().split(":").at(-1) === localName.toLowerCase()
  )).first();
  return match.text().replace(/\s+/g, " ").trim();
}

function buildNestedToc(
  entries: Array<{ id: string; title: string; level: number; targetId?: string; anchorId?: string }>,
): JojoTocNode[] {
  const roots: JojoTocNode[] = [];
  const parents = new Map<number, JojoTocNode>();
  entries.forEach((entry, index) => {
    const node: JojoTocNode = {
      id: entry.id,
      order: index + 1,
      title: entry.title,
      ...(entry.targetId ? { targetId: entry.targetId } : {}),
      ...(entry.anchorId ? { anchorId: entry.anchorId } : {}),
    };
    const parent = parents.get(entry.level - 1);
    if (parent) {
      parent.children ??= [];
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    parents.set(entry.level, node);
    for (const level of [...parents.keys()]) if (level > entry.level) parents.delete(level);
  });
  return roots;
}

interface EpubManifestEntry {
  id: string;
  href: string;
  file: string;
  mediaType: string;
  properties: string[];
}

interface DecodedEpubSpineEntry {
  entry: EpubManifestEntry;
  title: string;
  bodyHtml: string;
  content: string;
}

interface EpubFootnoteDefinition {
  body: string;
  label?: string;
}

async function decodeEpub(sourcePath: string, source: Uint8Array): Promise<DecodedWereadBook> {
  const zip = await JSZip.loadAsync(source);
  async function stylesheet(file: string, ancestors = new Set<string>()): Promise<string> {
    if (ancestors.has(file)) return "";
    const css = await zip.file(file)?.async("string");
    if (css === undefined) throw new Error(`EPUB 缺少样式表 ${file}`);
    const root = postcss.parse(css);
    const imports: string[] = [];
    root.walkAtRules("import", (rule) => {
      const match = rule.params.match(/^(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s)'";]+))\s*\)?(?:\s+(?:all|screen))?$/i);
      const reference = match?.[1] ?? match?.[2] ?? match?.[3];
      if (reference && !isExternalEpubReference(reference)) imports.push(zipPath(file, reference).file);
      rule.remove();
    });
    const chain = new Set([...ancestors, file]);
    const imported = await Promise.all(imports.map((target) => stylesheet(target, chain)));
    return [...imported, root.toString()].join("\n");
  }
  const containerXml = await zip.file("META-INF/container.xml")?.async("string");
  if (!containerXml) throw new Error("EPUB 缺少 META-INF/container.xml");
  const container = loadEpubXml(containerXml);
  const opfFile = container("rootfile").first().attr("full-path")?.replace(/^\.\//, "");
  if (!opfFile) throw new Error("EPUB container.xml 没有 OPF 路径");
  const opfXml = await zip.file(opfFile)?.async("string");
  if (!opfXml) throw new Error(`EPUB 缺少包文档 ${opfFile}`);
  const $opf = loadEpubXml(opfXml);
  const manifest = $opf("manifest > item").map((_index, element): EpubManifestEntry => {
    const current = $opf(element);
    const href = current.attr("href") ?? "";
    return {
      id: current.attr("id") ?? "",
      href,
      file: zipPath(opfFile, href).file,
      mediaType: current.attr("media-type") ?? "application/octet-stream",
      properties: (current.attr("properties") ?? "").split(/\s+/).filter(Boolean),
    };
  }).get();
  const byId = new Map(manifest.map((entry) => [entry.id, entry]));
  if (manifest.some((entry) => !entry.id || !entry.href) || byId.size !== manifest.length) {
    throw new Error("EPUB manifest 有缺失或重复的 ID / 路径");
  }
  const spine = $opf("spine > itemref").map((_index, element) => {
    const idref = $opf(element).attr("idref") ?? "";
    const entry = byId.get(idref);
    if (!entry) throw new Error(`EPUB spine 引用了不存在的 manifest ID：${idref}`);
    if (!/^(?:application\/xhtml\+xml|text\/html)$/.test(entry.mediaType)) {
      throw new Error(`EPUB spine 的正文格式暂不支持：${entry.file} (${entry.mediaType})`);
    }
    return entry;
  }).get();
  if (spine.length === 0) throw new Error("EPUB spine 为空，没有可导入正文");
  if (new Set(spine.map((entry) => entry.file)).size !== spine.length) throw new Error("EPUB spine 重复引用同一正文文件");
  const encryptionXml = await zip.file("META-INF/encryption.xml")?.async("string");
  if (encryptionXml) {
    const $encryption = loadEpubXml(encryptionXml);
    $encryption("*").each((_index, element) => {
      if (!("name" in element) || element.name.split(":").at(-1) !== "CipherReference") return;
      const uri = $encryption(element).attr("URI");
      if (!uri) return;
      const file = zipPath("container.xml", uri).file;
      const entry = manifest.find((candidate) => candidate.file === file);
      // Font obfuscation is common in otherwise unencrypted EPUBs; source
      // fonts/CSS are not imported. Never try to decode encrypted book content.
      if (entry && /^(?:application\/xhtml\+xml|text\/html|image\/|audio\/|video\/)/.test(entry.mediaType)) {
        throw new Error(`EPUB 包含加密正文或媒体，无法导入：${file}`);
      }
    });
  }

  const spineDocuments = new Map<string, string>();
  const missingSpineFiles = new Set<string>();
  // Notes may be in the manifest without being part of the linear reading order.
  await Promise.all(manifest.filter((entry) => /^(?:application\/xhtml\+xml|text\/html)$/.test(entry.mediaType)).map(async (entry) => {
    const raw = await zip.file(entry.file)?.async("string");
    if (!raw?.trim()) {
      if (spine.some((part) => part.file === entry.file)) missingSpineFiles.add(entry.file);
    }
    else spineDocuments.set(entry.file, raw);
  }));

  const footnotes = new Map<string, EpubFootnoteDefinition>();
  const richNoteFiles = new Set<string>();
  const footnoteOnlyFiles = new Set<string>();
  for (const [file, raw] of spineDocuments) {
    const $document = loadEpubXml(raw);
    const isFootnote = (element: Parameters<typeof $document>[0]): boolean => {
      const current = $document(element);
      const epubTypes = (current.attr("epub:type") ?? current.attr("type") ?? "").split(/\s+/);
      const role = current.attr("role") ?? "";
      // Calibre adds numeric suffixes when otherwise equivalent footnote styles differ.
      const footnoteClass = (current.attr("class") ?? "").split(/\s+/).some((name) => /^footnote\d*$/.test(name));
      return footnoteClass || epubTypes.some((type) => ["footnote", "endnote", "rearnote"].includes(type))
        || role.split(/\s+/).some((type) => ["doc-footnote", "doc-endnote"].includes(type));
    };
    $document("[id]").each((_index, element) => {
      const current = $document(element);
      const id = current.attr("id");
      if (!id || !isFootnote(element)) return;
      // v1 annotation bodies are plain text. Keep rich notes as linked book
      // content so diagrams, formulas and table cells are never flattened away.
      if (current.find("img,svg,math,table,audio,video").length) {
        richNoteFiles.add(file);
        return;
      }
      const bodySource = current.find("dd").first().length ? current.find("dd").first() : current;
      const clone = bodySource.clone();
      clone.find("a[href*='#back_'],a[epub\\:type='backlink'],a[role='doc-backlink']").remove();
      const body = clone.text().replace(/\s+/g, " ").trim();
      if (!body) return;
      const label = id.match(/(?:note|fn)[_-]?(\d+)$/i)?.[1];
      footnotes.set(`${file}#${id}`, { body, ...(label ? { label } : {}) });
    });
  }
  for (const entry of spine) {
    const raw = spineDocuments.get(entry.file);
    if (!raw) continue;
    const $ = loadEpubXml(raw);
    $("a[href]").each((_index, element) => {
      try {
        const file = zipPath(entry.file, $(element).attr("href")!).file;
        if (!richNoteFiles.has(file) || spine.some((part) => part.file === file)) return;
        const noteEntry = manifest.find((part) => part.file === file);
        if (noteEntry) spine.push(noteEntry);
      } catch { /* Non-book links are handled during link normalization. */ }
    });
  }

  const embedded = new Map<string, { mediaType: string; url: string }>();
  await Promise.all(manifest.map(async (entry) => {
    if (!/^(?:image|audio|video)\//.test(entry.mediaType)) return;
    const bytes = await zip.file(entry.file)?.async("uint8array");
    if (bytes) embedded.set(entry.file, { mediaType: entry.mediaType, url: dataUrl(entry.mediaType, bytes) });
  }));

  const nav = manifest.find((entry) => entry.properties.includes("nav"));
  const ncx = manifest.find((entry) => entry.mediaType === "application/x-dtbncx+xml");
  const navTitles = new Map<string, string>();
  const navigationEntries: Array<{ reference?: string; title: string; level: number; sourceId: string }> = [];
  const navigationErrors: Array<Record<string, unknown>> = [];
  let navigationBase = nav?.file ?? ncx?.file ?? opfFile;
  const addNavigation = (reference: string | undefined, title: string, level: number): void => {
    navigationEntries.push({ reference, title, level, sourceId: `nav-${navigationEntries.length + 1}` });
    if (!reference) return;
    try {
      const targetFile = zipPath(navigationBase, reference).file;
      if (!navTitles.has(targetFile)) navTitles.set(targetFile, title);
    } catch {
      // Report invalid targets together with missing files/anchors below.
    }
  };
  if (nav) {
    const navXml = await zip.file(nav.file)?.async("string");
    if (navXml) {
      const $nav = loadEpubXml(navXml);
      const tocNav = $nav("nav").filter((_index, element) => (
        ($nav(element).attr("epub:type") ?? $nav(element).attr("type") ?? "").split(/\s+/).includes("toc")
      )).first();
      const walk = (list: ReturnType<typeof $nav>, level: number): void => {
        list.children("li").each((_index, element) => {
          const li = $nav(element);
          const label = li.children("a,span").first();
          const reference = label.attr("href");
          const title = stripPrintedPageNumber(label.text().replace(/\s+/g, " ").trim());
          if (title) addNavigation(reference, title, level);
          const nested = li.children("ol").first();
          if (nested.length) walk(nested, level + 1);
        });
      };
      const firstList = tocNav.find("ol").first();
      if (firstList.length) walk(firstList, 1);
    }
  }
  if (!navigationEntries.some((entry) => entry.reference) && ncx) {
    navigationBase = ncx.file;
    navigationEntries.length = 0;
    navTitles.clear();
    const ncxXml = await zip.file(ncx.file)?.async("string");
    if (ncxXml) {
      const $ncx = loadEpubXml(ncxXml);
      const walk = (points: ReturnType<typeof $ncx>, level: number): void => {
        points.each((_index, element) => {
          const point = $ncx(element);
          const reference = point.children("content").first().attr("src");
          const title = stripPrintedPageNumber(point.children("navLabel").first().text().replace(/\s+/g, " ").trim());
          if (reference && title) addNavigation(reference, title, level);
          walk(point.children("navPoint"), level + 1);
        });
      };
      walk($ncx("navMap").children("navPoint"), 1);
    }
  }
  if ((nav || ncx) && !navigationEntries.some((entry) => entry.reference)) {
    navigationErrors.push({ file: navigationBase, error: "EPUB 声明了目录文件，但没有可用目录" });
  }

  const decodedSpine: DecodedEpubSpineEntry[] = [];
  const errors: Array<Record<string, unknown>> = [];
  const assetErrors: Array<Record<string, unknown>> = [];
  const usedFootnotes = new Set<string>();
  for (const [index, entry] of spine.entries()) {
    const raw = spineDocuments.get(entry.file);
    if (!raw) {
      errors.push({ file: entry.file, error: "spine 引用的文件不存在" });
      continue;
    }
    // A navigation document is a reading aid, not book content. Pandoc-style
    // EPUBs often list it in the spine, which would duplicate the title page.
    if (nav && entry.file === nav.file) continue;
    const $ = loadEpubXml(raw);
    for (const element of $("link[href]").toArray()) {
      const link = $(element);
      if (!(link.attr("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet")) continue;
      const reference = link.attr("href")!;
      if (isExternalEpubReference(reference)) continue;
      const css = await stylesheet(zipPath(entry.file, reference).file);
      link.replaceWith($("<style></style>").text(css));
    }
    // Resolve each source document before coalescing, so identically named
    // classes from different files cannot leak styles into each other.
    preserveSourceFontWeight($);
    $("style").remove();
    $("a[href]").each((_linkIndex, element) => {
      const current = $(element);
      const reference = current.attr("href")?.trim();
      if (!reference || isExternalEpubReference(reference)) return;
      let resolved: { file: string; anchor?: string };
      try { resolved = zipPath(entry.file, reference); } catch { return; }
      const definition = resolved.anchor ? footnotes.get(`${resolved.file}#${resolved.anchor}`) : undefined;
      if (!definition) return;
      usedFootnotes.add(`${resolved.file}#${resolved.anchor}`);
      const visibleLabel = current.text().replace(/\s+/g, " ").trim().replace(/^[\[（(【]|[\]）)】]$/g, "");
      const marker = $("<span></span>")
        .attr("data-wr-footernote", definition.body)
        .attr("data-jojo-footnote-label", visibleLabel || definition.label || "");
      const wrapper = current.parent();
      const replaced = wrapper.is("sup") && wrapper.children().length === 1 ? wrapper : current;
      if (replaced.attr("id")) marker.attr("id", replaced.attr("id")!);
      replaced.replaceWith(marker);
    });
    $("img[src],audio[src],video[src],source[src]").each((_assetIndex, element) => {
      const current = $(element);
      const reference = current.attr("src");
      if (!reference || isExternalEpubReference(reference)) return;
      try {
        const resolved = zipPath(entry.file, reference).file;
        const asset = embedded.get(resolved);
        if (asset) current.attr("src", asset.url);
        else assetErrors.push({ file: entry.file, reference, error: "EPUB 内嵌资源不存在或未在 manifest 中声明" });
      } catch {
        assetErrors.push({ file: entry.file, reference, error: "EPUB 内嵌资源路径无效" });
      }
    });
    $("image").each((_assetIndex, element) => {
      const current = $(element);
      const reference = current.attr("href") ?? current.attr("xlink:href");
      if (!reference || isExternalEpubReference(reference)) return;
      try {
        const asset = embedded.get(zipPath(entry.file, reference).file);
        if (asset) current.replaceWith($("<img/>").attr("src", asset.url));
        else assetErrors.push({ file: entry.file, reference, error: "EPUB 内嵌 SVG 图片资源不存在" });
      } catch {
        assetErrors.push({ file: entry.file, reference, error: "EPUB 内嵌 SVG 图片路径无效" });
      }
    });
    const title = navTitles.get(entry.file)
      ?? stripPrintedPageNumber($("h1,h2,h3,h4,h5,h6").first().text().replace(/\s+/g, " ").trim())
      ?? "";
    const body = $("body");
    if (body.attr("id")) body.prepend($("<span></span>").attr("id", body.attr("id")!));
    const bodyHtml = body.length ? body.html() ?? "" : $.root().html() ?? "";
    const mediaOnlyTitle = cleanText(bodyHtml).length === 0 && $("img,image,svg").length > 0
      ? (index === 0 ? "封面" : "插图")
      : "";
    decodedSpine.push({
      entry,
      title: title || mediaOnlyTitle || `章节 ${index + 1}`,
      bodyHtml,
      content: $.xml(),
    });
  }

  // Only remove definitions actually converted to annotations. Unreferenced notes
  // remain readable; a wrapper or heading around a notes-only file is harmless.
  for (let index = decodedSpine.length - 1; index >= 0; index -= 1) {
    const part = decodedSpine[index]!;
    const $ = loadEpubXml(`<html><body>${part.bodyHtml}</body></html>`);
    let removed = false;
    $("[id]").each((_index, element) => {
      if (!usedFootnotes.has(`${part.entry.file}#${$(element).attr("id")}`)) return;
      $(element).remove();
      removed = true;
    });
    const remainder = $("body").clone();
    remainder.find("h1,h2,h3,h4,h5,h6,hr").remove();
    if (removed && !remainder.text().trim() && !remainder.find("img,svg,audio,video,math").length) {
      footnoteOnlyFiles.add(part.entry.file);
      decodedSpine.splice(index, 1);
    } else {
      part.bodyHtml = $("body").html() ?? "";
      part.content = `<html><body>${part.bodyHtml}</body></html>`;
    }
  }

  const spineIndexes = new Map(decodedSpine.map((chapter, index) => [chapter.entry.file, index]));
  const navigationTargetIndexes = [...new Set(navigationEntries.flatMap((entry) => {
    if (!entry.reference) return [];
    try {
      const index = spineIndexes.get(zipPath(navigationBase, entry.reference).file);
      return index === undefined ? [] : [index];
    } catch { return []; }
  }))].sort((left, right) => left - right);
  const shouldCoalesce = decodedSpine.length >= 24
    && navigationTargetIndexes.length >= 2
    && decodedSpine.length >= navigationTargetIndexes.length * 3
    && median(decodedSpine.map((chapter) => cleanText(chapter.bodyHtml).length)) < 1_200;

  const boundaries = shouldCoalesce
    ? [...new Set([0, ...navigationTargetIndexes])].sort((left, right) => left - right)
    : decodedSpine.map((_chapter, index) => index);
  const chapters: DecodedWereadChapter[] = [];
  const chapterIds = new Map<string, string>();
  const sourceAnchors = new Map<string, string>();
  boundaries.forEach((start, index) => {
    const end = boundaries[index + 1] ?? decodedSpine.length;
    const group = decodedSpine.slice(start, end);
    const first = group[0];
    if (!first) return;
    const id = `chapter:${shortHash(first.entry.file)}`;
    for (const part of group) {
      chapterIds.set(part.entry.file, id);
      sourceAnchors.set(part.entry.file, `epub-source-${shortHash(part.entry.file)}`);
    }
  });

  const internalLinkErrors: Array<Record<string, unknown>> = [];
  const sourceDocumentAnchors = new Map(decodedSpine.map((part) => {
    const $ = loadEpubXml(`<html><body>${part.bodyHtml}</body></html>`);
    return [part.entry.file, new Set($("[id],a[name]").map((_index, element) => (
      $(element).attr("id") ?? $(element).attr("name") ?? ""
    )).get().filter(Boolean))] as const;
  }));
  let internalLinkCount = 0;
  let resolvedInternalLinkCount = 0;
  const chapterAnchor = (file: string, anchor: string): string => shouldCoalesce
    ? `epub-anchor-${shortHash(file)}-${anchor}` : anchor;
  for (const part of decodedSpine) {
    const $ = loadEpubXml(`<html><body>${part.bodyHtml}</body></html>`);
    $("a[name]:not([id])").each((_index, element) => {
      const current = $(element);
      const name = current.attr("name");
      if (name) current.attr("id", name);
    });
    if (shouldCoalesce) $("[id]").each((_index, element) => {
      const current = $(element);
      current.attr("id", chapterAnchor(part.entry.file, current.attr("id")!));
    });
    $("a[href]").each((_index, element) => {
      const current = $(element);
      const reference = current.attr("href")?.trim();
      if (!reference || isExternalEpubReference(reference)) return;
      internalLinkCount += 1;
      const downgrade = (error: string): void => {
        internalLinkErrors.push({ file: part.entry.file, reference, error });
        element.name = "span";
        current.removeAttr("href").removeAttr("data-target-id").removeAttr("data-anchor-id");
      };
      let resolved: { file: string; anchor?: string };
      try {
        resolved = zipPath(part.entry.file, reference);
      } catch {
        downgrade("EPUB 内链编码无效");
        return;
      }
      const epubTypes = (current.attr("epub:type") ?? current.attr("role") ?? "").split(/\s+/);
      if (epubTypes.includes("backlink") || epubTypes.includes("doc-backlink") || /^(?:back|backlink)[_-]/i.test(resolved.anchor ?? "")) {
        current.replaceWith(current.contents());
        internalLinkCount -= 1;
        return;
      }
      const targetId = chapterIds.get(resolved.file);
      if (!targetId) {
        downgrade("EPUB 内链目标不在正文 spine 中");
        return;
      }
      if (resolved.anchor && !sourceDocumentAnchors.get(resolved.file)?.has(resolved.anchor)) {
        downgrade("EPUB 内链锚点不存在");
        return;
      }
      const anchorId = resolved.anchor ? chapterAnchor(resolved.file, resolved.anchor)
        : (shouldCoalesce ? sourceAnchors.get(resolved.file) : undefined);
      current.attr("href", anchorId ? `#${anchorId}` : "#");
      current.attr("data-target-id", targetId);
      if (anchorId) current.attr("data-anchor-id", anchorId);
      else current.removeAttr("data-anchor-id");
      resolvedInternalLinkCount += 1;
    });
    part.bodyHtml = $("body").html() ?? "";
    part.content = `<html><body>${part.bodyHtml}</body></html>`;
  }

  boundaries.forEach((start, index) => {
    const end = boundaries[index + 1] ?? decodedSpine.length;
    const group = decodedSpine.slice(start, end);
    const first = group[0];
    if (!first) return;
    const id = chapterIds.get(first.entry.file)!;
    chapters.push({
      id,
      sourceCid: first.entry.id,
      sourceFiles: group.map((part) => part.entry.file),
      title: navTitles.get(first.entry.file) ?? first.title,
      order: index + 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: shouldCoalesce
        ? `<html><body>${group.map((part) => (
          `<hr id="${sourceAnchors.get(part.entry.file)}"/>${part.bodyHtml}`
        )).join("")}</body></html>`
        : first.content,
    });
  });
  const tocEntries = navigationEntries.flatMap((entry) => {
    const node: { id: string; title: string; level: number; targetId?: string; anchorId?: string } = {
      id: `toc:${entry.sourceId}`,
      title: entry.title,
      level: entry.level,
    };
    if (!entry.reference) return [node];
    try {
      const resolved = zipPath(navigationBase, entry.reference);
      if (footnoteOnlyFiles.has(resolved.file)) return [];
      const targetId = chapterIds.get(resolved.file);
      if (!targetId || (resolved.anchor && !sourceDocumentAnchors.get(resolved.file)?.has(resolved.anchor))) {
        navigationErrors.push({ file: navigationBase, reference: entry.reference, error: "EPUB 目录目标文件或锚点不存在" });
      } else {
        node.targetId = targetId;
        node.anchorId = resolved.anchor ? chapterAnchor(resolved.file, resolved.anchor)
          : shouldCoalesce ? sourceAnchors.get(resolved.file) : undefined;
      }
    } catch {
      navigationErrors.push({ file: navigationBase, reference: entry.reference, error: "EPUB 目录路径无效" });
    }
    return [node];
  });
  const toc = tocEntries.length > 0
    ? buildNestedToc(tocEntries)
    : chapters.map((chapter, index) => ({ id: `toc:${index + 1}`, order: index + 1, title: chapter.title, targetId: chapter.id }));
  // EPUB navigation often omits the opening cover/title pages. Include them
  // before the authored TOC so readers never append those chapters at the end.
  const represented = new Set(tocEntries.map((entry) => entry.targetId));
  const firstListedChapter = chapters.findIndex((chapter) => represented.has(chapter.id));
  if (tocEntries.length > 0 && firstListedChapter > 0) {
    toc.unshift(...chapters.slice(0, firstListedChapter).map((chapter) => ({
      id: `toc:frontmatter:${chapter.id}`, order: 0, title: chapter.title, targetId: chapter.id,
    })));
    let order = 0;
    const renumber = (nodes: JojoTocNode[]): void => {
      for (const node of nodes) {
        node.order = ++order;
        renumber(node.children ?? []);
      }
    };
    renumber(toc);
  }
  const fileMetadata = filenameMetadata(sourcePath);
  const packageTitle = xmlValue($opf, "title");
  const packageAuthor = xmlValue($opf, "creator");
  const normalizedPackageTitle = normalizedMetadata(packageTitle);
  const normalizedFileTitle = normalizedMetadata(fileMetadata.title);
  const useFileTitle = !packageTitle || (
    normalizedPackageTitle.length > 0
    && normalizedFileTitle.startsWith(normalizedPackageTitle)
    && normalizedFileTitle.length > normalizedPackageTitle.length
  );
  const suspiciousAuthor = !packageAuthor || /^(?:iphone|ipad|calibre|unknown|未知|佚名)$/i.test(packageAuthor.trim());
  const title = useFileTitle ? fileMetadata.title : packageTitle;
  const author = suspiciousAuthor && fileMetadata.author ? fileMetadata.author : packageAuthor;
  const uniqueId = $opf("package").attr("unique-identifier");
  const identifier = (uniqueId ? $opf("metadata > *").filter((_index, element) => $opf(element).attr("id") === uniqueId).text().trim() : "")
    || xmlValue($opf, "identifier") || `sha256:${sha256(source).slice(0, 24)}`;
  const cover = manifest.find((entry) => entry.properties.includes("cover-image"))
    ?? byId.get($opf("meta[name='cover']").attr("content") ?? "");
  return {
    sourceKind: "epub",
    sourceFormat: "epub",
    sourceDetails: {
      packagePath: opfFile,
      internalLinks: internalLinkCount,
      resolvedInternalLinks: resolvedInternalLinkCount,
      unresolvedAssets: assetErrors.length,
      ...(shouldCoalesce || footnoteOnlyFiles.size > 0
        ? { spineFiles: spine.length, logicalChapters: chapters.length, footnoteFiles: footnoteOnlyFiles.size }
        : {}),
      ...(title !== packageTitle && packageTitle ? { packageTitle } : {}),
      ...(author !== packageAuthor && packageAuthor ? { packageAuthor } : {}),
    },
    sourcePath: path.resolve(sourcePath),
    sourceSha256: sha256(source),
    sourceBookId: identifier,
    exportedAt: new Date().toISOString(),
    metadata: {},
    title,
    author,
    publisher: xmlValue($opf, "publisher"),
    isbn: xmlValue($opf, "identifier").match(/(?:97[89])?\d{9}[\dX]/i)?.[0] ?? "",
    language: xmlValue($opf, "language") || "zh-CN",
    description: cleanText(xmlValue($opf, "description")),
    ...(cover && embedded.get(cover.file) ? { coverUrl: embedded.get(cover.file)!.url } : {}),
    ...(xmlValue($opf, "date") ? { publishedDate: xmlValue($opf, "date").slice(0, 10) } : {}),
    chapters,
    toc,
    diagnostics: {
      sourceTocItems: navigationEntries.length,
      declaredTocItems: navigationEntries.length,
      missingTocItems: navigationErrors.length,
      sourceChapterRecords: spine.length,
      expectedChapterRecords: spine.length,
      presentChapterRecords: spine.length - missingSpineFiles.size,
      missingChapterRecords: errors.length,
      unmatchedChapterRecords: 0,
      duplicateChapterRecords: 0,
      chapterCoverage: spine.length ? (spine.length - missingSpineFiles.size) / spine.length : 0,
      missingChapters: errors.map((error, index) => ({ chapterUid: String(error.file), title: String(error.file), order: index + 1 })),
      matchedChapterRecords: spine.length - missingSpineFiles.size,
      decodedChapterRecords: chapters.length,
      failedChapterRecords: errors.length,
      errors: [...errors, ...internalLinkErrors, ...navigationErrors, ...assetErrors],
    },
  };
}

function uint16(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, false);
}

function uint32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
}

export function palmDocDecompress(input: Uint8Array): Uint8Array {
  const output: number[] = [];
  for (let index = 0; index < input.length;) {
    const code = input[index++]!;
    if (code === 0) output.push(0);
    else if (code <= 8) {
      output.push(...input.slice(index, index + code));
      index += code;
    } else if (code <= 0x7f) output.push(code);
    else if (code >= 0xc0) output.push(0x20, code ^ 0x80);
    else {
      if (index >= input.length) throw new Error("PalmDOC 回溯标记被截断");
      const pair = (code << 8) | input[index++]!;
      const distance = (pair >> 3) & 0x7ff;
      const length = (pair & 7) + 3;
      if (distance === 0 || distance > output.length) throw new Error("PalmDOC 回溯距离无效");
      for (let count = 0; count < length; count += 1) output.push(output[output.length - distance]!);
    }
  }
  return Uint8Array.from(output);
}

function trailingEntrySize(bytes: Uint8Array): number {
  let result = 0;
  for (let index = 0; index < Math.min(4, bytes.length); index += 1) {
    const value = bytes[bytes.length - 1 - index]!;
    result |= (value & 0x7f) << (index * 7);
    if (value & 0x80) return result;
  }
  return result;
}

function trimTrailingData(bytes: Uint8Array, flags: number): Uint8Array {
  let end = bytes.length;
  for (let entries = flags >> 1; entries; entries >>= 1) {
    if (entries & 1) end -= trailingEntrySize(bytes.slice(0, end));
  }
  if ((flags & 1) && end > 0) end -= (bytes[end - 1]! & 3) + 1;
  if (end < 0) throw new Error("MOBI 文本记录尾部数据无效");
  return bytes.slice(0, end);
}

function imageMediaType(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (Buffer.from(bytes.slice(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  const prefix = Buffer.from(bytes.slice(0, 6)).toString("ascii");
  if (prefix === "GIF87a" || prefix === "GIF89a") return "image/gif";
  if (Buffer.from(bytes.slice(0, 4)).toString("ascii") === "RIFF" && Buffer.from(bytes.slice(8, 12)).toString("ascii") === "WEBP") return "image/webp";
  return undefined;
}

function exthRecords(record0: Uint8Array): Map<number, Uint8Array[]> {
  const result = new Map<number, Uint8Array[]>();
  if (record0.length < 24 || Buffer.from(record0.slice(16, 20)).toString("ascii") !== "MOBI") return result;
  const headerLength = uint32(record0, 20);
  const flags = record0.length >= 0x84 ? uint32(record0, 0x80) : 0;
  if (!(flags & 0x40)) return result;
  const start = 16 + headerLength;
  if (start + 12 > record0.length || Buffer.from(record0.slice(start, start + 4)).toString("ascii") !== "EXTH") return result;
  const count = uint32(record0, start + 8);
  let offset = start + 12;
  for (let index = 0; index < count && offset + 8 <= record0.length; index += 1) {
    const type = uint32(record0, offset);
    const length = uint32(record0, offset + 4);
    if (length < 8 || offset + length > record0.length) break;
    const values = result.get(type) ?? [];
    values.push(record0.slice(offset + 8, offset + length));
    result.set(type, values);
    offset += length;
  }
  return result;
}

function exthText(records: Map<number, Uint8Array[]>, type: number): string {
  return Buffer.from(records.get(type)?.[0] ?? []).toString("utf8").replace(/\0+$/g, "").trim();
}

async function decodeMobi(sourcePath: string, source: Uint8Array, format: Exclude<SourceFormat, "epub">): Promise<DecodedWereadBook> {
  if (source.length < 86) throw new Error("Kindle/MOBI 文件过短");
  const recordCount = uint16(source, 76);
  const offsets = Array.from({ length: recordCount }, (_unused, index) => uint32(source, 78 + index * 8));
  offsets.push(source.length);
  if (offsets.some((offset, index) => index > 0 && offset < offsets[index - 1]!)) throw new Error("PalmDB 记录表无效");
  const records = offsets.slice(0, -1).map((offset, index) => source.slice(offset, offsets[index + 1]));
  const record0 = records[0];
  if (!record0 || record0.length < 248 || Buffer.from(record0.slice(16, 20)).toString("ascii") !== "MOBI") {
    throw new Error("不是支持的 MOBI/KF7 Kindle 容器");
  }
  const compression = uint16(record0, 0);
  const textLength = uint32(record0, 4);
  const textRecordCount = uint16(record0, 8);
  const encryptionType = uint16(record0, 12);
  const encoding = uint32(record0, 28);
  const mobiVersion = uint32(record0, 36);
  if (encryptionType !== 0) throw new Error(`Kindle 文件已加密或带 DRM（encryptionType=${encryptionType}），导入器不会绕过加密`);
  if (mobiVersion >= 8) throw new Error(`暂不支持 KF8/AZW3（MOBI version ${mobiVersion}）；请先提供 EPUB 或无 DRM 的 MOBI 6/7`);
  if (compression !== 1 && compression !== 2) throw new Error(`不支持的 MOBI 压缩方式 ${compression}`);
  const trailingFlags = record0.length >= 0xf4 ? uint16(record0, 0xf2) : 0;
  const textParts = records.slice(1, textRecordCount + 1).map((record) => {
    const trimmed = trimTrailingData(record!, trailingFlags);
    return compression === 2 ? palmDocDecompress(trimmed) : trimmed;
  });
  const textBytes = Buffer.concat(textParts.map((part) => Buffer.from(part))).subarray(0, textLength);
  const decoder = new TextDecoder(encoding === 65001 ? "utf-8" : encoding === 1252 ? "windows-1252" : "utf-8");
  const recordsExth = exthRecords(record0);
  const firstImageIndex = uint32(record0, 0x6c);
  const imageUrls = new Map<number, string>();
  if (firstImageIndex > 0 && firstImageIndex < records.length) {
    records.slice(firstImageIndex).forEach((bytes, index) => {
      const mediaType = imageMediaType(bytes!);
      if (mediaType) imageUrls.set(index + 1, dataUrl(mediaType, bytes!));
    });
  }
  const text = decoder.decode(textBytes);
  const tocReference = textBytes.toString("utf8").match(/<reference\b[^>]*\btype=["']?toc["']?[^>]*\bfilepos=["']?(\d+)/i)
    ?? textBytes.toString("utf8").match(/<reference\b[^>]*\bfilepos=["']?(\d+)[^>]*\btype=["']?toc/i);
  const tocOffset = tocReference ? Number(tocReference[1]) : textBytes.length;
  const tocHtml = decoder.decode(textBytes.subarray(Math.min(tocOffset, textBytes.length)));
  const $toc = cheerio.load(tocHtml);
  const entries: Array<{ title: string; target: number; level: number }> = [];
  $toc("a[filepos]").each((_index, element) => {
    const current = $toc(element);
    const target = Number(current.attr("filepos"));
    const title = current.text().replace(/\s+/g, " ").trim().replace(/^\d{1,3}[、.．]\s*/, "");
    if (!Number.isSafeInteger(target) || target < 0 || target >= tocOffset || !title) return;
    const level = Math.max(1, current.parents("blockquote").length + 1);
    if (!entries.some((entry) => entry.target === target)) entries.push({ title, target, level });
  });
  entries.sort((left, right) => left.target - right.target);
  if (entries.length === 0) entries.push({ title: exthText(recordsExth, 503) || "正文", target: 0, level: 1 });
  const chapterIds = entries.map((entry) => `chapter:${shortHash(`${entry.target}:${entry.title}`)}`);
  const mobiLinkTargets = new Set<number>();
  const $bodyLinks = cheerio.load(decoder.decode(textBytes.subarray(0, Math.min(tocOffset, textBytes.length))));
  $bodyLinks("a[filepos]").each((_index, element) => {
    const target = Number($bodyLinks(element).attr("filepos"));
    if (Number.isSafeInteger(target) && target >= 0 && target < tocOffset) mobiLinkTargets.add(target);
  });
  const chapterForOffset = (target: number): number => {
    let result = 0;
    for (let index = 1; index < entries.length && entries[index]!.target <= target; index += 1) result = index;
    return result;
  };
  const decodeFragmentWithAnchors = (start: number, end: number): string => {
    const targets = [...mobiLinkTargets].filter((target) => target >= start && target < end).sort((left, right) => left - right);
    let cursor = start;
    let result = "";
    for (const target of targets) {
      result += decoder.decode(textBytes.subarray(cursor, target));
      result += `<span id="mobi-filepos-${target}"></span>`;
      cursor = target;
    }
    return result + decoder.decode(textBytes.subarray(cursor, end));
  };
  let resolvedInternalLinkCount = 0;
  const chapters: DecodedWereadChapter[] = entries.map((entry, index) => {
    const end = entries[index + 1]?.target ?? Math.min(tocOffset, textBytes.length);
    const fragment = decodeFragmentWithAnchors(entry.target, end);
    const $ = cheerio.load(`<html><body>${fragment}</body></html>`);
    $("a[filepos]").each((_linkIndex, element) => {
      const current = $(element);
      const target = Number(current.attr("filepos"));
      if (!Number.isSafeInteger(target) || !mobiLinkTargets.has(target)) return;
      const targetChapterIndex = chapterForOffset(target);
      const anchorId = `mobi-filepos-${target}`;
      current.attr("href", `#${anchorId}`);
      current.attr("data-target-id", chapterIds[targetChapterIndex]!);
      current.attr("data-anchor-id", anchorId);
      current.removeAttr("filepos");
      resolvedInternalLinkCount += 1;
    });
    $("img[recindex]").each((_imageIndex, element) => {
      const current = $(element);
      const url = imageUrls.get(Number(current.attr("recindex")));
      if (url) current.attr("src", url);
      current.removeAttr("recindex");
    });
    return {
      id: chapterIds[index]!,
      sourceCid: String(entry.target),
      sourceFiles: [],
      title: entry.title,
      order: index + 1,
      level: entry.level,
      contentType: "application/xhtml+xml",
      content: $.html(),
    };
  });
  const toc = buildNestedToc(entries.map((entry, index) => ({
    id: `toc:${shortHash(`${entry.target}:${entry.title}`)}`,
    title: entry.title,
    level: entry.level,
    targetId: chapters[index]!.id,
  })));
  const titleOffset = uint32(record0, 0x54);
  const titleLength = uint32(record0, 0x58);
  const headerTitle = titleOffset + titleLength <= record0.length
    ? decoder.decode(record0.slice(titleOffset, titleOffset + titleLength)).replace(/\0+$/g, "").trim()
    : "";
  const title = exthText(recordsExth, 503) || headerTitle || path.basename(sourcePath, path.extname(sourcePath));
  const asin = exthText(recordsExth, 113);
  const uniqueId = uint32(record0, 32);
  const coverOffset = recordsExth.get(201)?.[0] && recordsExth.get(201)![0]!.length >= 4
    ? uint32(recordsExth.get(201)![0]!, 0)
    : undefined;
  const coverUrl = coverOffset === undefined ? undefined : imageUrls.get(coverOffset + 1);
  const published = exthText(recordsExth, 106);
  return {
    sourceKind: "kindle",
    sourceFormat: format,
    sourceDetails: {
      mobiVersion,
      compression,
      encryptionType,
      internalLinks: $bodyLinks("a[filepos]").length,
      resolvedInternalLinks: resolvedInternalLinkCount,
    },
    sourcePath: path.resolve(sourcePath),
    sourceSha256: sha256(source),
    sourceBookId: asin || `mobi:${uniqueId}:${sha256(source).slice(0, 12)}`,
    exportedAt: new Date().toISOString(),
    metadata: {},
    title,
    author: exthText(recordsExth, 100),
    publisher: exthText(recordsExth, 101),
    isbn: exthText(recordsExth, 104),
    language: exthText(recordsExth, 524) || "zh-CN",
    description: cleanText(exthText(recordsExth, 103)),
    ...(coverUrl ? { coverUrl } : {}),
    ...(published ? { publishedDate: published.slice(0, 10) } : {}),
    chapters,
    toc,
    diagnostics: {
      sourceTocItems: entries.length,
      declaredTocItems: entries.length,
      missingTocItems: 0,
      sourceChapterRecords: chapters.length,
      expectedChapterRecords: chapters.length,
      presentChapterRecords: chapters.length,
      missingChapterRecords: 0,
      unmatchedChapterRecords: 0,
      duplicateChapterRecords: 0,
      chapterCoverage: 1,
      missingChapters: [],
      matchedChapterRecords: chapters.length,
      decodedChapterRecords: chapters.length,
      failedChapterRecords: 0,
      errors: [],
    },
  };
}

export async function decodeEbookFile(sourcePath: string): Promise<DecodedWereadBook> {
  const source = new Uint8Array(await readFile(sourcePath));
  const extension = path.extname(sourcePath).toLowerCase().slice(1) as SourceFormat;
  if (extension === "epub") return decodeEpub(sourcePath, source);
  if (extension === "azw" || extension === "mobi" || extension === "prc") {
    return decodeMobi(sourcePath, source, extension);
  }
  throw new Error(`不支持的电子书扩展名 .${extension}`);
}

export function isEbookPath(sourcePath: string): boolean {
  return /\.(?:epub|azw|mobi|prc)$/i.test(sourcePath);
}
