# SPDX-License-Identifier: AGPL-3.0-or-later
"""/v1/site: the employer's service (SPEC §8.3). Station packets also arrive over MQTT (spec/mqtt.md)."""
import re

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .. import clock, db, ingest
from ..auth import require_admin
from ..errors import ApiError
from ..ratelimit import limiter

router = APIRouter(prefix="/v1/site")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")
MAX_BODY = ingest.MAX_BATCH * ingest.ENVELOPE


class StationIn(BaseModel):
    station_id: str
    label: str


@router.post("/packets")
async def post_packets(request: Request):
    body = await request.body()
    if len(body) > MAX_BODY:
        raise ApiError(413, "TOO_LARGE", "more than 32 records")
    key = body[2:10].hex() if len(body) >= 10 else "-"
    if not limiter.allow("packets", key, ingest.record_cost(body)):
        raise ApiError(429)
    try:
        records, _ = ingest.split(body, allow_envelopes=False)
        return await run_in_threadpool(ingest.ingest_site, request.app.state.settings, records)
    except ingest.BatchError as e:
        raise ApiError(e.status, e.code, e.message)


@router.post("/admin/stations", status_code=201, dependencies=[Depends(require_admin)])
def add_station(body: StationIn, request: Request):
    if not DEVICE_ID.match(body.station_id):
        raise ApiError(400, "BAD_REQUEST", "station_id is the 16-hex device_id")
    conn = db.connect(request.app.state.settings.data_dir, "site")
    try:
        conn.execute("INSERT INTO stations(station_id, label, added_at) VALUES (?, ?, ?) "
                     "ON CONFLICT(station_id) DO UPDATE SET label = excluded.label",
                     (body.station_id, body.label, clock.now()))
        conn.commit()
    finally:
        conn.close()
    return JSONResponse({"station_id": body.station_id, "label": body.label}, status_code=201)


@router.get("/stations/{station_id}/latest.bin")
def latest_bin(station_id: str, request: Request):
    """The newest stored packet of a station, for the badge's linked_hash (F-08)."""
    if not DEVICE_ID.match(station_id):
        raise ApiError(404)
    conn = db.connect(request.app.state.settings.data_dir, "site")
    try:
        row = conn.execute("SELECT raw FROM packets WHERE device_id = ? ORDER BY t DESC, counter DESC LIMIT 1",
                           (station_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(404)
    return Response(bytes(row[0]), media_type="application/octet-stream")
