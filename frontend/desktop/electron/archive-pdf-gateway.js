import { createHash } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const DESKTOP_ARCHIVE_PDF_SCHEME = 'jojo-archive-pdf';
export const DESKTOP_ARCHIVE_PDF_SAVE_CHANNEL = 'jojo-archive-pdf:save';
export const DESKTOP_ARCHIVE_PDF_PROGRESS_CHANNEL = 'jojo-archive-pdf:save-progress';

const DEFAULT_ARCHIVE_CDN_ORIGIN = 'https://blacknews.jojokanbao.cn';
const TRUSTED_ARCHIVE_CDN_ORIGINS = new Set([DEFAULT_ARCHIVE_CDN_ORIGIN]);
const DESKTOP_ARCHIVE_PDF_HOST = 'cdn';
const PDF_BLOCK_SIZE = 256 * 1024;
const MAX_CACHE_BYTES = 512 * 1024 * 1024;
const SAVE_CONCURRENCY = 6;
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const JOX_SALT = 0x4a4f5831; // "JOX1"
const LEGACY_MASK_SEED = 0x4a4f4a4f; // "JOJO"

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'range, accept',
  'access-control-expose-headers': 'accept-ranges, content-length, content-range',
  'accept-ranges': 'bytes',
};

function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(value, 'utf8')) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function maskJoxByte(position, objectSeed) {
  let value = ((position >>> 0) + 0x9e3779b9) ^ objectSeed ^ JOX_SALT;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  value ^= value >>> 16;
  return value & 0xff;
}

function maskLegacyByte(position) {
  let x = ((position >>> 0) + 0x9e3779b9) ^ LEGACY_MASK_SEED;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) & 0xff;
}

export function unmaskJoxBuffer(input, objectKey, offset = 0) {
  const normalizedKey = String(objectKey).replaceAll('\\', '/').replace(/^\/+/, '');
  const seed = fnv1a(normalizedKey);
  const out = Buffer.allocUnsafe(input.length);
  for (let i = 0; i < input.length; i += 1) {
    out[i] = input[i] ^ maskJoxByte(offset + i, seed);
  }
  return out;
}

export function unmaskLegacyBuffer(input, offset = 0) {
  const out = Buffer.allocUnsafe(input.length);
  for (let i = 0; i < input.length; i += 1) {
    out[i] = input[i] ^ maskLegacyByte(offset + i);
  }
  return out;
}

function hasPdfMagicBuffer(buf) {
  return buf.length >= PDF_MAGIC.length && buf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
}

function parseContentRangeHeader(value) {
  if (!value) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim());
  if (!match) return null;
  const begin = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end < begin) return null;
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) return null;
  return { begin, end, total };
}

function parseRangeHeader(value, totalLength) {
  if (!value) return null;
  const match = /^bytes=(\d+)-(\d*)$/i.exec(value.trim());
  if (!match) return null;
  const begin = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : totalLength - 1;
  if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(requestedEnd) || begin < 0 || begin >= totalLength) {
    return null;
  }
  const end = Math.min(requestedEnd, totalLength - 1);
  return end >= begin ? { begin, end } : null;
}

export function registerDesktopArchivePdfScheme(protocolModule) {
  protocolModule.registerSchemesAsPrivileged([{
    scheme: DESKTOP_ARCHIVE_PDF_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  }]);
}

// Electron only honors the final protocol.registerSchemesAsPrivileged() call
// before app.whenReady(), so merge all custom schemes into a single call.
export function registerDesktopPrivilegedSchemes(protocolModule, ...registrars) {
  const schemes = [];
  const collector = {
    registerSchemesAsPrivileged(entries) {
      schemes.push(...entries);
    },
  };
  for (const register of registrars) {
    register(collector);
  }
  protocolModule.registerSchemesAsPrivileged(schemes);
}

export function resolveDesktopArchiveCdnOrigin(configuredOrigin, isPackaged) {
  if (!configuredOrigin?.trim()) return DEFAULT_ARCHIVE_CDN_ORIGIN;
  try {
    const candidate = new URL(configuredOrigin.trim());
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(candidate.hostname);
    if (!isPackaged && candidate.protocol === 'http:' && loopback) return candidate.origin;
    if (candidate.protocol === 'https:' && TRUSTED_ARCHIVE_CDN_ORIGINS.has(candidate.origin)) {
      return candidate.origin;
    }
  } catch {
    // Fall back to production Archive CDN on invalid configuration.
  }
  return DEFAULT_ARCHIVE_CDN_ORIGIN;
}

export function isAllowedArchivePdfPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.includes('..') || pathname.includes('\\')) {
    return false;
  }
  return /\.(?:pdf|pdf\.jox)$/i.test(pathname);
}

export function sanitizePdfFilename(filename) {
  const base = path.basename(String(filename || 'archive.pdf')).replace(/[^\w.\-\u4e00-\u9fff()（）]/g, '_').replace(/^\.+/, '');
  return base.toLowerCase().endsWith('.pdf') ? base : `${base || 'archive'}.pdf`;
}

export class DesktopArchivePdfCache {
  constructor({ cacheDir, fetch, cdnOrigin = DEFAULT_ARCHIVE_CDN_ORIGIN, maxCacheBytes = MAX_CACHE_BYTES }) {
    this.cacheDir = cacheDir;
    this.fetch = fetch;
    this.cdnOrigin = cdnOrigin;
    this.maxCacheBytes = maxCacheBytes;
    this.inflightMeta = new Map();
    this.inflightBlocks = new Map();
    this.dirReady = null;
    this.writesSincePrune = 0;
  }

  async ensureDir() {
    this.dirReady ??= mkdir(this.cacheDir, { recursive: true });
    await this.dirReady;
  }

  docKey(upstreamUrl, joxObjectKey) {
    return createHash('sha256').update(`${upstreamUrl}|${joxObjectKey ?? ''}`).digest('hex');
  }

  metaPath(hash) {
    return path.join(this.cacheDir, `${hash}.meta.json`);
  }

  blockPath(hash, blockIndex) {
    return path.join(this.cacheDir, `${hash}.${blockIndex}.bin`);
  }

  fullPath(hash) {
    return path.join(this.cacheDir, `${hash}.full.pdf`);
  }

  decodeChunk(rawBuffer, mode, joxObjectKey, offset) {
    if (mode === 'plain') return rawBuffer;
    if (mode === 'jox') return unmaskJoxBuffer(rawBuffer, joxObjectKey, offset);
    return unmaskLegacyBuffer(rawBuffer, offset);
  }

  detectMode(firstChunk, joxObjectKey) {
    if (hasPdfMagicBuffer(firstChunk)) {
      return { mode: 'plain', decoded: firstChunk };
    }
    if (joxObjectKey) {
      const joxDecoded = unmaskJoxBuffer(firstChunk, joxObjectKey, 0);
      if (hasPdfMagicBuffer(joxDecoded)) return { mode: 'jox', decoded: joxDecoded };
    }
    const legacyDecoded = unmaskLegacyBuffer(firstChunk, 0);
    if (hasPdfMagicBuffer(legacyDecoded)) return { mode: 'legacy', decoded: legacyDecoded };
    throw new Error('CDN file is neither a plain PDF nor a JOJO protected PDF');
  }

  async writeAtomic(filePath, data) {
    await this.ensureDir();
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(tmpPath, data);
    await rename(tmpPath, filePath);
    this.writesSincePrune += 1;
    if (this.writesSincePrune >= 24) {
      this.writesSincePrune = 0;
      void this.prune().catch(() => undefined);
    }
  }

  async prune() {
    await this.ensureDir();
    const names = await readdir(this.cacheDir);
    const entries = await Promise.all(names.filter((name) => !name.endsWith('.tmp')).map(async (name) => {
      const full = path.join(this.cacheDir, name);
      try {
        const info = await stat(full);
        return info.isFile() ? { full, size: info.size, mtimeMs: info.mtimeMs } : null;
      } catch {
        return null;
      }
    }));
    const files = entries.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (const file of files) {
      total += file.size;
      if (total > this.maxCacheBytes) {
        await rm(file.full, { force: true }).catch(() => undefined);
      }
    }
  }

  async fetchUpstreamRange(upstreamUrl, begin, endExclusive) {
    const response = await this.fetch(upstreamUrl, {
      method: 'GET',
      headers: { Range: `bytes=${begin}-${endExclusive - 1}` },
      redirect: 'manual',
    });
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 200) {
        throw new Error('PDF server ignored the Range header; refusing to download the complete file');
      }
      throw new Error(`PDF range request failed with HTTP ${response.status}`);
    }
    const parsed = parseContentRangeHeader(response.headers.get('content-range'));
    const expectedEnd = parsed?.total === null ? null : Math.min(endExclusive, parsed?.total ?? endExclusive) - 1;
    if (
      !parsed
      || parsed.begin !== begin
      || parsed.end >= endExclusive
      || (expectedEnd !== null && parsed.end !== expectedEnd)
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('PDF range response has an invalid Content-Range header');
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== parsed.end - parsed.begin + 1) {
      throw new Error('PDF range response length does not match Content-Range');
    }
    return { bytes, totalLength: parsed.total };
  }

  async resolveHeadLength(upstreamUrl) {
    const response = await this.fetch(upstreamUrl, { method: 'HEAD', redirect: 'manual' });
    if (!response.ok) return null;
    const length = Number(response.headers.get('content-length'));
    return Number.isSafeInteger(length) && length > 0 ? length : null;
  }

  async ensureMetadata(upstreamUrl, joxObjectKey) {
    const hash = this.docKey(upstreamUrl, joxObjectKey);
    const metaFile = this.metaPath(hash);
    try {
      const raw = JSON.parse(await readFile(metaFile, 'utf8'));
      if (Number.isSafeInteger(raw.totalLength) && raw.totalLength > 0 && typeof raw.mode === 'string') {
        return { hash, ...raw };
      }
    } catch {
      // Cache miss; probe block 0 from upstream.
    }

    const inflight = this.inflightMeta.get(hash);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const first = await this.fetchUpstreamRange(upstreamUrl, 0, PDF_BLOCK_SIZE);
        const { mode, decoded } = this.detectMode(first.bytes, joxObjectKey);
        const totalLength = first.totalLength ?? await this.resolveHeadLength(upstreamUrl);
        if (!totalLength) {
          throw new Error('PDF range loading requires Content-Range or HEAD Content-Length from the CDN');
        }
        await this.writeAtomic(this.blockPath(hash, 0), decoded);
        const meta = { totalLength, mode, buffered: false };
        await this.writeAtomic(metaFile, JSON.stringify(meta));
        return { hash, ...meta };
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        const response = await this.fetch(upstreamUrl, { method: 'GET', redirect: 'manual' });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new Error(`PDF request failed with HTTP ${response.status}`);
        }
        const rawBytes = Buffer.from(await response.arrayBuffer());
        const { mode, decoded } = this.detectMode(rawBytes, joxObjectKey);
        await this.writeAtomic(this.fullPath(hash), decoded);
        const meta = { totalLength: decoded.length, mode, buffered: true };
        await this.writeAtomic(metaFile, JSON.stringify(meta));
        return { hash, ...meta };
      }
    })().finally(() => {
      this.inflightMeta.delete(hash);
    });

    this.inflightMeta.set(hash, promise);
    return promise;
  }

  async getBlock(upstreamUrl, joxObjectKey, meta, blockIndex) {
    const blockStart = blockIndex * PDF_BLOCK_SIZE;
    const expectedLength = Math.min(PDF_BLOCK_SIZE, meta.totalLength - blockStart);
    if (expectedLength <= 0) return Buffer.alloc(0);

    if (meta.buffered) {
      const handle = await open(this.fullPath(meta.hash), 'r');
      try {
        const out = Buffer.allocUnsafe(expectedLength);
        const { bytesRead } = await handle.read(out, 0, expectedLength, blockStart);
        return out.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    }

    const file = this.blockPath(meta.hash, blockIndex);
    try {
      const cached = await readFile(file);
      if (cached.length === expectedLength) {
        const now = new Date();
        void utimes(file, now, now).catch(() => undefined);
        return cached;
      }
    } catch {
      // Fetch missing block below.
    }

    const inflightKey = `${meta.hash}:${blockIndex}`;
    const existing = this.inflightBlocks.get(inflightKey);
    if (existing) return existing;

    const promise = (async () => {
      const { bytes } = await this.fetchUpstreamRange(
        upstreamUrl,
        blockStart,
        blockStart + expectedLength,
      );
      const decoded = this.decodeChunk(bytes, meta.mode, joxObjectKey, blockStart);
      await this.writeAtomic(file, decoded);
      return decoded;
    })().finally(() => {
      this.inflightBlocks.delete(inflightKey);
    });

    this.inflightBlocks.set(inflightKey, promise);
    return promise;
  }

  async readRange(upstreamUrl, joxObjectKey, begin, endInclusive) {
    const meta = await this.ensureMetadata(upstreamUrl, joxObjectKey);
    const clampedEnd = Math.min(endInclusive, meta.totalLength - 1);
    const firstBlock = Math.floor(begin / PDF_BLOCK_SIZE);
    const lastBlock = Math.floor(clampedEnd / PDF_BLOCK_SIZE);
    const blocks = await Promise.all(
      Array.from({ length: lastBlock - firstBlock + 1 }, (_, i) => (
        this.getBlock(upstreamUrl, joxObjectKey, meta, firstBlock + i)
      )),
    );
    const combined = Buffer.concat(blocks);
    const offsetInFirst = begin - firstBlock * PDF_BLOCK_SIZE;
    const length = clampedEnd - begin + 1;
    return {
      bytes: combined.subarray(offsetInFirst, offsetInFirst + length),
      begin,
      end: clampedEnd,
      totalLength: meta.totalLength,
    };
  }

  async exportFullPdf(upstreamUrl, joxObjectKey, targetFilePath, onProgress) {
    const meta = await this.ensureMetadata(upstreamUrl, joxObjectKey);
    const totalBlocks = Math.ceil(meta.totalLength / PDF_BLOCK_SIZE);
    const tempPath = `${targetFilePath}.${process.pid}.${Date.now()}.part`;
    await mkdir(path.dirname(targetFilePath), { recursive: true });
    const handle = await open(tempPath, 'w');
    let loadedBytes = 0;
    let nextIndex = 0;
    try {
      const worker = async () => {
        while (nextIndex < totalBlocks) {
          const blockIndex = nextIndex++;
          if (blockIndex >= totalBlocks) return;
          const block = await this.getBlock(upstreamUrl, joxObjectKey, meta, blockIndex);
          await handle.write(block, 0, block.length, blockIndex * PDF_BLOCK_SIZE);
          loadedBytes += block.length;
          onProgress?.(Math.min(loadedBytes, meta.totalLength), meta.totalLength);
        }
      };
      await Promise.all(Array.from({ length: Math.min(SAVE_CONCURRENCY, totalBlocks) }, worker));
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
    await handle.close();
    await rename(tempPath, targetFilePath);
    return { bytesWritten: meta.totalLength };
  }

  resolveTargetFromRequestUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== `${DESKTOP_ARCHIVE_PDF_SCHEME}:` || parsed.hostname !== DESKTOP_ARCHIVE_PDF_HOST) {
      throw new Error('Invalid desktop PDF gateway URL');
    }
    if (!isAllowedArchivePdfPath(parsed.pathname)) {
      throw new Error('Disallowed Archive PDF path');
    }
    const joxObjectKey = parsed.searchParams.get('joxKey') || parsed.pathname.replace(/^\/+/, '');
    const upstream = new URL(parsed.pathname, this.cdnOrigin);
    const revision = parsed.searchParams.get('v');
    if (revision) upstream.searchParams.set('v', revision);
    return { upstreamUrl: upstream.href, joxObjectKey };
  }

  resolveTargetFromSourceUrl(sourceUrl, joxObjectKey) {
    const parsed = new URL(sourceUrl);
    const allowedOrigin = new URL(this.cdnOrigin).origin;
    if (parsed.origin !== allowedOrigin || !isAllowedArchivePdfPath(parsed.pathname)) {
      throw new Error('Untrusted Archive PDF URL');
    }
    return {
      upstreamUrl: parsed.href,
      joxObjectKey: joxObjectKey || parsed.pathname.replace(/^\/+/, ''),
    };
  }

  async handleProtocolRequest(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: CORS_HEADERS });
    }
    try {
      const { upstreamUrl, joxObjectKey } = this.resolveTargetFromRequestUrl(request.url);
      const meta = await this.ensureMetadata(upstreamUrl, joxObjectKey);
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'content-type': 'application/pdf',
            'content-length': String(meta.totalLength),
          },
        });
      }
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const range = parseRangeHeader(rangeHeader, meta.totalLength);
        if (!range) {
          return new Response('Requested range not satisfiable', {
            status: 416,
            headers: {
              ...CORS_HEADERS,
              'content-range': `bytes */${meta.totalLength}`,
            },
          });
        }
        const slice = await this.readRange(upstreamUrl, joxObjectKey, range.begin, range.end);
        return new Response(slice.bytes, {
          status: 206,
          headers: {
            ...CORS_HEADERS,
            'content-type': 'application/pdf',
            'content-length': String(slice.bytes.length),
            'content-range': `bytes ${slice.begin}-${slice.end}/${slice.totalLength}`,
          },
        });
      }
      const full = await this.readRange(upstreamUrl, joxObjectKey, 0, meta.totalLength - 1);
      return new Response(full.bytes, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'content-type': 'application/pdf',
          'content-length': String(full.bytes.length),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const statusMatch = /HTTP (\d{3})/.exec(message);
      const status = statusMatch ? Number(statusMatch[1]) : 502;
      return new Response(message, {
        status,
        headers: { ...CORS_HEADERS, 'cache-control': 'no-store' },
      });
    }
  }
}
