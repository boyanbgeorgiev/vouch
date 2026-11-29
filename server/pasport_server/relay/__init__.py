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

from .. import clock, db, ingest, tsa
from ..auth import bearer, require_admin, same_hash, token_hash
from ..errors import ApiError
from ..ratelimit import limiter

router = APIRouter(prefix="/v1/relay")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")
HEX32 = re.compile(r"^[0-9a-f]{64}$")
MAX_BODY = ingest.MAX_BATCH * ingest.ENVELOPE
MAX_SHARE = 2 * 1024 * 1024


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


class DigestIn(BaseModel):
    digest: str


class TsaVerifyIn(BaseModel):
    digest: str
    tsr: str


def b64url_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _ip(request: Request) -> str:
    return request.client.host if request.client else "-"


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


@router.post("/admin/reset-demo", dependencies=[Depends(require_admin)])
def reset_demo(request: Request):
    """tools/demo_reset.sh (SPEC §8.6, §13.1): empties the inboxes (with their items) and the shares.
    Claim codes stay, so the stickers still pair; registry.db is not touched."""
    conn = _relay(request)
    try:
        items = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]
        inboxes = conn.execute("DELETE FROM inboxes").rowcount  # items go by ON DELETE CASCADE
        shares = conn.execute("DELETE FROM shares").rowcount
        conn.commit()
    finally:
        conn.close()
    return {"inboxes": inboxes, "items": items, "shares": shares}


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
def read_inbox(inbox_id: str, request: Request, response: Response, after: int = 0, limit: int = 500):
    limit = max(1, min(limit, 500))
    conn = _open_inbox(request, inbox_id)
    try:
        rows = conn.execute("SELECT seq, raw, sealed FROM items WHERE inbox_id = ? AND seq > ? ORDER BY seq LIMIT ?",
                            (inbox_id, after, limit)).fetchall()
        now = clock.now()
        sound = conn.execute("SELECT envelope FROM live_sound WHERE inbox_id=? AND received_at BETWEEN ? AND ?",
                             (inbox_id, now - db.SOUND_FRESH_S, now)).fetchone()
        conn.execute("UPDATE inboxes SET last_seen = ? WHERE inbox_id = ?", (now, inbox_id))
        conn.commit()
    finally:
        conn.close()
    items = [{"seq": r[0], "data": bytes(r[1]).hex(), "sealed": bool(r[2])} for r in rows]
    response.headers["Cache-Control"] = "private, no-store"
    result = {"items": items, "next_after": items[-1]["seq"] if items else after}
    if sound:
        result["sound"] = bytes(sound[0]).hex()
    return result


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


# ---- K-04 timestamps --------------------------------------------------------------------------------

class StampIn(BaseModel):
    digest: str
    # a check that only needs to know a TSA answers (preflight.py) asks for a free one: no qualified stamp is spent
    free: bool = False


@router.post("/tsa")
def timestamp(body: StampIn, request: Request):
    if not limiter.allow("tsa", _ip(request)):
        raise ApiError(429)
    if not HEX32.match(body.digest):
        raise ApiError(400, "BAD_REQUEST", "digest is 64 hex (SHA-256)")
    result = tsa.stamp(request.app.state.settings, body.digest, free_only=body.free)
    if not result["tokens"]:
        raise ApiError(502, "UPSTREAM", "no TSA answered")
    return {"tokens": [{"tsa": t["tsa"], "tsr": b64url(t["der"]), "gen_time": t["gen_time"]} for t in result["tokens"]],
            "errors": result["errors"]}


@router.post("/tsa/verify")
def timestamp_verify(body: TsaVerifyIn, request: Request):
    if not limiter.allow("tsa", _ip(request)):
        raise ApiError(429)
    if not HEX32.match(body.digest):
        raise ApiError(400, "BAD_REQUEST", "digest is 64 hex (SHA-256)")
    try:
        der = b64url_decode(body.tsr)
    except ValueError:
        raise ApiError(400, "BAD_REQUEST", "tsr is base64url")
    return tsa.check(request.app.state.settings, body.digest, der)


# ---- K-05 shares ------------------------------------------------------------------------------------

def _header_int(request: Request, name: str, default: Optional[int], low: int, high: Optional[int]):
    raw = request.headers.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ApiError(400, "BAD_REQUEST", f"{name} is an integer")
    if value < low or (high is not None and value > high):
        raise ApiError(400, "BAD_REQUEST", f"{name} is out of range")
    return value


@router.post("/shares", status_code=201)
async def create_share(request: Request):
    settings = request.app.state.settings
    if not limiter.allow("share_create", _ip(request)):
        raise ApiError(429)
    ttl_days = _header_int(request, "x-share-ttl-days", settings.share_ttl_default_d, 1, settings.share_ttl_max_d)
    max_views = _header_int(request, "x-share-max-views", None, 1, None)
    blob = await request.body()
    if not blob:
        raise ApiError(400, "BAD_REQUEST", "empty share")
    if len(blob) > MAX_SHARE:
        raise ApiError(413, "TOO_LARGE", "a share is at most 2 MiB")
    share_id, delete_token = b64url(secrets.token_bytes(16)), b64url(secrets.token_bytes(32))
    now = clock.now()
    expires_at = now + ttl_days * 86400

    def store():
        conn = db.connect(settings.data_dir, "relay")
        try:
            conn.execute("INSERT INTO shares(share_id, blob, created_at, expires_at, delete_hash, max_views) "
                         "VALUES (?, ?, ?, ?, ?, ?)", (share_id, blob, now, expires_at, token_hash(delete_token), max_views))
            conn.commit()
        finally:
            conn.close()

    await run_in_threadpool(store)
    return JSONResponse({"share_id": share_id, "expires_at": expires_at, "delete_token": delete_token}, status_code=201)


@router.get("/shares/{share_id}")
def read_share(share_id: str, request: Request):
    if not limiter.allow("read", _ip(request)):
        raise ApiError(429)
    conn = _relay(request)
    try:
        row = conn.execute("SELECT blob, expires_at, views, max_views FROM shares WHERE share_id = ?",
                           (share_id,)).fetchone()
        if row is None:
            raise ApiError(404)
        blob, expires_at, views, max_views = row
        if expires_at <= clock.now() or (max_views is not None and views >= max_views):
            raise ApiError(410, "GONE", "the share expired or has no views left")
        conn.execute("UPDATE shares SET views = views + 1 WHERE share_id = ?", (share_id,))
        conn.commit()
    finally:
        conn.close()
    return Response(bytes(blob), media_type="application/octet-stream", headers={"Cache-Control": "no-store"})


@router.delete("/shares/{share_id}", status_code=204)
def delete_share(share_id: str, request: Request):
    token = request.headers.get("x-delete-token", "")
    conn = _relay(request)
    try:
        row = conn.execute("SELECT delete_hash FROM shares WHERE share_id = ?", (share_id,)).fetchone()
        if row is None or not token or not same_hash(bytes(row[0]), token_hash(token)):
            raise ApiError(403, "FORBIDDEN", "wrong delete token")
        conn.execute("DELETE FROM shares WHERE share_id = ?", (share_id,))
        conn.commit()
    finally:
        conn.close()
    return Response(status_code=204)
