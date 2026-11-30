import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as unknown[]);
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA256" },
  digest: async (_algorithm: string, data: Uint8Array) => {
    calls.push(data);
    // The Android/iOS bridge only accepts a TypedArray, an ArrayBuffer fails here.
    if (!(data instanceof Uint8Array)) throw new Error(`[digest] Cannot convert '${Object.prototype.toString.call(data)}' to a Kotlin type. no ArrayBuffer attached`);
    const digest = createHash("sha256").update(data).digest();
    return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
  },
}));

import { digestSha256Hex } from "./digest";

it("hashes book bytes as the TypedArray the native digest bridge accepts", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  await expect(digestSha256Hex(bytes)).resolves.toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(calls[0]).toBeInstanceOf(Uint8Array);
  expect(calls[0]).toEqual(bytes);
});

it("hashes only the visible bytes of a subarray view", async () => {
  const view = new Uint8Array([0, 0, 1, 2, 3, 0]).subarray(2, 5);
  await expect(digestSha256Hex(view)).resolves.toBe(createHash("sha256").update(new Uint8Array([1, 2, 3])).digest("hex"));
});
