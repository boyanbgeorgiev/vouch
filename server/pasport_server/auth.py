# SPDX-License-Identifier: AGPL-3.0-or-later
"""Bearer tokens, always compared with hmac.compare_digest (SPEC §8.5)."""
import hashlib
import hmac
from typing import Optional

from fastapi import Request

from .errors import ApiError


def bearer(request: Request) -> Optional[str]:
    value = request.headers.get("authorization", "")
    scheme, _, token = value.partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else None


def require_admin(request: Request) -> None:
    token = bearer(request)
    expected = request.app.state.settings.admin_token
    if token is None or not hmac.compare_digest(token.encode(), expected.encode()):
        raise ApiError(401, "UNAUTHORIZED", "admin token required")


def token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


def same_hash(a: bytes, b: bytes) -> bool:
    return hmac.compare_digest(a, b)
