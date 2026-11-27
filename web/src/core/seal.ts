// SPDX-License-Identifier: AGPL-3.0-or-later
// D-06 sealed envelope from the badge (SHOULD, F-09, SPEC §4.6): only the wallet can read the values.
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { x25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { concatBytes, equalBytes, utf8ToBytes } from "./bytes";
import { PACKET_LEN } from "./packet";

export const SEAL_MAGIC = utf8ToBytes("PSE1");
export const SEALED_LEN = 214;

export class SealError extends Error {}

/** key = BLAKE2b-256(shared ‖ eph_pub ‖ wallet_pub) */
export function sealKey(shared: Uint8Array, ephPub: Uint8Array, walletPub: Uint8Array): Uint8Array {
  return blake2b(concatBytes(shared, ephPub, walletPub), { dkLen: 32 });
}

export function walletPublicKey(walletSk: Uint8Array): Uint8Array {
  return x25519.getPublicKey(walletSk);
}

/** The badge's side, for test vectors and simulators: a fresh eph_sk and nonce per packet. */
export function sealPacket(packet: Uint8Array, walletPub: Uint8Array, ephSk: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (packet.length !== PACKET_LEN || nonce.length !== 24) throw new SealError("packet is 130 bytes, nonce 24");
  const ephPub = x25519.getPublicKey(ephSk);
  const key = sealKey(x25519.getSharedSecret(ephSk, walletPub), ephPub, walletPub);
  const head = concatBytes(SEAL_MAGIC, packet.slice(2, 10));
  return concatBytes(head, ephPub, nonce, xchacha20poly1305(key, nonce, head).encrypt(packet));
}

/** The wallet's side: the 130-byte packet inside, whose signature is then checked with K-02. */
export function openSealed(envelope: Uint8Array, walletSk: Uint8Array): Uint8Array {
  if (envelope.length !== SEALED_LEN || !equalBytes(envelope.slice(0, 4), SEAL_MAGIC)) throw new SealError("not a PSE1 envelope");
  const head = envelope.slice(0, 12);
  const ephPub = envelope.slice(12, 44);
  const nonce = envelope.slice(44, 68);
  const walletPub = x25519.getPublicKey(walletSk);
  let packet: Uint8Array;
  try {
    const key = sealKey(x25519.getSharedSecret(walletSk, ephPub), ephPub, walletPub);
    packet = xchacha20poly1305(key, nonce, head).decrypt(envelope.slice(68));
  } catch {
    throw new SealError("cannot open the envelope");
  }
  if (!equalBytes(packet.slice(2, 10), envelope.slice(4, 12))) throw new SealError("device_id differs from the packet");
  return packet;
}
