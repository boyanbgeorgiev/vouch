#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Builds spec/vectors.json (and its C copy firmware/test/test_core/kat_vectors.h) from the KAT seeds of SPEC §12.1 (F-33).

  python tools/make_vectors.py           write spec/vectors.json
  python tools/make_vectors.py --check   V0.1: recompute, then compare with spec/vectors.json
                                         and with every value in SPEC.md §12.1, byte for byte

Only names and OK/FAIL are printed, never values.
"""
import argparse
import base64
import hashlib
import json
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305  # noqa: E402

from pasport_server.core import cert as certs  # noqa: E402
from pasport_server.core import ed25519, holder, merkle  # noqa: E402
from pasport_server.core import packet as packets  # noqa: E402

SPEC_MD = ROOT / "spec" / "SPEC.md"
VECTORS_JSON = ROOT / "spec" / "vectors.json"
C_HEADER = ROOT / "firmware" / "test" / "test_core" / "kat_vectors.h"

ISSUED_AT = 1795856400  # 2026-11-28T09:00:00Z
T0 = 1795860000         # 2026-11-28T10:00:00Z


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def kat_seed(label: str) -> bytes:
    """seed = SHA-256(ASCII label), no trailing NUL."""
    return sha256(label.encode("ascii"))


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


# XChaCha20-Poly1305 (D-05, D-06): HChaCha20 subkey, then IETF ChaCha20-Poly1305 with nonce 0^4 ‖ nonce[16:24].
# `cryptography` has no XChaCha, and SPEC §10.2 allows no other Python crypto library.

def _hchacha20(key: bytes, nonce16: bytes) -> bytes:
    def rotl(v: int, c: int) -> int:
        return ((v << c) & 0xFFFFFFFF) | (v >> (32 - c))

    def quarter(s: list, a: int, b: int, c: int, d: int) -> None:
        s[a] = (s[a] + s[b]) & 0xFFFFFFFF; s[d] = rotl(s[d] ^ s[a], 16)
        s[c] = (s[c] + s[d]) & 0xFFFFFFFF; s[b] = rotl(s[b] ^ s[c], 12)
        s[a] = (s[a] + s[b]) & 0xFFFFFFFF; s[d] = rotl(s[d] ^ s[a], 8)
        s[c] = (s[c] + s[d]) & 0xFFFFFFFF; s[b] = rotl(s[b] ^ s[c], 7)

    s = list(struct.unpack("<4I", b"expand 32-byte k") + struct.unpack("<8I", key) + struct.unpack("<4I", nonce16))
    for _ in range(10):
        quarter(s, 0, 4, 8, 12); quarter(s, 1, 5, 9, 13); quarter(s, 2, 6, 10, 14); quarter(s, 3, 7, 11, 15)
        quarter(s, 0, 5, 10, 15); quarter(s, 1, 6, 11, 12); quarter(s, 2, 7, 8, 13); quarter(s, 3, 4, 9, 14)
    return struct.pack("<8I", *(s[0:4] + s[12:16]))


def xchacha20poly1305_encrypt(key: bytes, nonce24: bytes, aad: bytes, plaintext: bytes) -> bytes:
    """ciphertext ‖ tag(16)."""
    return ChaCha20Poly1305(_hchacha20(key, nonce24[:16])).encrypt(b"\x00" * 4 + nonce24[16:], plaintext, aad)


def x25519_pub(sk: bytes) -> bytes:
    return X25519PrivateKey.from_private_bytes(sk).public_key().public_bytes_raw()


def build() -> dict:
    labels = {"root": "pasport-kat-root", "station": "pasport-kat-station", "badge": "pasport-kat-badge"}
    seeds = {name: kat_seed(label) for name, label in labels.items()}
    root_pub = ed25519.public_key(seeds["root"])
    station_pub = ed25519.public_key(seeds["station"])
    badge_pub = ed25519.public_key(seeds["badge"])

    station_cert = certs.sign_cert(
        certs.cert_body(packets.TYPE_STATION, certs.FLAG_DEMO, station_pub, "BURGAS01", ISSUED_AT, 10, 60, 0, root_pub),
        seeds["root"])
    badge_cert = certs.sign_cert(
        certs.cert_body(packets.TYPE_BADGE, certs.FLAG_DEMO, badge_pub, "", ISSUED_AT, 10, 60, 12000, root_pub),
        seeds["root"])

    station_id, badge_id = station_pub[:8], badge_pub[:8]
    p1 = packets.sign_packet(
        packets.packet_body(packets.TYPE_STATION, station_id, 1, T0, (40.0, 27.0, 33.0, 60.0)), seeds["station"])
    p2 = packets.sign_packet(
        packets.packet_body(packets.TYPE_STATION, station_id, 2, T0 + 10, (40.5, 27.25, 33.0, 60.0)), seeds["station"])
    b1 = packets.sign_packet(
        packets.packet_body(packets.TYPE_BADGE, badge_id, 1, T0, (94.0, 101.5, 10.0, 0.0), sha256(p1)), seeds["badge"])
    b1_tampered = b1[:18] + struct.pack("<f", 84.0) + b1[22:]

    day = [p1, p2, b1]

    # D-06 sealed envelope of B1
    wallet_label, eph_label, nonce_label = "pasport-kat-wallet-x25519", "pasport-kat-eph", "pasport-kat-nonce"
    wallet_sk, eph_sk = kat_seed(wallet_label), kat_seed(eph_label)
    wallet_pub, eph_pub = x25519_pub(wallet_sk), x25519_pub(eph_sk)
    shared = X25519PrivateKey.from_private_bytes(eph_sk).exchange(X25519PublicKey.from_public_bytes(wallet_pub))
    env_key = hashlib.blake2b(shared + eph_pub + wallet_pub, digest_size=32).digest()
    env_nonce = sha256(nonce_label.encode("ascii"))[:24]
    env_head = b"PSE1" + badge_id + eph_pub + env_nonce
    envelope = env_head + xchacha20poly1305_encrypt(env_key, env_nonce, env_head[:12], b1)

    # D-05 encrypted share
    share_key_label, share_nonce_label = "pasport-kat-share-key", "pasport-kat-share-nonce"
    share_key = kat_seed(share_key_label)
    share_nonce = sha256(share_nonce_label.encode("ascii"))[:24]
    share_plain = b'{"fmt":"pasport.bundle.v1"}'
    share_head = b"PSH1" + b"\x00" + share_nonce
    share_env = share_head + xchacha20poly1305_encrypt(share_key, share_nonce, share_head[:5], share_plain)

    # Extra K-02 cases for T-03 / T-04 (not in SPEC §12.1; expected codes follow K-02 step order).
    other_seed = kat_seed("pasport-kat-other-root")
    other_pub = ed25519.public_key(other_seed)
    station_body = certs.cert_body(
        packets.TYPE_STATION, certs.FLAG_DEMO, station_pub, "BURGAS01", ISSUED_AT, 10, 60, 0, root_pub)
    cert_other_root = certs.sign_cert(
        certs.cert_body(packets.TYPE_STATION, certs.FLAG_DEMO, station_pub, "BURGAS01", ISSUED_AT, 10, 60, 0, other_pub),
        other_seed)
    cert_forged_sig = certs.sign_cert(station_body, other_seed)
    cert_bad_timing = certs.sign_cert(
        certs.cert_body(packets.TYPE_STATION, certs.FLAG_DEMO, station_pub, "BURGAS01", ISSUED_AT, 60, 60, 0, root_pub),
        seeds["root"])
    p_unaligned = packets.sign_packet(
        packets.packet_body(packets.TYPE_STATION, station_id, 3, T0 + 5, (40.0, 27.0, 33.0, 60.0)), seeds["station"])

    def with_byte(p: bytes, i: int, v: int) -> bytes:
        return p[:i] + bytes([v]) + p[i + 1:]

    # D-09 holder attestation (docs/spec-addendum-holder.md §8; not in SPEC §12.1)
    holder_salt = sha256(b"pasport-kat-holder-salt")[:16]
    holder_name = "Иван Петров"
    commit = holder.holder_commit(holder_salt, holder_name)
    att = holder.sign_att(holder.att_body(holder.FLAG_DEMO, badge_id, commit, "SYNDDEMO", ISSUED_AT, root_pub),
                          seeds["root"])
    att_other_root = holder.sign_att(
        holder.att_body(holder.FLAG_DEMO, badge_id, commit, "SYNDDEMO", ISSUED_AT, root_pub), other_seed)
    names = ["  иван   петров ", "Иван\u00a0Петров", "Ivan\tPetrov", "e\u0301milie", "straße", "Йордан Юлиянов-Щерев"]

    cases = [
        ("P1 valid", p1, station_cert, None),
        ("P2 valid", p2, station_cert, None),
        ("B1 valid", b1, badge_cert, None),
        ("length 129", p1[:129], station_cert, "E-01"),
        ("version 2", with_byte(p1, 0, 2), station_cert, "E-01"),
        ("type 3", with_byte(p1, 1, 3), station_cert, "E-01"),
        ("no certificate", p1, None, "E-02"),
        ("certificate from another root", p1, cert_other_root, "E-03"),
        ("root_key_id right, signature from another root", p1, cert_forged_sig, "E-03"),
        ("certificate of another device", p1, badge_cert, "E-03"),
        ("type byte changed to badge", with_byte(p1, 1, 2), station_cert, "E-04"),
        ("DEMO with interval_s 60", p1, cert_bad_timing, "E-04"),
        ("B1 with v0 = 84.0, old signature", b1_tampered, badge_cert, "E-05"),
        ("validly signed, time not aligned", p_unaligned, station_cert, "E-01"),
    ]

    return {
        "spec": "SPEC v1 §12.1",
        "generator": "tools/make_vectors.py",
        "note": "Every hex string is lower case and unbroken. Seeds are public test values, never real keys.",
        "seeds": {name: {"label": labels[name], "seed": seeds[name].hex()} for name in labels},
        "keys": {
            "root_pub": root_pub.hex(),
            "root_key_id": certs.root_key_id(root_pub).hex(),
            "station_pub": station_pub.hex(),
            "badge_pub": badge_pub.hex(),
        },
        "times": {"issued_at": ISSUED_AT, "t0": T0},
        "certs": {
            "station": {
                "fields": {"device_type": 1, "flags": certs.FLAG_DEMO, "site_code": "BURGAS01", "issued_at": ISSUED_AT,
                           "interval_s": 10, "time_scale": 60, "cal_offset_cdb": 0},
                "hex": station_cert.hex(),
            },
            "badge": {
                "fields": {"device_type": 2, "flags": certs.FLAG_DEMO, "site_code": "", "issued_at": ISSUED_AT,
                           "interval_s": 10, "time_scale": 60, "cal_offset_cdb": 12000},
                "hex": badge_cert.hex(),
            },
        },
        "packets": {
            "P1": {"fields": {"type": 1, "counter": 1, "time": T0, "values": [40.0, 27.0, 33.0, 60.0], "linked": "zero"},
                   "hex": p1.hex(), "sha256": sha256(p1).hex()},
            "P2": {"fields": {"type": 1, "counter": 2, "time": T0 + 10, "values": [40.5, 27.25, 33.0, 60.0],
                              "linked": "zero"},
                   "hex": p2.hex(), "sha256": sha256(p2).hex()},
            "B1": {"fields": {"type": 2, "counter": 1, "time": T0, "values": [94.0, 101.5, 10.0, 0.0],
                              "linked": "sha256(P1)"},
                   "hex": b1.hex(), "sha256": sha256(b1).hex()},
            "B1_tampered": {"fields": {"v0": 84.0, "bytes_18_21": struct.pack("<f", 84.0).hex()},
                            "hex": b1_tampered.hex(), "expect": "E-05"},
        },
        "merkle": {
            "mth_empty": merkle.mth([]).hex(),
            "mth_one_empty_leaf": merkle.mth([b""]).hex(),
            "leaf_B1": merkle.leaf_hash(b1).hex(),
            "mth_P1_B1": merkle.mth([p1, b1]).hex(),
            "mth_P1_P2_B1": merkle.mth(day).hex(),
            "path_2_P1_P2_B1": [h.hex() for h in merkle.path(2, day)],
            "path_0_P1_P2_B1": [h.hex() for h in merkle.path(0, day)],
        },
        "d06": {
            "wallet_sk": {"label": wallet_label, "seed": wallet_sk.hex()},
            "wallet_pub": wallet_pub.hex(),
            "eph_sk": {"label": eph_label, "seed": eph_sk.hex()},
            "eph_pub": eph_pub.hex(),
            "shared": shared.hex(),
            "key": env_key.hex(),
            "nonce": {"label": nonce_label, "first_24_of_sha256": env_nonce.hex()},
            "plaintext": "B1",
            "envelope": envelope.hex(),
            "envelope_len": len(envelope),
            "tag": envelope[-16:].hex(),
            "envelope_sha256": sha256(envelope).hex(),
        },
        "d05": {
            "key": {"label": share_key_label, "seed": share_key.hex(), "b64url": b64url(share_key)},
            "nonce": {"label": share_nonce_label, "first_24_of_sha256": share_nonce.hex()},
            "flags": 0,
            "plaintext": share_plain.decode("ascii"),
            "envelope": share_env.hex(),
        },
        "d09": {
            "source": "docs/spec-addendum-holder.md §8 (SPEC v1.1)",
            "salt": {"label": "pasport-kat-holder-salt", "first_16_of_sha256": holder_salt.hex()},
            "name": holder_name,
            "name_normalized": holder.normalize_name(holder_name),
            "name_utf8": holder.name_bytes(holder_name).hex(),
            "holder_commit": commit.hex(),
            "issuer": "SYNDDEMO",
            "issued_at": ISSUED_AT,
            "att": att.hex(),
            "att_sha256": sha256(att).hex(),
            "card": holder.card_text(att, holder_salt, holder_name),
            "wrong_name": "Иван Петрова",
            "wrong_name_commit": holder.holder_commit(holder_salt, "Иван Петрова").hex(),
            "att_other_root": att_other_root.hex(),
            "normalize": [[n, holder.normalize_name(n)] for n in names],
        },
        "verify_packet": {
            "source": "K-02 (SPEC §5.3); extra cases, not in §12.1",
            "other_root": {"label": "pasport-kat-other-root", "seed": other_seed.hex(), "pub": other_pub.hex()},
            "cases": [{"name": n, "packet": p.hex(), "cert": c.hex() if c else None, "expect": e}
                      for n, p, c, e in cases],
        },
    }


def render(vectors: dict) -> str:
    return json.dumps(vectors, indent=2, ensure_ascii=False) + "\n"


def render_c_header(v: dict) -> str:
    """The same vectors as C arrays for the Unity tests in firmware/test/test_core (T-01, T-02, T-07)."""
    def arr(name: str, hex_str: str) -> str:
        raw = bytes.fromhex(hex_str)
        rows = [", ".join(f"0x{b:02x}" for b in raw[i:i + 16]) for i in range(0, len(raw), 16)]
        return f"static const uint8_t {name}[{len(raw)}] = {{\n    " + ",\n    ".join(rows) + "\n};\n"

    codes = {None: "PSP_OK", "E-01": "PSP_E01", "E-02": "PSP_E02", "E-03": "PSP_E03", "E-04": "PSP_E04", "E-05": "PSP_E05"}
    p1 = bytes.fromhex(v["packets"]["P1"]["hex"])
    sha_lengths = (0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 130)
    out = [
        "// SPDX-License-Identifier: AGPL-3.0-or-later",
        "// Generated by tools/make_vectors.py from spec/vectors.json. Do not edit.",
        "#pragma once", "#include <stddef.h>", "#include <stdint.h>", "#include \"pasport_core.h\"", "",
        f"#define KAT_ISSUED_AT {v['times']['issued_at']}u", f"#define KAT_T0 {v['times']['t0']}u", "",
    ]
    for name in ("root", "station", "badge"):
        out.append(arr(f"KAT_{name.upper()}_SEED", v["seeds"][name]["seed"]))
    for name in ("root_pub", "station_pub", "badge_pub", "root_key_id"):
        out.append(arr(f"KAT_{name.upper()}", v["keys"][name]))
    out.append(arr("KAT_STATION_CERT", v["certs"]["station"]["hex"]))
    out.append(arr("KAT_BADGE_CERT", v["certs"]["badge"]["hex"]))
    for name in ("P1", "P2", "B1", "B1_tampered"):
        out.append(arr(f"KAT_{name.upper()}", v["packets"][name]["hex"]))
    out.append(arr("KAT_SHA256_P1", v["packets"]["P1"]["sha256"]))
    out.append(arr("KAT_SHA256_B1", v["packets"]["B1"]["sha256"]))
    out.append(arr("KAT_D06_WALLET_PUB", v["d06"]["wallet_pub"]))
    out.append(arr("KAT_D06_EPH_SK", v["d06"]["eph_sk"]["seed"]))
    out.append(arr("KAT_D06_NONCE", v["d06"]["nonce"]["first_24_of_sha256"]))
    out.append(arr("KAT_D06_ENVELOPE", v["d06"]["envelope"]))

    out.append("// SHA-256 of the first n bytes of P1, around the 64-byte block boundaries")
    out.append("typedef struct { size_t len; uint8_t digest[32]; } kat_sha256_case;")
    out.append("static const kat_sha256_case KAT_SHA256_CASES[] = {")
    for n in sha_lengths:
        digest = ", ".join(f"0x{b:02x}" for b in sha256(p1[:n]))
        out.append(f"    {{{n}, {{{digest}}}}},")
    out.append("};\n")

    out.append("// K-02 cases (spec/vectors.json verify_packet)")
    out.append("typedef struct { const char *name; size_t len; uint8_t packet[130]; int has_cert; "
               "uint8_t cert[130]; psp_result expect; } kat_verify_case;")
    out.append("static const kat_verify_case KAT_VERIFY_CASES[] = {")
    for case in v["verify_packet"]["cases"]:
        packet = bytes.fromhex(case["packet"])
        cert = bytes.fromhex(case["cert"]) if case["cert"] else bytes(130)
        out.append(f"    {{{json.dumps(case['name'])}, {len(packet)},")
        out.append("     {" + ", ".join(f"0x{b:02x}" for b in packet.ljust(130, b"\x00")) + "},")
        out.append(f"     {1 if case['cert'] else 0},")
        out.append("     {" + ", ".join(f"0x{b:02x}" for b in cert) + "},")
        out.append(f"     {codes[case['expect']]}}},")
    out.append("};\n")
    return "\n".join(out)


# --- SPEC.md §12.1 parsing for --check ---------------------------------------------------------------

def spec_block() -> str:
    text = SPEC_MD.read_text(encoding="utf-8")
    section = text.split("### 12.1", 1)[1].split("### 12.2", 1)[0]
    return section.split("```text", 1)[1].split("```", 1)[0]


def spec_hex(block: str, name: str) -> str:
    """Value after `name =`, joined with the hex-only continuation lines below it."""
    lines = block.splitlines()
    for i, line in enumerate(lines):
        m = re.match(rf"^{re.escape(name)}\s*=\s*([0-9a-f]+)\s*$", line)
        if m:
            out = m.group(1)
            for nxt in lines[i + 1:]:
                if not re.fullmatch(r"[0-9a-f]+", nxt.strip()):
                    break
                out += nxt.strip()
            return out
    raise KeyError(name)


def spec_derived(block: str, name: str, how: str, hex_len: int) -> tuple:
    """`name = <how>("label")` followed by `= <hex>` on the next line."""
    m = re.search(rf'^{re.escape(name)}\s*=\s*{how}\("([^"]+)"\)\s*\n\s*=\s*([0-9a-f]{{{hex_len}}})\b', block, re.M)
    if not m:
        raise KeyError(name)
    return m.group(1), m.group(2)


def spec_path(block: str, name: str) -> list:
    m = re.search(rf"^{re.escape(name)}\s*=\s*\[([^\]]*)\]", block, re.M)
    if not m:
        raise KeyError(name)
    return re.findall(r"[0-9a-f]{64}", m.group(1))


def spec_int(block: str, name: str) -> int:
    m = re.search(rf"^{re.escape(name)}\s*=\s*(\d+)\b", block, re.M)
    if not m:
        raise KeyError(name)
    return int(m.group(1))


def spec_pairs(v: dict) -> list:
    """(name, value from SPEC.md, value from build) for every value printed in §12.1."""
    b = spec_block()
    first24 = "първите 24 байта от SHA-256"
    pairs = []

    def add(name, spec_fn, ours):
        try:
            pairs.append((name, spec_fn(), ours))
        except KeyError:
            pairs.append((name, "<not found in SPEC.md>", ours))

    for name in ("root", "station", "badge"):
        add(f"{name}_seed", lambda n=name: spec_derived(b, f"{n}_seed", "SHA-256", 64),
            (v["seeds"][name]["label"], v["seeds"][name]["seed"]))
    for name in ("root_pub", "root_key_id", "station_pub", "badge_pub"):
        add(name, lambda n=name: spec_hex(b, n), v["keys"][name])
    add("issued_at", lambda: spec_int(b, "issued_at"), v["times"]["issued_at"])
    add("t0", lambda: spec_int(b, "t0"), v["times"]["t0"])
    add("station_cert", lambda: spec_hex(b, "station_cert"), v["certs"]["station"]["hex"])
    add("badge_cert", lambda: spec_hex(b, "badge_cert"), v["certs"]["badge"]["hex"])
    for name in ("P1", "P2", "B1"):
        add(name, lambda n=name: spec_hex(b, n), v["packets"][name]["hex"])
    add("SHA-256(P1)", lambda: spec_hex(b, "SHA-256(P1)"), v["packets"]["P1"]["sha256"])
    add("SHA-256(B1)", lambda: spec_hex(b, "SHA-256(B1)"), v["packets"]["B1"]["sha256"])

    m = v["merkle"]
    add("MTH([])", lambda: spec_hex(b, "MTH([])"), m["mth_empty"])
    add('MTH([""])', lambda: spec_hex(b, 'MTH([""])'), m["mth_one_empty_leaf"])
    add("leaf(B1)", lambda: spec_hex(b, "leaf(B1)"), m["leaf_B1"])
    add("MTH([P1, B1])", lambda: spec_hex(b, "MTH([P1, B1])"), m["mth_P1_B1"])
    add("MTH([P1, P2, B1])", lambda: spec_hex(b, "MTH([P1, P2, B1])"), m["mth_P1_P2_B1"])
    add("PATH(2, [P1,P2,B1])", lambda: spec_path(b, "PATH(2, [P1,P2,B1])"), m["path_2_P1_P2_B1"])
    add("PATH(0, [P1,P2,B1])", lambda: spec_path(b, "PATH(0, [P1,P2,B1])"), m["path_0_P1_P2_B1"])

    def tamper():
        found = re.search(r"v0 = 84\.0 \(\S+ 18\.\.21 = ([0-9a-f]{8})\)", b)
        if not found:
            raise KeyError("tamper")
        return found.group(1)
    add("B1 tampered bytes 18..21", tamper, v["packets"]["B1_tampered"]["fields"]["bytes_18_21"])

    d6 = v["d06"]
    add("wallet_sk", lambda: spec_derived(b, "wallet_sk", "SHA-256", 64),
        (d6["wallet_sk"]["label"], d6["wallet_sk"]["seed"]))
    add("eph_sk", lambda: spec_derived(b, "eph_sk", "SHA-256", 64), (d6["eph_sk"]["label"], d6["eph_sk"]["seed"]))
    for name in ("wallet_pub", "eph_pub", "shared", "key"):
        add(f"D-06 {name}", lambda n=name: spec_hex(b, n), d6[name])
    add("D-06 nonce", lambda: spec_derived(b, "nonce", first24, 48),
        (d6["nonce"]["label"], d6["nonce"]["first_24_of_sha256"]))

    def envelope_b1():
        found = re.search(r"envelope\(B1\): (\d+) \S+, tag = ([0-9a-f]{32}),\s*SHA-256\(envelope\) = ([0-9a-f]{64})", b)
        if not found:
            raise KeyError("envelope(B1)")
        return int(found.group(1)), found.group(2), found.group(3)
    add("D-06 envelope(B1) len, tag, sha256", envelope_b1, (d6["envelope_len"], d6["tag"], d6["envelope_sha256"]))

    d5 = v["d05"]
    add("share_key", lambda: spec_derived(b, "share_key", "SHA-256", 64), (d5["key"]["label"], d5["key"]["seed"]))

    def share_b64():
        found = re.search(r"=\s*([A-Za-z0-9_-]{43}) \(base64url\)", b)
        if not found:
            raise KeyError("share_key base64url")
        return found.group(1)
    add("share_key base64url", share_b64, d5["key"]["b64url"])
    add("share_nonce", lambda: spec_derived(b, "share_nonce", first24, 48),
        (d5["nonce"]["label"], d5["nonce"]["first_24_of_sha256"]))

    def plaintext():
        found = re.search(r"^plaintext\s*=\s*(\{[^}]*\})", b, re.M)
        if not found:
            raise KeyError("plaintext")
        return found.group(1)
    add("D-05 plaintext", plaintext, d5["plaintext"])
    add("D-05 envelope", lambda: spec_hex(b, "envelope"), d5["envelope"])
    return pairs


def check(vectors: dict) -> int:
    failures = 0
    for name, from_spec, ours in spec_pairs(vectors):
        ok = from_spec == ours
        failures += not ok
        print(f"{'OK  ' if ok else 'FAIL'} {name}")
    for path, text in ((VECTORS_JSON, render(vectors)), (C_HEADER, render_c_header(vectors))):
        on_disk = path.read_text(encoding="utf-8") if path.exists() else None
        ok = on_disk == text
        failures += not ok
        print(f"{'OK  ' if ok else 'FAIL'} {path.relative_to(ROOT)} is up to date")
    print(f"{failures} failure(s)" if failures else "all vectors match SPEC §12.1")
    return 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="compare instead of writing")
    args = parser.parse_args()
    vectors = build()
    if args.check:
        return check(vectors)
    VECTORS_JSON.write_text(render(vectors), encoding="utf-8")
    C_HEADER.parent.mkdir(parents=True, exist_ok=True)
    C_HEADER.write_text(render_c_header(vectors), encoding="utf-8")
    print(f"wrote {VECTORS_JSON.relative_to(ROOT)} and {C_HEADER.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
