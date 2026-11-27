# SPDX-License-Identifier: AGPL-3.0-or-later
"""T-03: assemble, sign and verify every KAT; each of E-01..E-05 from a deliberately broken variant."""
import hashlib

import pytest

from pasport_server.core import cert as certs
from pasport_server.core import ed25519
from pasport_server.core import packet as packets


def h(s: str) -> bytes:
    return bytes.fromhex(s)


@pytest.fixture(scope="module")
def kat(vectors):
    seeds = {k: h(v["seed"]) for k, v in vectors["seeds"].items()}
    keys = {k: h(v) for k, v in vectors["keys"].items()}
    return seeds, keys


def test_seeds_and_keys(vectors, kat):
    seeds, keys = kat
    for name, entry in vectors["seeds"].items():
        assert hashlib.sha256(entry["label"].encode("ascii")).digest() == seeds[name]
    assert ed25519.public_key(seeds["root"]) == keys["root_pub"]
    assert ed25519.public_key(seeds["station"]) == keys["station_pub"]
    assert ed25519.public_key(seeds["badge"]) == keys["badge_pub"]
    assert certs.root_key_id(keys["root_pub"]) == keys["root_key_id"]


@pytest.mark.parametrize("name,pub", [("station", "station_pub"), ("badge", "badge_pub")])
def test_cert_assembly(vectors, kat, name, pub):
    seeds, keys = kat
    f = vectors["certs"][name]["fields"]
    body = certs.cert_body(f["device_type"], f["flags"], keys[pub], f["site_code"], f["issued_at"],
                           f["interval_s"], f["time_scale"], f["cal_offset_cdb"], keys["root_pub"])
    c = certs.sign_cert(body, seeds["root"])
    assert c.hex() == vectors["certs"][name]["hex"]
    assert certs.verify_cert(c, keys["root_pub"]) is None
    parsed = certs.parse_cert(c)
    assert parsed.device_pub == keys[pub]
    assert parsed.site == f["site_code"]
    assert parsed.cal_offset_cdb == f["cal_offset_cdb"]
    assert parsed.demo and not parsed.outdoor and not parsed.uncalibrated


@pytest.mark.parametrize("name", ["P1", "P2", "B1"])
def test_packet_assembly(vectors, kat, name):
    seeds, keys = kat
    entry = vectors["packets"][name]
    f = entry["fields"]
    device = "station" if f["type"] == packets.TYPE_STATION else "badge"
    linked = (packets.ZERO_HASH if f["linked"] == "zero"
              else packets.packet_hash(h(vectors["packets"]["P1"]["hex"])))
    body = packets.packet_body(f["type"], keys[f"{device}_pub"][:8], f["counter"], f["time"], f["values"], linked)
    p = packets.sign_packet(body, seeds[device])
    assert p.hex() == entry["hex"]
    assert packets.packet_hash(p).hex() == entry["sha256"]
    parsed = packets.parse_packet(p)
    assert parsed.counter == f["counter"] and parsed.time == f["time"]
    assert list(parsed.values) == f["values"]


def test_nan_encoding():
    assert packets.encode_values([None, float("nan"), 1.0, 0.0])[:8] == packets.NAN_F32 * 2


def test_verify_packet_cases(vectors, kat):
    _, keys = kat
    cases = vectors["verify_packet"]["cases"]
    expected_codes = {c["expect"] for c in cases}
    assert expected_codes == {None, "E-01", "E-02", "E-03", "E-04", "E-05"}
    for case in cases:
        cert = h(case["cert"]) if case["cert"] else None
        got = packets.verify_packet(h(case["packet"]), lambda _id, c=cert: c, keys["root_pub"])
        assert got == case["expect"], case["name"]


def test_tampered_b1_is_e05(vectors, kat):
    _, keys = kat
    badge_cert = h(vectors["certs"]["badge"]["hex"])
    tampered = h(vectors["packets"]["B1_tampered"]["hex"])
    assert tampered[18:22].hex() == vectors["packets"]["B1_tampered"]["fields"]["bytes_18_21"]
    assert packets.verify_packet(tampered, lambda _id: badge_cert, keys["root_pub"]) == "E-05"


def test_get_cert_receives_device_id(vectors, kat):
    _, keys = kat
    by_id = {h(vectors["certs"][n]["hex"])[4:12]: h(vectors["certs"][n]["hex"]) for n in ("station", "badge")}
    for name in ("P1", "P2", "B1"):
        assert packets.verify_packet(h(vectors["packets"][name]["hex"]), by_id.get, keys["root_pub"]) is None


def test_every_single_byte_flip_is_rejected(vectors, kat):
    _, keys = kat
    by_id = {h(vectors["certs"][n]["hex"])[4:12]: h(vectors["certs"][n]["hex"]) for n in ("station", "badge")}
    b1 = h(vectors["packets"]["B1"]["hex"])
    for i in range(len(b1)):
        flipped = b1[:i] + bytes([b1[i] ^ 0x01]) + b1[i + 1:]
        assert packets.verify_packet(flipped, by_id.get, keys["root_pub"]) is not None, i
