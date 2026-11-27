// SPDX-License-Identifier: AGPL-3.0-or-later
// Plain Ed25519 (RFC 8032, SHA-512) over context ‖ bytes (SPEC §4.3). Not Ed25519ctx, not Ed25519ph.
import { ed25519 } from "@noble/curves/ed25519";

/** 32-byte public key of a 32-byte seed. */
export function publicKey(seed: Uint8Array): Uint8Array {
  return ed25519.getPublicKey(seed);
}

/** 64-byte deterministic signature. Only used for test vectors, simulators and the demo panel. */
export function sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
  return ed25519.sign(message, seed);
}

/**
 * Strict RFC 8032 verification, the same answer as `cryptography` and Monocypher (R-04).
 * noble's default is ZIP-215, which accepts more signatures, hence `zip215: false` (CLAUDE.md rule 5).
 */
export function verifySignature(pub: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (pub.length !== 32 || signature.length !== 64) return false;
  try {
    return ed25519.verify(signature, message, pub, { zip215: false });
  } catch {
    return false;
  }
}
