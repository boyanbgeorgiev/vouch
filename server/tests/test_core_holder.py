# SPDX-License-Identifier: AGPL-3.0-or-later
"""T-24 / T-25 (docs/spec-addendum-holder.md §8): D-09 holder attestation, holder_commit and the card text."""
import pytest

from pasport_server.core import ed25519
from pasport_server.core import holder


def h(s: str) -> bytes:
    return bytes.fromhex(s)


@pytest.fixture(scope="module")
def d09(vectors):
    return vectors["d09"]


def test_commit_att_and_card_match_the_kat(vectors, d09):
    root_seed, root_pub = h(vectors["seeds"]["root"]["seed"]), h(vectors["keys"]["root_pub"])
    badge_id = h(vectors["keys"]["badge_pub"])[:8]
    salt = h(d09["salt"]["first_16_of_sha256"])
    assert holder.normalize_name(d09["name"]) == d09["name_normalized"] == "ИВАН ПЕТРОВ"
    assert holder.name_bytes(d09["name"]).hex() == d09["name_utf8"]
    commit = holder.holder_commit(salt, d09["name"])
    assert commit.hex() == d09["holder_commit"]
    att = holder.sign_att(holder.att_body(holder.FLAG_DEMO, badge_id, commit, "SYNDDEMO", d09["issued_at"], root_pub),
                          root_seed)
    assert att.hex() == d09["att"]
    assert holder.verify_att(att, root_pub) is None
    parsed = holder.parse_att(att)
    assert parsed.badge_id == badge_id and parsed.demo and parsed.issuer == "SYNDDEMO"
    assert parsed.issued_at == d09["issued_at"]
    assert holder.card_text(att, salt, d09["name"]) == d09["card"]


def test_normalisation_cases(d09):
    for raw, expected in d09["normalize"]:
        assert holder.normalize_name(raw) == expected
    # what the doctor types: case and spacing do not matter
    salt = h(d09["salt"]["first_16_of_sha256"])
    assert holder.holder_commit(salt, "  иван   ПЕТРОВ ").hex() == d09["holder_commit"]
    assert holder.holder_commit(salt, d09["wrong_name"]).hex() == d09["wrong_name_commit"] != d09["holder_commit"]


def test_e14_cases(vectors, d09):
    root_pub = h(vectors["keys"]["root_pub"])
    att = h(d09["att"])

    def with_byte(i: int, v: int) -> bytes:
        return att[:i] + bytes([v]) + att[i + 1:]

    assert holder.verify_att(h(d09["att_other_root"]), root_pub) == "E-14"   # root_key_id right, wrong signer
    assert holder.verify_att(att, ed25519.public_key(bytes(32))) == "E-14"    # another root
    assert holder.verify_att(att[:129], root_pub) == "E-14"
    assert holder.verify_att(with_byte(0, 2), root_pub) == "E-14"            # version
    assert holder.verify_att(with_byte(1, 2), root_pub) == "E-14"            # type
    assert holder.verify_att(with_byte(64, 1), root_pub) == "E-14"           # reserved
    assert holder.verify_att(with_byte(4, att[4] ^ 1), root_pub) == "E-14"   # another badge_id
    assert holder.verify_att(with_byte(12, att[12] ^ 1), root_pub) == "E-14"  # another commitment


def test_input_limits():
    salt = bytes(16)
    with pytest.raises(ValueError):
        holder.holder_commit(salt, "   ")
    with pytest.raises(ValueError):
        holder.holder_commit(salt, "А" * 61)  # 122 bytes
    with pytest.raises(ValueError):
        holder.holder_commit(bytes(15), "ИВАН")
    with pytest.raises(ValueError):
        holder.encode_issuer("synd-1")
