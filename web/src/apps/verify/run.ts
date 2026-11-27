// SPDX-License-Identifier: AGPL-3.0-or-later
// K-06 on a decrypted bundle with the embedded root. Runs in the worker, or on the page if workers are unavailable.
import { api } from "../../api";
import { type BundleResult, type TsaSignatureCheck, verifyBundle } from "../../core/bundle";
import { bytesToBase64Url, bytesToHex, hexToBytes } from "../../core/bytes";
import { ROOT_PUB_HEX } from "../../core/root_pub";
import { verifyTokenSignature } from "../../core/tsa";

/** F-28: the token's signature and chain in the browser; if that fails, the relay's check and W-10; else E-08. */
async function checkToken(token: { tsa: string; der: Uint8Array }, root: Uint8Array): Promise<TsaSignatureCheck> {
  if (await verifyTokenSignature(token.der)) return "browser";
  try {
    const r = await api.tsaVerify(bytesToHex(root), bytesToBase64Url(token.der));
    return r.ok ? "server" : "failed";
  } catch {
    return "failed";
  }
}

export function verifyJson(json: string, onProgress?: (done: number, total: number) => void): Promise<BundleResult> {
  return verifyBundle(json, { rootPub: hexToBytes(ROOT_PUB_HEX), checkTsaSignature: checkToken, onProgress });
}
