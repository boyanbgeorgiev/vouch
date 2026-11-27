// SPDX-License-Identifier: AGPL-3.0-or-later
// D-05 encrypted share (SPEC §4.5), the share URL of D-07 and K-06 step 0. The key never reaches a server:
// it only lives after "#" in the address and in the QR (decision 7 in SPEC §2.5).
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { randomBytes } from "@noble/hashes/utils";
import { base64UrlToBytes, bytesToBase64Url, concatBytes, equalBytes, utf8ToBytes } from "./bytes";
import { CompressError, gunzip, gzip, gzipSupported } from "./compress";

export { gzipSupported };

export const SHARE_MAGIC = utf8ToBytes("PSH1");
export const SHARE_FLAG_GZIP = 1;
export const SHARE_MAX_BYTES = 2 * 1024 * 1024;
/** cap on the decompressed bundle, so a small share cannot inflate without bound */
export const SHARE_MAX_PLAINTEXT = 16 * 1024 * 1024;
const HEAD = 5;
const NONCE = 24;
const TAG = 16;

/** Anything wrong with a share: K-06 reports it as E-11. */
export class ShareError extends Error {}

export function newShareKey(): Uint8Array {
  return randomBytes(32);
}

/** D-05 envelope of the D-04 text. gzip when the browser can (flag bit 0). */
export async function sealShare(
  plaintext: string,
  key: Uint8Array,
  opts: { nonce?: Uint8Array; gzip?: boolean } = {},
): Promise<Uint8Array> {
  if (key.length !== 32) throw new ShareError("share key is 32 bytes");
  const nonce = opts.nonce ?? randomBytes(NONCE);
  const useGzip = opts.gzip ?? gzipSupported();
  let data = utf8ToBytes(plaintext);
  if (useGzip) data = await gzip(data);
  const head = concatBytes(SHARE_MAGIC, Uint8Array.of(useGzip ? SHARE_FLAG_GZIP : 0));
  const envelope = concatBytes(head, nonce, xchacha20poly1305(key, nonce, head).encrypt(data));
  if (envelope.length > SHARE_MAX_BYTES) throw new ShareError("share larger than 2 MiB");
  return envelope;
}

/** K-06 step 0 after the download: decrypt (and gunzip) the envelope. Throws ShareError (E-11). */
export async function openShare(envelope: Uint8Array, key: Uint8Array): Promise<string> {
  if (key.length !== 32) throw new ShareError("share key is 32 bytes");
  if (envelope.length < HEAD + NONCE + TAG || envelope.length > SHARE_MAX_BYTES) throw new ShareError("bad share size");
  if (!equalBytes(envelope.slice(0, 4), SHARE_MAGIC)) throw new ShareError("not a PSH1 share");
  const flags = envelope[4]!;
  if ((flags & ~SHARE_FLAG_GZIP) !== 0) throw new ShareError("unknown share flags");
  let data: Uint8Array;
  try {
    data = xchacha20poly1305(key, envelope.slice(HEAD, HEAD + NONCE), envelope.slice(0, HEAD)).decrypt(envelope.slice(HEAD + NONCE));
  } catch {
    throw new ShareError("decryption failed");
  }
  if (flags & SHARE_FLAG_GZIP) {
    if (!gzipSupported()) throw new ShareError("this browser cannot gunzip");
    try {
      data = await gunzip(data, SHARE_MAX_PLAINTEXT);
    } catch (e) {
      throw new ShareError(e instanceof CompressError ? e.message : "gunzip failed");
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new ShareError("share is not UTF-8");
  }
}

/** D-07: https://<PUBLIC_HOST>/v#s=<share_id>&k=<key base64url>. */
export function shareUrl(origin: string, shareId: string, key: Uint8Array): string {
  return `${origin.replace(/\/+$/, "")}/v#s=${shareId}&k=${bytesToBase64Url(key)}`;
}

/** Reads `#s=…&k=…`; null if it is not a share address. share_id is 22 base64url characters, the key 43. */
export function parseShareFragment(hash: string): { shareId: string; key: Uint8Array } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const shareId = params.get("s") ?? "";
  const k = params.get("k") ?? "";
  if (!/^[A-Za-z0-9_-]{22}$/.test(shareId) || !/^[A-Za-z0-9_-]{43}$/.test(k)) return null;
  const key = base64UrlToBytes(k);
  return key.length === 32 ? { shareId, key } : null;
}
