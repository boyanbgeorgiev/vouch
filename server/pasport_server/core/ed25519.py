# SPDX-License-Identifier: AGPL-3.0-or-later
"""Pure Ed25519 (RFC 8032, SHA-512) over context-prefixed bytes (SPEC §4.3).

Not Ed25519ctx, not Ed25519ph: the context string is simply concatenated in front of the message.
"""
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def public_key(seed: bytes) -> bytes:
    """32-byte public key for a 32-byte seed."""
    key = Ed25519PrivateKey.from_private_bytes(seed)
    return key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def sign(seed: bytes, message: bytes) -> bytes:
    """64-byte signature of message with the key derived from seed."""
    return Ed25519PrivateKey.from_private_bytes(seed).sign(message)


def verify(pub: bytes, message: bytes, signature: bytes) -> bool:
    """True if signature is a valid RFC 8032 signature of message under pub."""
    if len(pub) != 32 or len(signature) != 64:
        return False
    try:
        Ed25519PublicKey.from_public_bytes(pub).verify(signature, message)
    except (InvalidSignature, ValueError):
        return False
    return True
