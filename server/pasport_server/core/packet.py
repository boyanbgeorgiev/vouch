# SPDX-License-Identifier: AGPL-3.0-or-later
"""D-01 packet, 130 bytes (SPEC §4.1, §4.3), and K-02 verify_packet (SPEC §5.3)."""
import hashlib
import math
import struct
from typing import Callable, NamedTuple, Optional, Sequence

from . import cert as certs
from . import ed25519

PACKET_LEN = 130
BODY_LEN = 66
PACKET_VERSION = 1
CTX_PACKET = b"PASPORT1"

TYPE_STATION = 1
TYPE_BADGE = 2
PACKET_TYPES = (TYPE_STATION, TYPE_BADGE)

NAN_F32 = b"\x00\x00\xc0\x7f"  # 0x7fc00000, little-endian
ZERO_HASH = bytes(32)

E01 = "E-01"
E02 = "E-02"
E03 = certs.E03
E04 = certs.E04
E05 = "E-05"

_HEAD = struct.Struct("<BB8sII")
_VALUES = struct.Struct("<4f")
assert _HEAD.size + _VALUES.size + 32 == BODY_LEN


class Packet(NamedTuple):
    version: int
    type: int
    device_id: bytes
    counter: int
    time: int
    values: tuple
    linked_hash: bytes
    signature: bytes


def encode_values(values: Sequence[Optional[float]]) -> bytes:
    """Four little-endian binary32 values; None or NaN becomes 0x7fc00000."""
    if len(values) != 4:
        raise ValueError("a packet has 4 values")
    out = b""
    for v in values:
        if v is None or math.isnan(v):
            out += NAN_F32
        else:
            out += struct.pack("<f", v)
    return out


def packet_body(
    ptype: int,
    device_id: bytes,
    counter: int,
    time: int,
    values: Sequence[Optional[float]],
    linked_hash: bytes = ZERO_HASH,
) -> bytes:
    """Bytes 0..65 of a D-01 packet."""
    if len(device_id) != 8 or len(linked_hash) != 32:
        raise ValueError("device_id is 8 bytes, linked_hash is 32 bytes")
    return _HEAD.pack(PACKET_VERSION, ptype, device_id, counter, time) + encode_values(values) + linked_hash


def sign_packet(body: bytes, device_seed: bytes) -> bytes:
    """Full 130-byte packet: body plus the device signature over "PASPORT1" ‖ body."""
    if len(body) != BODY_LEN:
        raise ValueError("packet body is 66 bytes")
    return body + ed25519.sign(device_seed, CTX_PACKET + body)


def parse_packet(p: bytes) -> Packet:
    if len(p) != PACKET_LEN:
        raise ValueError("packet is 130 bytes")
    version, ptype, device_id, counter, time = _HEAD.unpack_from(p, 0)
    values = _VALUES.unpack_from(p, _HEAD.size)
    return Packet(version, ptype, device_id, counter, time, values, p[34:66], p[66:130])


def packet_hash(p: bytes) -> bytes:
    """SHA-256 of the whole 130-byte packet (also the badge's linked_hash of a station packet)."""
    return hashlib.sha256(p).digest()


def verify_packet(
    p: bytes,
    get_cert: Callable[[bytes], Optional[bytes]],
    root_pub: bytes,
) -> Optional[str]:
    """K-02. Returns None if the packet is valid, otherwise exactly one code E-01..E-05.

    get_cert(device_id) returns the 130-byte certificate for an 8-byte device_id, or None.
    Quality warnings (A-05) are a separate function.
    """
    # 1. shape
    if len(p) != PACKET_LEN or p[0] != PACKET_VERSION or p[1] not in PACKET_TYPES:
        return E01
    # 2. certificate
    c = get_cert(p[2:10])
    if c is None:
        return E02
    # 3. certificate checks, in SPEC order: all E-03 checks first, then all E-04 checks
    cert_code = certs.verify_cert(c, root_pub)
    if cert_code == E03:
        return E03
    cert = certs.parse_cert(c)
    if cert.device_pub[:8] != p[2:10]:
        return E03
    if cert_code == E04 or cert.device_type != p[1]:
        return E04
    # 4. device signature
    if not ed25519.verify(cert.device_pub, CTX_PACKET + p[:BODY_LEN], p[BODY_LEN:]):
        return E05
    # 5. aligned interval start
    time = struct.unpack_from("<I", p, 14)[0]
    if time % cert.interval_s != 0:
        return E01
    return None
