// SPDX-License-Identifier: AGPL-3.0-or-later
// D-08 password backup of the wallet (SHOULD, F-23, SPEC §4.8):
// "PBK1" ‖ salt(16) ‖ log2N ‖ r ‖ p ‖ nonce(24) ‖ XChaCha20-Poly1305(key, nonce, aad = first 23 bytes, gzip(JSON)).
// The caller exports every IndexedDB table except inbox_token and the X25519 key.
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { scryptAsync } from "@noble/hashes/scrypt";
import { randomBytes } from "@noble/hashes/utils";
import { concatBytes, equalBytes, utf8ToBytes } from "./bytes";
import { gunzip, gzip } from "./compress";

export const BACKUP_MAGIC = utf8ToBytes("PBK1");
const HEAD = 23;
const NONCE = 24;
const TAG = 16;
const MAX_PLAINTEXT = 64 * 1024 * 1024;

export class BackupError extends Error {}

/** scrypt over the NFKC-normalized password: N = 2^log2N, r, p, 32 bytes (D-03). */
export function backupKey(password: string, salt: Uint8Array, log2N = 15, r = 8, p = 1): Promise<Uint8Array> {
  return scryptAsync(utf8ToBytes(password.normalize("NFKC")), salt, { N: 2 ** log2N, r, p, dkLen: 32 });
}

export async function exportBackup(json: string, password: string, opts: { salt?: Uint8Array; nonce?: Uint8Array } = {}): Promise<Uint8Array> {
  const salt = opts.salt ?? randomBytes(16);
  const nonce = opts.nonce ?? randomBytes(NONCE);
  if (salt.length !== 16 || nonce.length !== NONCE) throw new BackupError("salt is 16 bytes, nonce 24");
  const head = concatBytes(BACKUP_MAGIC, salt, Uint8Array.of(15, 8, 1));
  const key = await backupKey(password, salt);
  return concatBytes(head, nonce, xchacha20poly1305(key, nonce, head).encrypt(await gzip(utf8ToBytes(json))));
}

/** The JSON export inside. Throws BackupError for a wrong password or a damaged file. */
export async function importBackup(file: Uint8Array, password: string): Promise<string> {
  if (file.length < HEAD + NONCE + TAG || !equalBytes(file.slice(0, 4), BACKUP_MAGIC)) throw new BackupError("not a PBK1 backup");
  const [log2N, r, p] = [file[20]!, file[21]!, file[22]!];
  if (log2N < 10 || log2N > 20 || r < 1 || r > 16 || p < 1 || p > 4) throw new BackupError("unsupported scrypt parameters");
  const head = file.slice(0, HEAD);
  const key = await backupKey(password, file.slice(4, 20), log2N, r, p);
  let packed: Uint8Array;
  try {
    packed = xchacha20poly1305(key, file.slice(HEAD, HEAD + NONCE), head).decrypt(file.slice(HEAD + NONCE));
  } catch {
    throw new BackupError("wrong password or damaged file");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await gunzip(packed, MAX_PLAINTEXT));
  } catch {
    throw new BackupError("damaged backup");
  }
}
