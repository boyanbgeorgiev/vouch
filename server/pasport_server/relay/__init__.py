# SPDX-License-Identifier: AGPL-3.0-or-later
"""/v1/relay: untrusted delivery to the worker (SPEC §8.3). Badge packets also arrive over MQTT (spec/mqtt.md)."""
import base64
import hashlib
import re
import secrets
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .. import clock, db, ingest
from ..auth import bearer, require_admin, same_hash, token_hash
from ..errors import ApiError
from ..ratelimit import limiter

router = APIRouter(prefix="/v1/relay")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")
HEX32 = re.compile(r"^[0-9a-f]{64}$")
MAX_BODY = ingest.MAX_BATCH * ingest.ENVELOPE


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def claim_hash(claim_code: str) -> bytes:
    """SHA-256 of the claim code without dashes, in upper case (SPEC §8.2)."""
    return hashlib.sha256(claim_code.replace("-", "").strip().upper().encode("ascii")).digest()


class ClaimIn(BaseModel):
    device_id: str
    claim_hash: str


class PairIn(BaseModel):
    device_id: str
    claim_code: str
    recipient_pub: Optional[str] = None


class AckIn(BaseModel):
    up_to_seq: int


def _relay(request: Request):
    return db.connect(request.app.state.settings.data_dir, "relay")


@router.post("/admin/claims", status_code=201, dependencies=[Depends(require_admin)])
def add_claim(body: ClaimIn, request: Request):
    if not DEVICE_ID.match(body.device_id) or not HEX32.match(body.claim_hash):
        raise ApiError(400, "BAD_REQUEST", "device_id is 16 hex, claim_hash is 64 hex")
    conn = _relay(request)
    try:
        conn.execute("INSERT INTO claims(device_id, claim_hash, created_at) VALUES (?, ?, ?) "
                     "ON CONFLICT(device_id) DO UPDATE SET claim_hash = excluded.claim_hash",
                     (body.device_id, bytes.fromhex(body.claim_hash), clock.now()))
        conn.commit()
    finally:
        conn.close()
    return JSONResponse({"device_id": body.device_id}, status_code=201)


@router.post("/pair", status_code=201)
def pair(body: PairIn, request: Request):
    ip = request.client.host if request.client else "-"
    if not limiter.allow("pair", ip):
        raise ApiError(429)
    if not DEVICE_ID.match(body.device_id):
        raise ApiError(403, "FORBIDDEN", "wrong claim code")
    recipient = None
    if body.recipient_pub is not None:
        if not HEX32.match(body.recipient_pub):
            raise ApiError(400, "BAD_REQUEST", "recipient_pub is 64 hex")
        recipient = bytes.fromhex(body.recipient_pub)
    try:
        offered = claim_hash(body.claim_code)
    except UnicodeEncodeError:
        raise ApiError(403, "FORBIDDEN", "wrong claim code")
    conn = _relay(request)
    try:
        row = conn.execute("SELECT claim_hash FROM claims WHERE device_id = ?", (body.device_id,)).fetchone()
        if row is None or not same_hash(bytes(row[0]), offered):
            raise ApiError(403, "FORBIDDEN", "wrong claim code")
        inbox_id, token = b64url(secrets.token_bytes(16)), b64url(secrets.token_bytes(32))
        # a new pairing replaces the old one and deletes the old inbox (lost phone)
        conn.execute("DELETE FROM inboxes WHERE device_id = ?", (body.device_id,))
        conn.execute("INSERT INTO inboxes(inbox_id, token_hash, device_id, recipient_pub, created_at) VALUES (?, ?, ?, ?, ?)",
                     (inbox_id, token_hash(token), body.device_id, recipient, clock.now()))
        conn.commit()
    finally:
        conn.close()
    return JSONResponse({"inbox_id": inbox_id, "inbox_token": token}, status_code=201)


@router.get("/badges/{device_id}/recipient")
def recipient(device_id: str, request: Request):
    conn = _relay(request)
    try:
        row = conn.execute("SELECT recipient_pub FROM inboxes WHERE device_id = ?", (device_id,)).fetchone()
    finally:
        conn.close()
    if row is None or row[0] is None:
        raise ApiError(404)
    return {"recipient_pub": bytes(row[0]).hex()}


@router.post("/badges/{device_id}/packets")
async def badge_packets(device_id: str, request: Request):
    if not DEVICE_ID.match(device_id):
        raise ApiError(404)
    body = await request.body()
    if len(body) > MAX_BODY:
        raise ApiError(413, "TOO_LARGE", "more than 32 records")
    if not limiter.allow("packets", device_id, ingest.record_cost(body)):
        raise ApiError(429)
    try:
        records, size = ingest.split(body, allow_envelopes=True)
        return await run_in_threadpool(ingest.ingest_badge, request.app.state.settings,
                                       bytes.fromhex(device_id), records, size)
    except ingest.BatchError as e:
        raise ApiError(e.status, e.code, e.message)


def _open_inbox(request: Request, inbox_id: str):
    """The connection, if the Bearer token belongs to this inbox. Unknown inbox and wrong token look the same."""
    token = bearer(request)
    if token is None:
        raise ApiError(401, "UNAUTHORIZED", "inbox token required")
    conn = _relay(request)
    row = conn.execute("SELECT token_hash FROM inboxes WHERE inbox_id = ?", (inbox_id,)).fetchone()
    if row is None or not same_hash(bytes(row[0]), token_hash(token)):
        conn.close()
        raise ApiError(403, "FORBIDDEN", "wrong inbox token")
    return conn


@router.get("/inbox/{inbox_id}")
def read_inbox(inbox_id: str, request: Request, after: int = 0, limit: int = 500):
    limit = max(1, min(limit, 500))
    conn = _open_inbox(request, inbox_id)
    try:
        rows = conn.execute("SELECT seq, raw, sealed FROM items WHERE inbox_id = ? AND seq > ? ORDER BY seq LIMIT ?",
                            (inbox_id, after, limit)).fetchall()
        conn.execute("UPDATE inboxes SET last_seen = ? WHERE inbox_id = ?", (clock.now(), inbox_id))
        conn.commit()
    finally:
        conn.close()
    items = [{"seq": r[0], "data": bytes(r[1]).hex(), "sealed": bool(r[2])} for r in rows]
    return {"items": items, "next_after": items[-1]["seq"] if items else after}


@router.post("/inbox/{inbox_id}/ack")
def ack_inbox(inbox_id: str, body: AckIn, request: Request):
    conn = _open_inbox(request, inbox_id)
    try:
        deleted = conn.execute("DELETE FROM items WHERE inbox_id = ? AND seq <= ?", (inbox_id, body.up_to_seq)).rowcount
        conn.commit()
    finally:
        conn.close()
    return {"deleted": deleted}


@router.delete("/inbox/{inbox_id}", status_code=204)
def delete_inbox(inbox_id: str, request: Request):
    conn = _open_inbox(request, inbox_id)
    try:
        conn.execute("DELETE FROM inboxes WHERE inbox_id = ?", (inbox_id,))
        conn.commit()
    finally:
        conn.close()
    return Response(status_code=204)
