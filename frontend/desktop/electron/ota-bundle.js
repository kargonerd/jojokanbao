import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const TAR_BLOCK_SIZE = 512;
const DEFAULT_MAX_COMPRESSED_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 250 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 5000;

function encodeOctal(value, length) {
  const octal = value.toString(8).padStart(length - 1, '0');
  if (octal.length >= length) throw new Error(`Tar numeric field overflow: ${value}`);
  return Buffer.from(`${octal}\0`, 'ascii');
}

function splitTarPath(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized || normalized.includes('\0')) throw new Error(`Invalid archive path: ${relativePath}`);
  if (Buffer.byteLength(normalized, 'utf8') <= 100) {
    return { name: normalized, prefix: '' };
  }
  const slashIndex = normalized.lastIndexOf('/');
  if (slashIndex > 0) {
    const prefix = normalized.slice(0, slashIndex);
    const name = normalized.slice(slashIndex + 1);
    if (Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100) {
      return { name, prefix };
    }
  }
  throw new Error(`Archive path exceeds ustar limits: ${relativePath}`);
}

function buildTarHeader(relativePath, size, isDirectory) {
  const header = Buffer.alloc(TAR_BLOCK_SIZE);
  const { name, prefix } = splitTarPath(isDirectory ? `${relativePath}/` : relativePath);
  header.write(name, 0, 100, 'utf8');
  encodeOctal(isDirectory ? 0o755 : 0o644, 8).copy(header, 100);
  encodeOctal(0, 8).copy(header, 108);
  encodeOctal(0, 8).copy(header, 116);
  encodeOctal(isDirectory ? 0 : size, 12).copy(header, 124);
  encodeOctal(0, 12).copy(header, 136);
  header.fill(0x20, 148, 156);
  header.write(isDirectory ? '5' : '0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) header.write(prefix, 345, 155, 'utf8');

  let checksum = 0;
  for (let index = 0; index < TAR_BLOCK_SIZE; index += 1) {
    checksum += header[index];
  }
  const checksumField = `${checksum.toString(8).padStart(6, '0')}\0 `;
  header.write(checksumField, 148, 8, 'ascii');
  return header;
}

function readString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const nullIndex = slice.indexOf(0);
  return slice.subarray(0, nullIndex === -1 ? slice.length : nullIndex).toString('utf8');
}

function parseOctal(buffer, start, length) {
  const raw = readString(buffer, start, length).trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error(`Invalid tar octal field: ${raw}`);
  return Number.parseInt(raw, 8);
}

function verifyHeaderChecksum(header) {
  const expected = parseOctal(header, 148, 8);
  let sum = 0;
  for (let index = 0; index < TAR_BLOCK_SIZE; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  if (sum !== expected) throw new Error('Tar header checksum mismatch');
}

function sanitizeArchiveEntryPath(rawPath) {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) {
    throw new Error(`Unsafe tar entry path: ${rawPath}`);
  }
  if (/^[A-Za-z]:/.test(rawPath) || rawPath.startsWith('/')) {
    throw new Error(`Absolute tar entry path rejected: ${rawPath}`);
  }
  const trimmed = rawPath.replace(/\/+$/, '');
  if (!trimmed) return '';
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`Path traversal segment rejected: ${rawPath}`);
  }
  return segments.join('/');
}

async function collectFiles(rootDir, currentDir = rootDir) {
  const entries = await readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to pack symlink in OTA bundle: ${fullPath}`);
    }
    if (entry.isDirectory()) {
      files.push(...await collectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      const relative = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      files.push({ relative, fullPath });
    }
  }
  return files;
}

/**
 * Packs a directory of static assets into a deterministic gzipped POSIX ustar archive.
 */
export async function packDirectoryToTarGz(sourceDir) {
  const resolved = path.resolve(sourceDir);
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error(`Source path is not a directory: ${sourceDir}`);

  const files = await collectFiles(resolved);
  const chunks = [];
  const createdDirs = new Set();

  for (const file of files) {
    const parts = file.relative.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      const dirPath = parts.slice(0, index).join('/');
      if (!createdDirs.has(dirPath)) {
        createdDirs.add(dirPath);
        chunks.push(buildTarHeader(dirPath, 0, true));
      }
    }
    const content = await readFile(file.fullPath);
    chunks.push(buildTarHeader(file.relative, content.length, false));
    if (content.length > 0) {
      chunks.push(content);
      const remainder = content.length % TAR_BLOCK_SIZE;
      if (remainder !== 0) chunks.push(Buffer.alloc(TAR_BLOCK_SIZE - remainder));
    }
  }

  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

/**
 * Extracts a gzipped POSIX ustar archive into targetDir with strict path-traversal,
 * file-type, entry-count, and decompression size guards.
 */
export async function extractTarGzSafe(archiveBuffer, targetDir, options = {}) {
  const maxCompressedBytes = options.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED_BYTES;
  const maxUncompressedBytes = options.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;

  if (!Buffer.isBuffer(archiveBuffer)) throw new Error('Archive must be a Buffer');
  if (archiveBuffer.length === 0 || archiveBuffer.length > maxCompressedBytes) {
    throw new Error(`Archive size out of bounds: ${archiveBuffer.length}`);
  }

  const tar = gunzipSync(archiveBuffer, { maxOutputLength: maxUncompressedBytes });
  if (tar.length % TAR_BLOCK_SIZE !== 0) {
    throw new Error('Malformed tar archive alignment');
  }

  const resolvedTarget = path.resolve(targetDir);
  await mkdir(resolvedTarget, { recursive: true });

  let offset = 0;
  let entryCount = 0;
  let totalExtractedBytes = 0;

  while (offset + TAR_BLOCK_SIZE <= tar.length) {
    const header = tar.subarray(offset, offset + TAR_BLOCK_SIZE);
    offset += TAR_BLOCK_SIZE;

    if (header.every((byte) => byte === 0)) break;

    entryCount += 1;
    if (entryCount > maxEntries) throw new Error('Archive exceeds maximum entry count');

    verifyHeaderChecksum(header);

    const magic = readString(header, 257, 6);
    if (magic && magic !== 'ustar') {
      throw new Error(`Unsupported tar format magic: ${magic}`);
    }

    const typeflag = String.fromCharCode(header[156]);
    if (!['0', '\0', '5'].includes(typeflag)) {
      throw new Error(`Unsupported tar entry type: ${typeflag}`);
    }

    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const rawPath = prefix ? `${prefix}/${name}` : name;
    const safePath = sanitizeArchiveEntryPath(rawPath);
    const size = parseOctal(header, 124, 12);

    totalExtractedBytes += size;
    if (totalExtractedBytes > maxUncompressedBytes) {
      throw new Error('Extracted size exceeds limit');
    }

    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    if (offset + paddedSize > tar.length) {
      throw new Error('Truncated tar entry payload');
    }
    const payload = tar.subarray(offset, offset + size);
    offset += paddedSize;

    if (!safePath) continue;

    const destination = path.resolve(resolvedTarget, ...safePath.split('/'));
    if (destination !== resolvedTarget && !destination.startsWith(`${resolvedTarget}${path.sep}`)) {
      throw new Error(`Archive entry escapes target directory: ${safePath}`);
    }

    if (typeflag === '5') {
      await mkdir(destination, { recursive: true });
    } else {
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, payload);
    }
  }

  return { entryCount, totalExtractedBytes };
}
