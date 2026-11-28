# SPDX-License-Identifier: AGPL-3.0-or-later
"""D-02 device certificate, 130 bytes (SPEC §4.2), and the certificate half of K-02 (SPEC §5.3)."""
import hashlib
import struct
from typing import NamedTuple, Optional

from . import ed25519

CERT_LEN = 130
BODY_LEN = 66
CERT_VERSION = 1
CTX_CERT = b"PSPRTCRT"

FLAG_DEMO = 1 << 0
FLAG_OUTDOOR = 1 << 1        # station only
FLAG_UNCALIBRATED = 1 << 2   # badge only

# (DEMO, time_scale, interval_s); anything else is E-04 (SPEC §4.2)
ALLOWED_TIMING = {(0, 1, 60), (1, 60, 10)}

E03 = "E-03"
E04 = "E-04"

_BODY = struct.Struct("<BBH32s8sIHHh8s4s")
assert _BODY.size == BODY_LEN


class Cert(NamedTuple):
    cert_version: int
    device_type: int
    flags: int
    device_pub: bytes
    site_code: bytes
    issued_at: int
    interval_s: int
    time_scale: int
    cal_offset_cdb: int
    root_key_id: bytes
    reserved: bytes
    root_signature: bytes

    @property
    def device_id(self) -> bytes:
        return self.device_pub[:8]

    @property
    def demo(self) -> bool:
        return bool(self.flags & FLAG_DEMO)

    @property
    def outdoor(self) -> bool:
        return bool(self.flags & FLAG_OUTDOOR)

    @property
    def uncalibrated(self) -> bool:
        return bool(self.flags & FLAG_UNCALIBRATED)

    @property
    def site(self) -> str:
        return self.site_code.rstrip(b"\x00").decode("ascii")


def root_key_id(root_pub: bytes) -> bytes:
    """First 8 bytes of SHA-256(root public key)."""
    return hashlib.sha256(root_pub).digest()[:8]


def encode_site_code(site_code: str) -> bytes:
    raw = site_code.encode("ascii")
    if len(raw) > 8:
        raise ValueError("site_code is at most 8 ASCII characters")
    return raw.ljust(8, b"\x00")


def cert_body(
    device_type: int,
    flags: int,
    device_pub: bytes,
    site_code: str,
    issued_at: int,
    interval_s: int,
    time_scale: int,
    cal_offset_cdb: int,
    root_pub: bytes,
) -> bytes:
    """Bytes 0..65 of a D-02 certificate."""
    if len(device_pub) != 32 or len(root_pub) != 32:
        raise ValueError("keys are 32 bytes")
    return _BODY.pack(
        CERT_VERSION, device_type, flags, device_pub, encode_site_code(site_code),
        issued_at, interval_s, time_scale, cal_offset_cdb, root_key_id(root_pub), bytes(4),
    )


def sign_cert(body: bytes, root_seed: bytes) -> bytes:
    """Full 130-byte certificate: body plus the root signature over "PSPRTCRT" ‖ body."""
    if len(body) != BODY_LEN:
        raise ValueError("certificate body is 66 bytes")
    return body + ed25519.sign(root_seed, CTX_CERT + body)


def parse_cert(c: bytes) -> Cert:
    if len(c) != CERT_LEN:
        raise ValueError("certificate is 130 bytes")
    return Cert(*_BODY.unpack(c[:BODY_LEN]), c[BODY_LEN:])


def verify_cert(c: bytes, root_pub: bytes) -> Optional[str]:
    """Certificate checks of K-02 step 3 that do not need the packet.

    Returns None, E-03 (not issued by this root) or E-04 (invalid timing combination).
    D-07 (accepted): K-02 does not check reserved flag bits, OUTDOOR on a badge or UNCALIBRATED on a station.
    """
    if len(c) != CERT_LEN or c[0] != CERT_VERSION:
        return E03
    cert = parse_cert(c)
    if cert.root_key_id != root_key_id(root_pub):
        return E03
    if not ed25519.verify(root_pub, CTX_CERT + c[:BODY_LEN], cert.root_signature):
        return E03
    if (int(cert.demo), cert.time_scale, cert.interval_s) not in ALLOWED_TIMING:
        return E04
    return None
