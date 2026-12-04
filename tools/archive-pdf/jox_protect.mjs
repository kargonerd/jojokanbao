#!/usr/bin/env node
// Fast Jox1 byte-masking worker for bulk Delivery asset preparation.
// Mirrors frontend/packages/content/src/jox.ts using Node Buffer + worker_threads.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const JOX_SALT = 0x4a4f5831; // "JOX1"

export function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(value.replaceAll("\\", "/").replace(/^\/+/, ""), "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function maskByte(position, seed) {
  let v = ((position >>> 0) + 0x9e3779b9) ^ seed ^ JOX_SALT;
  v ^= v >>> 16;
  v = Math.imul(v, 0x7feb352d);
  v ^= v >>> 15;
  v = Math.imul(v, 0x846ca68b);
  v ^= v >>> 16;
  return v & 0xff;
}

export function protectBuffer(bytes, key) {
  const seed = fnv1a(key);
  const out = Buffer.allocUnsafe(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = bytes[i] ^ maskByte(i, seed);
  }
  return out;
}

async function processEntry({ src, dst, key, expectedSha256 }) {
  const plain = await readFile(src);
  if (expectedSha256) {
    const actual = createHash("sha256").update(plain).digest("hex");
    if (actual !== expectedSha256) {
      throw new Error(`sha256 mismatch for ${src}: expected ${expectedSha256}, got ${actual}`);
    }
  }
  const masked = protectBuffer(plain, key);
  await mkdir(dirname(dst), { recursive: true });
  await writeFile(dst, masked);
}

if (!isMainThread) {
  (async () => {
    for (const item of workerData.items) {
      await processEntry(item);
      parentPort.postMessage(1);
    }
  })().catch((err) => {
    setImmediate(() => {
      throw err;
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : null;
  };
  const batchPath = arg("--batch");
  if (!batchPath) {
    const src = arg("--src");
    const dst = arg("--dst");
    const key = arg("--key");
    if (!src || !dst || !key) {
      console.error("Usage: node jox_protect.mjs --batch <tasks.jsonl> [--workers N] | --src <in> --dst <out> --key <key>");
      process.exit(1);
    }
    await processEntry({ src, dst, key });
    return;
  }

  const raw = await readFile(batchPath, "utf8");
  const items = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  if (items.length === 0) {
    console.log("jox_protect: 0 tasks");
    return;
  }

  const workers = Math.max(1, Math.min(Number(arg("--workers")) || availableParallelism(), items.length));
  const buckets = Array.from({ length: workers }, () => []);
  items.forEach((item, index) => buckets[index % workers].push(item));

  let done = 0;
  const selfPath = fileURLToPath(import.meta.url);
  await Promise.all(
    buckets.map(
      (chunk) =>
        new Promise((resolve, reject) => {
          const worker = new Worker(selfPath, { workerData: { items: chunk } });
          worker.on("message", () => {
            done += 1;
            if (done % 1000 === 0 || done === items.length) {
              console.log(`jox_protect: ${done}/${items.length}`);
            }
          });
          worker.on("error", reject);
          worker.on("exit", (code) => {
            if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
            else resolve();
          });
        }),
    ),
  );
}

const isCli = isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
