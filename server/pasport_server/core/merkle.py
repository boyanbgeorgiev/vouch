# SPDX-License-Identifier: AGPL-3.0-or-later
"""K-03 Merkle tree of a day (SPEC §5.4): RFC 6962 §2.1 MTH and PATH, RFC 9162 §2.1.3.2 verification."""
import hashlib
import struct
from typing import Iterable, List, Sequence


def _sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def leaf_hash(data: bytes) -> bytes:
    return _sha256(b"\x00" + data)


def node_hash(left: bytes, right: bytes) -> bytes:
    return _sha256(b"\x01" + left + right)


def _split(n: int) -> int:
    """Largest power of two strictly smaller than n (n >= 2)."""
    k = 1
    while k << 1 < n:
        k <<= 1
    return k


def mth(leaves: Sequence[bytes]) -> bytes:
    """Merkle Tree Hash of the leaf data, in the given order."""
    n = len(leaves)
    if n == 0:
        return _sha256(b"")
    if n == 1:
        return leaf_hash(leaves[0])
    k = _split(n)
    return node_hash(mth(leaves[:k]), mth(leaves[k:]))


def path(m: int, leaves: Sequence[bytes]) -> List[bytes]:
    """Audit path for leaf m (RFC 6962 §2.1.1), leaf-side first."""
    n = len(leaves)
    if not 0 <= m < n:
        raise IndexError("leaf index outside the tree")
    if n == 1:
        return []
    k = _split(n)
    if m < k:
        return path(m, leaves[:k]) + [mth(leaves[k:])]
    return path(m - k, leaves[k:]) + [mth(leaves[:k])]


def verify_inclusion(leaf_index: int, tree_size: int, leaf_data: bytes, audit_path: Sequence[bytes], root: bytes) -> bool:
    """RFC 9162 §2.1.3.2: True if leaf_data sits at leaf_index in a tree of tree_size with this root."""
    if not 0 <= leaf_index < tree_size:
        return False
    fn, sn = leaf_index, tree_size - 1
    r = leaf_hash(leaf_data)
    for p in audit_path:
        if sn == 0:
            return False
        if fn & 1 or fn == sn:
            r = node_hash(p, r)
            while fn != 0 and not fn & 1:
                fn >>= 1
                sn >>= 1
        else:
            r = node_hash(r, p)
        fn >>= 1
        sn >>= 1
    return sn == 0 and r == root


def day_order(packets: Iterable[bytes]) -> List[bytes]:
    """Leaf order of a day: sort by (type, device_id bytewise, counter); identical packets count once.

    Two different packets with the same (device_id, counter) both stay; that is E-09, found elsewhere.
    """
    unique = set(packets)
    return sorted(unique, key=lambda p: (p[1], p[2:10], struct.unpack_from("<I", p, 10)[0], p))
