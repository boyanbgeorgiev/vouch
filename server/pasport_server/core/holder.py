# SPDX-License-Identifier: AGPL-3.0-or-later
"""D-09 holder attestation, 130 bytes (docs/spec-addendum-holder.md §3): the issuer's signed link
"badge X belongs to the person whose name hashes to holder_commit".

The name never reaches a server. The attestation carries only a salted commitment; the doctor types the
names from the patient's identity card and the check recomputes the commitment in the browser (§5).
"""
import base64
import hashlib
import re
import struct
import unicodedata
from typing import NamedTuple, Optional

from . import ed25519
from .cert import root_key_id

ATT_LEN = 130
BODY_LEN = 66
ATT_VERSION = 1
ATT_TYPE_HOLDER = 1
CTX_HOLDER = b"PSPHOLD1"
CTX_COMMIT = b"PSPHCOM1"
FLAG_DEMO = 1 << 0
SALT_LEN = 16
NAME_MAX = 120
CARD_PREFIX = "PSPH1"

E14 = "E-14"

_BODY = struct.Struct("<BBH8s32s8sI8s2s")
assert _BODY.size == BODY_LEN
_SPACE = re.compile("[\t\n\r  ]+")
_ISSUER = re.compile(r"^[A-Z0-9]{1,8}$")


class Attestation(NamedTuple):
    att_version: int
    att_type: int
    flags: int
    badge_id: bytes
    holder_commit: bytes
    issuer_code: bytes
    issued_at: int
    root_key_id: bytes
    reserved: bytes
    root_signature: bytes

    @property
    def demo(self) -> bool:
        return bool(self.flags & FLAG_DEMO)

    @property
    def issuer(self) -> str:
        return self.issuer_code.rstrip(b"\x00").decode("ascii", "replace")


def normalize_name(name: str) -> str:
    """NFC, upper case, runs of tab/LF/CR/space/NBSP collapsed to one space, no space at the ends.

    The same text is printed on the card and compared with what the doctor types, so "Иван  петров"
    and "ИВАН ПЕТРОВ" give the same commitment.
    """
    s = unicodedata.normalize("NFC", unicodedata.normalize("NFC", name).upper())
    return _SPACE.sub(" ", s).strip(" ")


def name_bytes(name: str) -> bytes:
    raw = normalize_name(name).encode("utf-8")
    if not 1 <= len(raw) <= NAME_MAX:
        raise ValueError(f"the name is 1..{NAME_MAX} bytes of UTF-8 after normalisation")
    return raw


def holder_commit(salt: bytes, name: str) -> bytes:
    """SHA-256("PSPHCOM1" ‖ salt ‖ u16 len(name) ‖ name), name normalised (normalize_name)."""
    if len(salt) != SALT_LEN:
        raise ValueError("salt is 16 bytes")
    raw = name_bytes(name)
    return hashlib.sha256(CTX_COMMIT + salt + struct.pack("<H", len(raw)) + raw).digest()


def encode_issuer(issuer: str) -> bytes:
    if not _ISSUER.match(issuer):
        raise ValueError("issuer_code is 1..8 characters A-Z or 0-9")
    return issuer.encode("ascii").ljust(8, b"\x00")


def att_body(flags: int, badge_id: bytes, commit: bytes, issuer: str, issued_at: int, root_pub: bytes) -> bytes:
    """Bytes 0..65 of a D-09 attestation."""
    if len(badge_id) != 8 or len(commit) != 32 or len(root_pub) != 32:
        raise ValueError("badge_id is 8 bytes, the commitment and the root key 32")
    if flags & ~FLAG_DEMO:
        raise ValueError("only the DEMO flag is defined")
    return _BODY.pack(ATT_VERSION, ATT_TYPE_HOLDER, flags, badge_id, commit, encode_issuer(issuer),
                      issued_at, root_key_id(root_pub), bytes(2))


def sign_att(body: bytes, root_seed: bytes) -> bytes:
    """Full attestation: body plus the root signature over "PSPHOLD1" ‖ body."""
    if len(body) != BODY_LEN:
        raise ValueError("attestation body is 66 bytes")
    return body + ed25519.sign(root_seed, CTX_HOLDER + body)


def parse_att(a: bytes) -> Attestation:
    if len(a) != ATT_LEN:
        raise ValueError("attestation is 130 bytes")
    return Attestation(*_BODY.unpack(a[:BODY_LEN]), a[BODY_LEN:])


def verify_att(a: bytes, root_pub: bytes) -> Optional[str]:
    """None when the attestation is well formed and signed by this root, else E-14."""
    if len(a) != ATT_LEN or a[0] != ATT_VERSION or a[1] != ATT_TYPE_HOLDER:
        return E14
    att = parse_att(a)
    if att.flags & ~FLAG_DEMO or att.reserved != bytes(2) or not _ISSUER.match(att.issuer):
        return E14
    if att.root_key_id != root_key_id(root_pub):
        return E14
    if not ed25519.verify(root_pub, CTX_HOLDER + a[:BODY_LEN], att.root_signature):
        return E14
    return None


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def card_text(att: bytes, salt: bytes, name: str) -> str:
    """D-07 holder card QR: PSPH1.<att>.<salt>.<name UTF-8>, each base64url without padding. No URL."""
    return ".".join((CARD_PREFIX, _b64url(att), _b64url(salt), _b64url(name_bytes(name))))
