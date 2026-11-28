# SPDX-License-Identifier: AGPL-3.0-or-later
"""/v1/site: the employer's service (SPEC §8.3). Station packets also arrive over MQTT (spec/mqtt.md)."""
import hmac
import math
import re
import threading
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .. import clock, db, ingest
from ..auth import bearer, require_admin
from ..core import cert as certs
from ..core import packet as packets
from ..core import wbgt
from ..errors import ApiError
from ..ratelimit import limiter

router = APIRouter(prefix="/v1/site")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")
TEAM_ID = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
MAX_BODY = ingest.MAX_BATCH * ingest.ENVELOPE
W5_PACKETS = 5
DEMO_TEAMS = [  # §6.4
    ("a", "Екип А", "light", "work", 1, 1),
    ("b", "Екип Б", "heavy", "work", 1, 2),
    ("c", "Нови", "heavy", "work", 0, 3),
]

_previous_state = {}  # team_id → last A-04 state, for the hysteresis
_previous_lock = threading.Lock()


class StationIn(BaseModel):
    station_id: str
    label: str


class TeamIn(BaseModel):
    name: str
    workload: str
    clothing: str
    acclimatized: bool


class BankruptIn(BaseModel):
    confirm: str


def _num(v: float) -> Optional[float]:
    return None if v is None or math.isnan(v) else round(v, 2)


def _site(request: Request):
    return db.connect(request.app.state.settings.data_dir, "site")


def _station_cert(settings, station_id: str) -> Optional[certs.Cert]:
    conn = db.connect(settings.data_dir, "registry")
    try:
        row = conn.execute("SELECT cert FROM devices WHERE device_id = ?", (station_id,)).fetchone()
    finally:
        conn.close()
    return certs.parse_cert(bytes(row[0])) if row else None


def _derived(raw: bytes, outdoor: bool) -> dict:
    tg, tnwb, ta, rh = packets.parse_packet(raw).values
    return {"wbgt": _num(wbgt.wbgt(tg, tnwb, ta, outdoor)), "tg": _num(tg), "tnwb": _num(tnwb), "ta": _num(ta),
            "rh": _num(rh)}


# ---- packets ----------------------------------------------------------------------------------------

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


@router.get("/info")
def info(request: Request):
    settings = request.app.state.settings
    conn = _site(request)
    try:
        # packets and last_time are for the site view (F-30); D-07 (accepted): §8.3 lists only station_id and label
        rows = conn.execute(
            "SELECT s.station_id, s.label, (SELECT COUNT(*) FROM packets p WHERE p.device_id = s.station_id), "
            "(SELECT MAX(t) FROM packets p WHERE p.device_id = s.station_id) FROM stations s ORDER BY s.station_id"
        ).fetchall()
    finally:
        conn.close()
    return {"site_code": settings.site_code, "name": settings.site_name,
            "stations": [{"station_id": r[0], "label": r[1], "packets": r[2], "last_time": r[3]} for r in rows],
            "demo_offset_c": settings.demo_offset_c}


@router.get("/stations/{station_id}/latest")
def latest(station_id: str, request: Request):
    raw, received_at = _latest_row(request, station_id)
    cert = _station_cert(request.app.state.settings, station_id)
    return {"packet": raw.hex(), "received_at": received_at, "derived": _derived(raw, bool(cert and cert.outdoor))}


@router.get("/stations/{station_id}/latest.bin")
def latest_bin(station_id: str, request: Request):
    """The newest stored packet of a station, for the badge's linked_hash (F-08)."""
    raw, _ = _latest_row(request, station_id)
    return Response(raw, media_type="application/octet-stream")


def _latest_row(request: Request, station_id: str):
    if not DEVICE_ID.match(station_id):
        raise ApiError(404)
    conn = _site(request)
    try:
        row = conn.execute("SELECT raw, received_at FROM packets WHERE device_id = ? ORDER BY t DESC, counter DESC "
                           "LIMIT 1", (station_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(404)
    return bytes(row[0]), row[1]


@router.get("/stations/{station_id}/packets")
def station_packets(station_id: str, request: Request, after: int = 0, limit: int = 500):
    if not DEVICE_ID.match(station_id):
        raise ApiError(404)
    limit = max(1, min(limit, 500))
    conn = _site(request)
    try:
        rows = conn.execute("SELECT counter, raw FROM packets WHERE device_id = ? AND counter > ? ORDER BY counter "
                            "LIMIT ?", (station_id, after, limit)).fetchall()
    finally:
        conn.close()
    return {"packets": [bytes(r[1]).hex() for r in rows], "next_after": rows[-1][0] if rows else after}


# ---- status (A-04) ----------------------------------------------------------------------------------

def compute_status(settings, now: int) -> dict:
    """The station with the freshest valid packet drives every team (§8.3). No fresh valid data: GREY."""
    conn = db.connect(settings.data_dir, "site")
    try:
        stations = conn.execute("SELECT station_id, label FROM stations").fetchall()
        teams = conn.execute("SELECT team_id, name, workload, clothing, acclimatized FROM teams "
                             "ORDER BY sort, team_id").fetchall()
        dust = []
        for sid, label, ts, received, mv, zero in conn.execute(
                "SELECT s.station_id, s.label, d.measured_at, d.received_at, d.vo_mv, d.zero_mv "
                "FROM station_dust d JOIN stations s USING(station_id) ORDER BY s.station_id"):
            # Sharp's nominal slope: 500 mV per 100 µg/m³; the linear part ends near 500 µg/m³.
            delta = mv - zero if mv is not None and zero is not None else None
            over_range = delta is not None and delta > 2500
            estimate = round(max(0, delta) / 5) if delta is not None and not over_range else None
            dust.append({"station_id": sid, "label": label, "measured_at": ts, "received_at": received,
                         "vo_mv": mv, "estimate_ug_m3": estimate, "over_range": over_range,
                         "fresh": now - ts <= 30})
        best = None
        for station_id, label in stations:
            cert = _station_cert(settings, station_id)
            if cert is None:
                continue
            valid = []  # (time, wbgt) of the newest valid packets
            for (raw,) in conn.execute("SELECT raw FROM packets WHERE device_id = ? ORDER BY t DESC LIMIT 50",
                                       (station_id,)):
                fields = packets.parse_packet(bytes(raw))
                w = wbgt.wbgt(fields.values[0], fields.values[1], fields.values[2], cert.outdoor)
                if not math.isnan(w):
                    valid.append((fields.time, w))
                if len(valid) == W5_PACKETS:
                    break
            if valid and (best is None or valid[0][0] > best["last_time"]):
                best = {"id": station_id, "label": label, "last_time": valid[0][0], "cert": cert,
                        "w5": sum(w for _, w in valid) / len(valid)}
    finally:
        conn.close()

    station, w5, fresh, time_scale, demo = None, None, False, 1, False
    if best is not None:
        cert = best["cert"]
        fresh = now - best["last_time"] <= 3 * cert.interval_s
        w5, time_scale, demo = best["w5"], cert.time_scale, cert.demo
        station = {"id": best["id"], "label": best["label"], "last_time": best["last_time"], "fresh": fresh}

    out_teams = []
    with _previous_lock:
        for team_id, name, workload, clothing, acclimatized in teams:
            st = wbgt.team_status(w5, workload, clothing, bool(acclimatized), settings.demo_offset_c, now, time_scale,
                                  fresh, _previous_state.get(team_id))
            _previous_state[team_id] = st.state
            out_teams.append({"team_id": team_id, "name": name, "workload": workload, "clothing": clothing,
                              "acclimatized": bool(acclimatized), **st._asdict()})
    return {"updated_at": now, "station": station, "dust": dust, "wbgt5": _num(w5) if fresh else None,
            "demo_offset_c": settings.demo_offset_c, "time_scale": time_scale, "demo": demo, "teams": out_teams}


@router.get("/status")
def status(request: Request):
    return compute_status(request.app.state.settings, clock.now())


# ---- teams (F-26) and admin -------------------------------------------------------------------------

def require_brigadier_or_admin(request: Request) -> None:
    token = bearer(request)
    settings = request.app.state.settings
    allowed = [t for t in (settings.brigadier_token, settings.admin_token) if t]
    if token is None or not any(hmac.compare_digest(token.encode(), t.encode()) for t in allowed):
        raise ApiError(401, "UNAUTHORIZED", "brigadier or admin token required")


@router.put("/teams/{team_id}", dependencies=[Depends(require_brigadier_or_admin)])
def put_team(team_id: str, body: TeamIn, request: Request):
    if not TEAM_ID.match(team_id) or body.workload not in wbgt.WORKLOAD_M or body.clothing not in wbgt.CLOTHING_CAV:
        raise ApiError(400, "BAD_REQUEST", "unknown team_id, workload or clothing")
    conn = _site(request)
    try:
        conn.execute("INSERT INTO teams(team_id, name, workload, clothing, acclimatized) VALUES (?, ?, ?, ?, ?) "
                     "ON CONFLICT(team_id) DO UPDATE SET name = excluded.name, workload = excluded.workload, "
                     "clothing = excluded.clothing, acclimatized = excluded.acclimatized",
                     (team_id, body.name, body.workload, body.clothing, int(body.acclimatized)))
        conn.commit()
    finally:
        conn.close()
    with _previous_lock:
        _previous_state.pop(team_id, None)
    return {"team_id": team_id, **body.model_dump()}


@router.post("/admin/stations", status_code=201, dependencies=[Depends(require_admin)])
def add_station(body: StationIn, request: Request):
    if not DEVICE_ID.match(body.station_id):
        raise ApiError(400, "BAD_REQUEST", "station_id is the 16-hex device_id")
    conn = _site(request)
    try:
        conn.execute("INSERT INTO stations(station_id, label, added_at) VALUES (?, ?, ?) "
                     "ON CONFLICT(station_id) DO UPDATE SET label = excluded.label",
                     (body.station_id, body.label, clock.now()))
        conn.commit()
    finally:
        conn.close()
    return JSONResponse({"station_id": body.station_id, "label": body.label}, status_code=201)


@router.post("/admin/bankrupt", dependencies=[Depends(require_admin)])
def bankrupt(body: BankruptIn, request: Request):
    """§8.4: deletes site.db with -wal and -shm; an empty schema without stations or teams. registry and relay stay."""
    if body.confirm != "FALIT":
        raise ApiError(400, "BAD_REQUEST", 'confirm must be "FALIT"')
    db.recreate(request.app.state.settings.data_dir, "site")
    with _previous_lock:
        _previous_state.clear()
    return {"deleted": True}


@router.post("/admin/reset-demo", dependencies=[Depends(require_admin)])
def reset_demo(request: Request):
    """An empty site.db with the three demo teams of §6.4 and every station from the registry."""
    settings = request.app.state.settings
    db.recreate(settings.data_dir, "site")
    reg = db.connect(settings.data_dir, "registry")
    try:
        stations = reg.execute("SELECT device_id, COALESCE(label, device_id) FROM devices WHERE type = 1 "
                               "AND revoked_at IS NULL").fetchall()
    finally:
        reg.close()
    conn = db.connect(settings.data_dir, "site")
    try:
        now = clock.now()
        conn.executemany("INSERT INTO stations(station_id, label, added_at) VALUES (?, ?, ?)",
                         [(sid, label, now) for sid, label in stations])
        conn.executemany("INSERT INTO teams(team_id, name, workload, clothing, acclimatized, sort) VALUES "
                         "(?, ?, ?, ?, ?, ?)", DEMO_TEAMS)
        conn.commit()
    finally:
        conn.close()
    with _previous_lock:
        _previous_state.clear()
    return {"ok": True}
