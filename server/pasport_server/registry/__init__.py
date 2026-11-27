# SPDX-License-Identifier: AGPL-3.0-or-later
"""/v1/registry: device certificates (SPEC §8.3)."""
import re
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .. import clock, db
from ..auth import require_admin
from ..core import cert as certs
from ..errors import ApiError

router = APIRouter(prefix="/v1/registry")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")


class CertIn(BaseModel):
    cert: str
    label: Optional[str] = None


def _root(request: Request) -> bytes:
    root_pub = request.app.state.settings.root_pub
    if root_pub is None:
        raise ApiError(503, "UNAVAILABLE", "root key not provisioned")
    return root_pub


@router.get("/root")
def root(request: Request):
    root_pub = _root(request)
    key_id = certs.root_key_id(root_pub).hex()
    return {"root_pub": root_pub.hex(), "root_key_id": key_id,
            "fingerprint": "-".join(key_id[i:i + 4] for i in range(0, 16, 4))}


@router.get("/certs/{device_id}")
def get_cert(device_id: str, request: Request):
    if not DEVICE_ID.match(device_id):
        raise ApiError(404)
    conn = db.connect(request.app.state.settings.data_dir, "registry")
    try:
        row = conn.execute("SELECT cert, type, label, revoked_at FROM devices WHERE device_id = ?",
                           (device_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(404)
    return {"cert": bytes(row[0]).hex(), "type": row[1], "label": row[2], "revoked": row[3] is not None}


@router.get("/certs")
def list_certs(request: Request, type: Optional[int] = None):
    conn = db.connect(request.app.state.settings.data_dir, "registry")
    try:
        sql, args = "SELECT device_id, type, label FROM devices", ()
        if type is not None:
            sql, args = sql + " WHERE type = ?", (type,)
        rows = conn.execute(sql + " ORDER BY device_id", args).fetchall()
    finally:
        conn.close()
    return [{"device_id": r[0], "type": r[1], "label": r[2]} for r in rows]


def _store(settings, raw: bytes, label: Optional[str]) -> str:
    parsed = certs.parse_cert(raw)
    device_id = parsed.device_id.hex()
    conn = db.connect(settings.data_dir, "registry")
    try:
        row = conn.execute("SELECT pubkey FROM devices WHERE device_id = ?", (device_id,)).fetchone()
        if row is not None and bytes(row[0]) != parsed.device_pub:
            raise ApiError(409, "CONFLICT", "another key already has this device_id")
        if row is None:
            conn.execute("INSERT INTO devices(device_id, type, pubkey, cert, label, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                         (device_id, parsed.device_type, parsed.device_pub, raw, label, clock.now()))
        else:  # same key: a new certificate replaces the old one (new calibration)
            conn.execute("UPDATE devices SET type = ?, cert = ?, label = ? WHERE device_id = ?",
                         (parsed.device_type, raw, label, device_id))
        conn.commit()
    finally:
        conn.close()
    return device_id


@router.post("/certs", status_code=201, dependencies=[Depends(require_admin)])
async def post_cert(body: CertIn, request: Request):
    try:
        raw = bytes.fromhex(body.cert)
    except ValueError:
        raise ApiError(400, "E-01", "cert is not hex")
    if len(raw) != certs.CERT_LEN:
        raise ApiError(400, "E-01", "cert is not 130 bytes")
    code = certs.verify_cert(raw, _root(request))
    if code is not None:
        raise ApiError(400, code)
    device_id = await run_in_threadpool(_store, request.app.state.settings, raw, body.label)
    return JSONResponse({"device_id": device_id}, status_code=201)
