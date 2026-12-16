/**
 * Computes a partial SHA-256 identity hash over the first 4 KB, middle 4 KB,
 * and last 4 KB of a binary file (plus its byte length), using Web Crypto API
 * (`crypto.subtle.digest`) so it is 100% mobile-safe and fast on large books.
 */
export async function computePartialHash8kb(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  const totalLen = bytes.byteLength;
  const chunkSize = 4096;

  let combined: Uint8Array;
  if (totalLen <= chunkSize * 3) {
    combined = new Uint8Array(8 + totalLen);
    new DataView(combined.buffer).setFloat64(0, totalLen, false);
    combined.set(bytes, 8);
  } else {
    combined = new Uint8Array(8 + chunkSize * 3);
    new DataView(combined.buffer).setFloat64(0, totalLen, false);
    const midStart = Math.max(0, Math.floor((totalLen - chunkSize) / 2));
    const endStart = Math.max(0, totalLen - chunkSize);
    combined.set(bytes.subarray(0, chunkSize), 8);
    combined.set(bytes.subarray(midStart, midStart + chunkSize), 8 + chunkSize);
    combined.set(bytes.subarray(endStart, endStart + chunkSize), 8 + chunkSize * 2);
  }

  const digest = await crypto.subtle.digest("SHA-256", combined.buffer as ArrayBuffer);
  const hashArr = Array.from(new Uint8Array(digest));
  const hex = hashArr.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex.slice(0, 32)}`;
}

export function generateAnchorId(prefix: "hl" | "snip" | "bm" = "hl"): string {
  const randomBytes = new Uint8Array(6);
  crypto.getRandomValues(randomBytes);
  const hex = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}-${hex}`;
}
