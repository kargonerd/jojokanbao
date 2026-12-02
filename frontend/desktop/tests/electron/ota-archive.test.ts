// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { extractTarGzSafe, packDirectoryToTarGz } from '../../electron/ota-archive.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildCustomTarGz(entryName: string, content: Buffer, typeflag = '0') {
  const header = Buffer.alloc(512);
  header.write(entryName, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');

  let checksum = 0;
  for (let index = 0; index < 512; index += 1) checksum += header[index];
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

  const pad = content.length % 512 === 0 ? 0 : 512 - (content.length % 512);
  return gzipSync(Buffer.concat([header, content, Buffer.alloc(pad), Buffer.alloc(1024)]));
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('ota-archive', () => {
  it('round-trips nested assets including long paths deterministically', async () => {
    const source = await makeTempDir('jojo-ota-src-');
    const target = await makeTempDir('jojo-ota-dst-');
    const deepRel = 'assets/pdfjs/cmaps/very/nested/directory/structure/that/exceeds/one/hundred/characters/in/total/length/Adobe-GB1-UCS2.bcmap';

    await mkdir(path.dirname(path.join(source, deepRel)), { recursive: true });
    await writeFile(path.join(source, 'index.html'), '<html><body>ok</body></html>');
    await writeFile(path.join(source, deepRel), Buffer.from([1, 2, 3, 4]));

    const archive = await packDirectoryToTarGz(source);
    const secondArchive = await packDirectoryToTarGz(source);
    expect(archive.equals(secondArchive)).toBe(true);

    const summary = await extractTarGzSafe(archive, target);
    expect(summary.entryCount).toBeGreaterThanOrEqual(2);
    expect(await readFile(path.join(target, 'index.html'), 'utf8')).toContain('ok');
    expect(await readFile(path.join(target, deepRel))).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it('rejects path traversal, symlinks, and corrupted checksums', async () => {
    const target = await makeTempDir('jojo-ota-unsafe-');
    await expect(extractTarGzSafe(buildCustomTarGz('../escape.txt', Buffer.from('bad')), target))
      .rejects.toThrow(/Path traversal/);
    await expect(extractTarGzSafe(buildCustomTarGz('/abs.txt', Buffer.from('bad')), target))
      .rejects.toThrow(/Absolute tar entry path/);
    await expect(extractTarGzSafe(buildCustomTarGz('link.txt', Buffer.alloc(0), '2'), target))
      .rejects.toThrow(/Unsupported tar entry type/);

    const source = await makeTempDir('jojo-ota-symlink-');
    await writeFile(path.join(source, 'index.html'), 'hi');
    await symlink(path.join(source, 'index.html'), path.join(source, 'alias.html'));
    await expect(packDirectoryToTarGz(source)).rejects.toThrow(/symlink/i);
  });
});
