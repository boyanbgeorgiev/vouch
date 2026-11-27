// SPDX-License-Identifier: AGPL-3.0-or-later
// K-03 Merkle tree of a day (SPEC §5.4): RFC 6962 §2.1 MTH and PATH, RFC 9162 §2.1.3.2 verification.
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, compareBytes, concatBytes, equalBytes, view } from "./bytes";

const LEAF = Uint8Array.of(0x00);
const NODE = Uint8Array.of(0x01);

export function leafHash(data: Uint8Array): Uint8Array {
  return sha256(concatBytes(LEAF, data));
}

export function nodeHash(left: Uint8Array, right: Uint8Array): Uint8Array {
  return sha256(concatBytes(NODE, left, right));
}

/** Largest power of two strictly smaller than n (n >= 2). */
function split(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** Merkle Tree Hash of the leaf data, in the given order. */
export function mth(leaves: ReadonlyArray<Uint8Array>): Uint8Array {
  const n = leaves.length;
  if (n === 0) return sha256(new Uint8Array(0));
  if (n === 1) return leafHash(leaves[0]!);
  const k = split(n);
  return nodeHash(mth(leaves.slice(0, k)), mth(leaves.slice(k)));
}

/** Audit path for leaf m (RFC 6962 §2.1.1), leaf side first. */
export function path(m: number, leaves: ReadonlyArray<Uint8Array>): Uint8Array[] {
  const n = leaves.length;
  if (!(m >= 0 && m < n)) throw new RangeError("leaf index outside the tree");
  if (n === 1) return [];
  const k = split(n);
  if (m < k) return [...path(m, leaves.slice(0, k)), mth(leaves.slice(k))];
  return [...path(m - k, leaves.slice(k)), mth(leaves.slice(0, k))];
}

/** RFC 9162 §2.1.3.2: true if leafData sits at leafIndex in a tree of treeSize with this root. */
export function verifyInclusion(
  leafIndex: number,
  treeSize: number,
  leafData: Uint8Array,
  auditPath: ReadonlyArray<Uint8Array>,
  root: Uint8Array,
): boolean {
  if (!(leafIndex >= 0 && leafIndex < treeSize)) return false;
  let fn = leafIndex;
  let sn = treeSize - 1;
  let r = leafHash(leafData);
  for (const p of auditPath) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      while (fn !== 0 && fn % 2 === 0) {
        fn = Math.floor(fn / 2);
        sn = Math.floor(sn / 2);
      }
    } else {
      r = nodeHash(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && equalBytes(r, root);
}

/**
 * Leaf order of a day: (type, device_id bytewise, counter); identical packets count once.
 * Two different packets with the same (device_id, counter) both stay: that is E-09, found elsewhere.
 */
export function dayOrder(packets: Iterable<Uint8Array>): Uint8Array[] {
  const unique = new Map<string, Uint8Array>();
  for (const p of packets) unique.set(bytesToHex(p), p);
  return [...unique.values()].sort(
    (a, b) =>
      a[1]! - b[1]! ||
      compareBytes(a.slice(2, 10), b.slice(2, 10)) ||
      view(a).getUint32(10, true) - view(b).getUint32(10, true) ||
      compareBytes(a, b),
  );
}
