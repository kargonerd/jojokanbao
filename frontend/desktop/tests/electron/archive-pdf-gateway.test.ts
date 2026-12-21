// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { transformJoxBytes } from '@jojo/content';
import {
  DESKTOP_AGENT_SCHEME,
  registerDesktopAgentScheme,
} from '../../electron/agent-gateway.js';
import {
  DESKTOP_ARCHIVE_PDF_SCHEME,
  DesktopArchivePdfCache,
  registerDesktopArchivePdfScheme,
  registerDesktopPrivilegedSchemes,
  resolveDesktopArchiveCdnOrigin,
  sanitizePdfFilename,
} from '../../electron/archive-pdf-gateway.js';

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'jojo-desktop-pdf-cache-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('DesktopArchivePdfCache', () => {
  it('unmasks Jox PDF byte ranges on first fetch and serves subsequent reads from local disk cache', async () => {
    const cacheDir = await makeTempDir();
    const objectKey = 'content/newspapers/rmrb/items/1976/10/1976-10-09/assets/issue.pdf.jox';
    const plainBytes = Buffer.alloc(600 * 1024);
    Buffer.from('%PDF-1.7\n%JOJO-DESKTOP-TEST\n', 'ascii').copy(plainBytes, 0);
    for (let i = 32; i < plainBytes.length; i += 1) {
      plainBytes[i] = (i * 31 + 7) & 0xff;
    }
    const maskedBytes = Buffer.from(transformJoxBytes(plainBytes, objectKey, 0));

    const upstreamRequests: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const range = (init?.headers as Record<string, string>)?.Range ?? '';
      upstreamRequests.push(range);
      const match = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!match) return new Response('Missing Range', { status: 500 });
      const begin = Number(match[1]);
      const end = Math.min(Number(match[2]), maskedBytes.length - 1);
      return new Response(maskedBytes.subarray(begin, end + 1), {
        status: 206,
        headers: {
          'content-type': 'application/octet-stream',
          'content-range': `bytes ${begin}-${end}/${maskedBytes.length}`,
          'content-length': String(end - begin + 1),
        },
      });
    });

    const gateway = new DesktopArchivePdfCache({
      cacheDir,
      fetch: fetchMock,
      cdnOrigin: 'https://blacknews.jojokanbao.cn',
    });

    const protocolUrl = `jojo-archive-pdf://cdn/${objectKey}?v=rev1&joxKey=${encodeURIComponent(objectKey)}`;
    const firstResponse = await gateway.handleProtocolRequest(
      new Request(protocolUrl, { headers: { range: 'bytes=0-1023' } }),
    );
    expect(firstResponse.status).toBe(206);
    expect(firstResponse.headers.get('content-range')).toBe(`bytes 0-1023/${plainBytes.length}`);
    const firstSlice = Buffer.from(await firstResponse.arrayBuffer());
    expect(firstSlice.equals(plainBytes.subarray(0, 1024))).toBe(true);
    expect(upstreamRequests).toEqual(['bytes=0-262143']);

    // Reading another slice inside block 0 hits the disk cache without touching fetch.
    const cachedResponse = await gateway.handleProtocolRequest(
      new Request(protocolUrl, { headers: { range: 'bytes=512-2047' } }),
    );
    expect(cachedResponse.status).toBe(206);
    expect(Buffer.from(await cachedResponse.arrayBuffer()).equals(plainBytes.subarray(512, 2048))).toBe(true);
    expect(upstreamRequests).toHaveLength(1);

    // Exporting the full PDF reuses block 0 from disk and only fetches blocks 1 and 2.
    const exportedPath = path.join(cacheDir, 'exported-rmrb.pdf');
    const progressUpdates: Array<[number, number]> = [];
    const upstreamUrl = `https://blacknews.jojokanbao.cn/${objectKey}?v=rev1`;
    const result = await gateway.exportFullPdf(
      upstreamUrl,
      objectKey,
      exportedPath,
      (loaded: number, total: number) => {
        progressUpdates.push([loaded, total]);
      },
    );
    expect(result.bytesWritten).toBe(plainBytes.length);
    const exported = await readFile(exportedPath);
    expect(exported.equals(plainBytes)).toBe(true);
    expect(progressUpdates.at(-1)).toEqual([plainBytes.length, plainBytes.length]);
    expect(upstreamRequests).toHaveLength(3);
  });

  it('rejects untrusted origins and sanitizes filenames', () => {
    expect(resolveDesktopArchiveCdnOrigin('https://evil.example.com', true)).toBe('https://blacknews.jojokanbao.cn');
    expect(resolveDesktopArchiveCdnOrigin('http://127.0.0.1:4321', false)).toBe('http://127.0.0.1:4321');
    expect(resolveDesktopArchiveCdnOrigin('http://127.0.0.1:4321', true)).toBe('https://blacknews.jojokanbao.cn');
    expect(sanitizePdfFilename('../rmrb-19761009.pdf')).toBe('rmrb-19761009.pdf');
    expect(sanitizePdfFilename('人民日报_2026')).toBe('人民日报_2026.pdf');
  });

  it('merges privileged schemes into a single Electron protocol registration call', () => {
    const registerSchemesAsPrivileged = vi.fn();
    registerDesktopPrivilegedSchemes(
      { registerSchemesAsPrivileged },
      registerDesktopAgentScheme,
      registerDesktopArchivePdfScheme,
    );
    expect(registerSchemesAsPrivileged).toHaveBeenCalledTimes(1);
    expect(registerSchemesAsPrivileged).toHaveBeenCalledWith([
      expect.objectContaining({ scheme: DESKTOP_AGENT_SCHEME }),
      expect.objectContaining({ scheme: DESKTOP_ARCHIVE_PDF_SCHEME }),
    ]);
  });
});
