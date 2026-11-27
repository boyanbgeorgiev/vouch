// SPDX-License-Identifier: AGPL-3.0-or-later
// gzip through the browser's CompressionStream (D-05, D-08), with a cap on what a gunzip may produce.
import { concatBytes } from "./bytes";

export class CompressError extends Error {}

export function gzipSupported(): boolean {
  return typeof CompressionStream === "function" && typeof DecompressionStream === "function";
}

async function pipe(data: Uint8Array, transform: GenericTransformStream, limit: number): Promise<Uint8Array> {
  const reader = new Blob([new Uint8Array(data)]).stream().pipeThrough(transform).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new CompressError("output too large");
    }
    parts.push(value);
  }
  return concatBytes(...parts);
}

export function gzip(data: Uint8Array): Promise<Uint8Array> {
  return pipe(data, new CompressionStream("gzip"), Number.MAX_SAFE_INTEGER);
}

/** Throws CompressError on bad input or when the output passes `limit` bytes. */
export async function gunzip(data: Uint8Array, limit: number): Promise<Uint8Array> {
  try {
    return await pipe(data, new DecompressionStream("gzip"), limit);
  } catch (e) {
    throw e instanceof CompressError ? e : new CompressError("gunzip failed");
  }
}
