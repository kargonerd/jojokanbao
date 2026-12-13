/**
 * expo-crypto's native digest() only accepts a TypedArray on Android and iOS.
 * Passing an ArrayBuffer fails at the bridge with "no ArrayBuffer attached".
 */
export async function digestSha256Hex(bytes: Uint8Array): Promise<string> {
  const Crypto = await import("expo-crypto");
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes.slice());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
