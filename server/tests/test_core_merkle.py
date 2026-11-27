# SPDX-License-Identifier: AGPL-3.0-or-later
"""T-05 (Python): MTH and PATH match the KAT; for n = 1..64 every proof verifies and fails for another leaf."""
import hashlib

from pasport_server.core import merkle


def h(s: str) -> bytes:
    return bytes.fromhex(s)


def test_kat(vectors):
    m = vectors["merkle"]
    p1, p2, b1 = (h(vectors["packets"][n]["hex"]) for n in ("P1", "P2", "B1"))
    assert merkle.mth([]).hex() == m["mth_empty"]
    assert merkle.mth([b""]).hex() == m["mth_one_empty_leaf"]
    assert merkle.leaf_hash(b1).hex() == m["leaf_B1"]
    assert merkle.mth([p1, b1]).hex() == m["mth_P1_B1"]
    assert merkle.mth([p1, p2, b1]).hex() == m["mth_P1_P2_B1"]
    assert [x.hex() for x in merkle.path(2, [p1, p2, b1])] == m["path_2_P1_P2_B1"]
    assert [x.hex() for x in merkle.path(0, [p1, p2, b1])] == m["path_0_P1_P2_B1"]


def test_day_order_sorts_and_dedupes(vectors):
    p1, p2, b1 = (h(vectors["packets"][n]["hex"]) for n in ("P1", "P2", "B1"))
    assert merkle.day_order([b1, p2, p1, p2]) == [p1, p2, b1]
    assert merkle.mth(merkle.day_order([b1, p1, p2])).hex() == vectors["merkle"]["mth_P1_P2_B1"]


def test_every_proof_for_n_1_to_64():
    for n in range(1, 65):
        leaves = [hashlib.sha256(f"leaf-{n}-{i}".encode()).digest() for i in range(n)]
        root = merkle.mth(leaves)
        for i in range(n):
            proof = merkle.path(i, leaves)
            assert merkle.verify_inclusion(i, n, leaves[i], proof, root), (n, i)
            assert not merkle.verify_inclusion(i, n, b"another leaf", proof, root), (n, i)
            if n > 1:
                assert not merkle.verify_inclusion((i + 1) % n, n, leaves[i], proof, root), (n, i)


def test_out_of_range_index():
    leaves = [b"a", b"b", b"c"]
    root = merkle.mth(leaves)
    assert not merkle.verify_inclusion(3, 3, b"a", merkle.path(0, leaves), root)
    assert not merkle.verify_inclusion(0, 0, b"a", [], root)
