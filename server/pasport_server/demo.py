# SPDX-License-Identifier: AGPL-3.0-or-later
"""Demo devices that run inside the backend, so the whole demo can be driven from the platform (D-11).

A station and a badge with their own keys and their own certificates from the root, like `tools/sim_station.py`
and `tools/sim_badge.py`, but started and stopped over HTTP. The seeds are the files `station.key` and `badge.key`
(32 bytes each) in PSP_DEMO_DIR, copied once from the provisioning laptop (`provision.py device --sim`).
The root key is never here. The packets take the same path as packets from real devices (ingest.py).

The presenter can change the noise and the heat while it runs. The values are still signed by the device key,
and the registry labels the devices SIM, so the doctor's page says that the day comes from a simulator.
"""
import asyncio
import contextlib
import hashlib
import json
import logging
import random
import secrets
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from . import db, ingest
from .auth import require_admin
from .core import cert as certs
from .core import ed25519
from .core import packet as packets
from .errors import ApiError

log = logging.getLogger("pasport.demo")
router = APIRouter(prefix="/v1/demo")

# mean LAeq in dB(A)
NOISE = {"quiet": 68.0, "site": 88.0, "hammer": 101.0}
# Tg, Tnwb, Ta, RH: a November hall (WBGT about 16), the chamber of SPEC §3.7 (about 31), a dangerous day (about 35)
HEAT = {"room": (21.5, 13.9, 21.0, 45.0), "hot": (40.0, 27.0, 33.0, 60.0), "extreme": (46.0, 30.5, 37.0, 60.0)}
DEFAULT_MINUTES = 45
MAX_MINUTES = 240
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


class Demo:
    """One per app. Everything that touches the databases runs in a worker thread."""

    def __init__(self, settings):
        self.settings = settings
        self.dir: Path = settings.demo_dir
        self.noise = "site"
        self.heat = "hot"
        self.until = 0
        self.sent = {"station": 0, "badge": 0}
        self.last = {"station": None, "badge": None}
        self.note: Optional[str] = None
        self._task: Optional[asyncio.Task] = None
        self._wake = asyncio.Event()

    # ---- configuration -----------------------------------------------------------------------------

    def _seed(self, kind: str) -> Optional[bytes]:
        try:
            raw = (self.dir / f"{kind}.key").read_bytes()
        except OSError:
            return None
        return raw if len(raw) == 32 else None

    def devices(self) -> dict:
        """{"station": (seed, id, cert) | None, "badge": ..., "missing": [reasons]}."""
        out: dict = {"missing": []}
        if self.settings.root_pub is None:
            out["missing"].append("root")
        registry = db.connect(self.settings.data_dir, "registry")
        try:
            for kind, typ in (("station", packets.TYPE_STATION), ("badge", packets.TYPE_BADGE)):
                out[kind] = None
                seed = self._seed(kind)
                if seed is None:
                    out["missing"].append(f"{kind}_key")
                    continue
                device_id = ed25519.public_key(seed)[:8]
                row = registry.execute("SELECT cert FROM devices WHERE device_id = ? AND revoked_at IS NULL",
                                       (device_id.hex(),)).fetchone()
                cert = certs.parse_cert(bytes(row[0])) if row else None
                if cert is None or cert.device_type != typ:
                    out["missing"].append(f"{kind}_cert")
                    continue
                out[kind] = (seed, device_id, cert)
        finally:
            registry.close()
        return out

    def _paired(self, badge_id: bytes) -> bool:
        relay = db.connect(self.settings.data_dir, "relay")
        try:
            return relay.execute("SELECT 1 FROM inboxes WHERE device_id = ?", (badge_id.hex(),)).fetchone() is not None
        finally:
            relay.close()

    def _on_site(self, station_id: bytes) -> bool:
        site = db.connect(self.settings.data_dir, "site")
        try:
            return site.execute("SELECT 1 FROM stations WHERE station_id = ?", (station_id.hex(),)).fetchone() is not None
        finally:
            site.close()

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done() and time.time() < self.until

    def state(self) -> dict:
        d = self.devices()
        station, badge = d["station"], d["badge"]
        return {
            "configured": not d["missing"],
            "missing": d["missing"],
            "running": self.running,
            "until": self.until if self.running else None,
            "noise": self.noise,
            "heat": self.heat,
            "noise_levels": NOISE,
            "heat_levels": sorted(HEAT),
            "station_id": station[1].hex() if station else None,
            "badge_id": badge[1].hex() if badge else None,
            "interval_s": station[2].interval_s if station else None,
            "station_on_site": self._on_site(station[1]) if station else False,
            "badge_paired": self._paired(badge[1]) if badge else False,
            "holder_card": (self.dir / "holder.txt").is_file(),
            "sent": dict(self.sent),
            "last": dict(self.last),
            "note": self.note,
        }

    # ---- control -----------------------------------------------------------------------------------

    def set_levels(self, noise: Optional[str], heat: Optional[str]) -> None:
        if noise is not None:
            if noise not in NOISE:
                raise ApiError(400, "BAD_REQUEST", f"noise is one of {sorted(NOISE)}")
            self.noise = noise
        if heat is not None:
            if heat not in HEAT:
                raise ApiError(400, "BAD_REQUEST", f"heat is one of {sorted(HEAT)}")
            self.heat = heat

    def start(self, minutes: int) -> None:
        self.until = int(time.time()) + 60 * max(1, min(MAX_MINUTES, minutes))
        self._save()
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        self.until = 0
        self._save()
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def stop_task(self) -> None:
        """Backend shutdown: the task ends, but the saved state stays, so the devices resume after a restart."""
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    def _save(self) -> None:
        """So that a restart of the backend in the middle of a demo does not stop the devices."""
        with contextlib.suppress(OSError):
            self.dir.mkdir(parents=True, exist_ok=True)
            (self.dir / "state.json").write_text(json.dumps({"until": self.until, "noise": self.noise, "heat": self.heat}))

    def resume(self) -> None:
        try:
            saved = json.loads((self.dir / "state.json").read_text())
        except (OSError, ValueError):
            return
        if saved.get("until", 0) > time.time() and saved.get("noise") in NOISE and saved.get("heat") in HEAT:
            self.noise, self.heat, self.until = saved["noise"], saved["heat"], int(saved["until"])
            self._task = asyncio.create_task(self._run())

    # ---- the devices -------------------------------------------------------------------------------

    def tick(self, t: int) -> None:
        """One interval that ended at t + interval: a station packet, then a badge packet linked to it."""
        d = self.devices()
        if d["station"] is None or d["badge"] is None:
            self.note = "not_configured"
            return
        (s_seed, s_id, s_cert), (b_seed, b_id, b_cert) = d["station"], d["badge"]
        interval = s_cert.interval_s
        rng = random.Random(t)
        tg, tnwb, ta, rh = HEAT[self.heat]
        values = (round(tg + rng.gauss(0, 0.3), 2), round(tnwb + rng.gauss(0, 0.2), 2),
                  round(ta + rng.gauss(0, 0.2), 2), round(min(100.0, max(0.0, rh + rng.gauss(0, 1.0))), 1))
        station_packet = packets.sign_packet(
            packets.packet_body(packets.TYPE_STATION, s_id, t // interval, t, values), s_seed)
        self.note = None
        result = ingest.ingest_site(self.settings, [station_packet])
        if result["accepted"]:
            self.sent["station"] += 1
            self.last["station"] = t
        elif result["rejected"]:
            self.note = "station_" + str(result["rejected"][0].get("code", "rejected")).lower()

        laeq = round(NOISE[self.noise] + rng.gauss(0, 1.5), 2)
        badge_values = (laeq, round(laeq + 6 + rng.random() * 3, 2), float(b_cert.interval_s), 0.0)
        linked = hashlib.sha256(station_packet).digest() if result["accepted"] or result["duplicates"] else packets.ZERO_HASH
        badge_packet = packets.sign_packet(
            packets.packet_body(packets.TYPE_BADGE, b_id, t // b_cert.interval_s, t, badge_values, linked), b_seed)
        try:
            result = ingest.ingest_badge(self.settings, b_id, [badge_packet], packets.PACKET_LEN)
        except ingest.BatchError as e:
            if e.status != 409:  # 409: the badge is not paired with a phone yet, which is normal before step 3
                self.note = f"badge_{e.code.lower()}"
            return
        if result["accepted"]:
            self.sent["badge"] += 1
            self.last["badge"] = t

    async def _run(self) -> None:
        d = await run_in_threadpool(self.devices)
        interval = d["station"][2].interval_s if d["station"] else 10
        log.info("demo devices started")
        try:
            while time.time() < self.until:
                # start one interval late: an instance that just stopped may have sent the last closed interval
                await asyncio.sleep(interval - time.time() % interval + 0.2)
                if time.time() >= self.until:
                    break
                t = (int(time.time()) // interval - 1) * interval
                try:
                    await run_in_threadpool(self.tick, t)
                except Exception as e:  # a demo helper must never take the backend down
                    self.note = "error"
                    log.warning("demo tick failed: %s", type(e).__name__)
        finally:
            log.info("demo devices stopped")

    # ---- pairing -----------------------------------------------------------------------------------

    def new_claim(self) -> dict:
        """A fresh claim code for the demo badge. It replaces the code on the badge's sticker."""
        d = self.devices()
        if d["badge"] is None:
            raise ApiError(409, "CONFLICT", "the demo badge is not configured")
        badge_id = d["badge"][1].hex()
        n = secrets.randbits(60)
        code = "".join(CROCKFORD[(n >> (5 * i)) & 31] for i in reversed(range(12)))
        relay = db.connect(self.settings.data_dir, "relay")
        try:
            relay.execute("INSERT INTO claims(device_id, claim_hash, created_at) VALUES (?, ?, ?) "
                          "ON CONFLICT(device_id) DO UPDATE SET claim_hash = excluded.claim_hash",
                          (badge_id, hashlib.sha256(code.encode("ascii")).digest(), int(time.time())))
            relay.commit()
        finally:
            relay.close()
        return {"device_id": badge_id, "claim_code": code, "payload": f"PSPB1.{badge_id}.{code}"}


def _demo(request: Request) -> Demo:
    return request.app.state.demo


class StartIn(BaseModel):
    noise: Optional[str] = None
    heat: Optional[str] = None
    minutes: int = DEFAULT_MINUTES


class LevelsIn(BaseModel):
    noise: Optional[str] = None
    heat: Optional[str] = None


@router.get("/state")
async def state(request: Request):
    """Public: which demo devices exist and whether they are sending. No secrets."""
    return await run_in_threadpool(_demo(request).state)


@router.post("/start", dependencies=[Depends(require_admin)])
async def start(body: StartIn, request: Request):
    demo = _demo(request)
    current = await run_in_threadpool(demo.devices)
    if current["missing"]:
        raise ApiError(409, "CONFLICT", "demo devices are not configured: " + ", ".join(current["missing"]))
    demo.set_levels(body.noise, body.heat)
    demo.start(body.minutes)
    return await run_in_threadpool(demo.state)


@router.post("/stop", dependencies=[Depends(require_admin)])
async def stop(request: Request):
    demo = _demo(request)
    await demo.stop()
    return await run_in_threadpool(demo.state)


@router.post("/levels", dependencies=[Depends(require_admin)])
async def levels(body: LevelsIn, request: Request):
    demo = _demo(request)
    demo.set_levels(body.noise, body.heat)
    demo._save()
    return await run_in_threadpool(demo.state)


@router.post("/claim", status_code=201, dependencies=[Depends(require_admin)])
async def claim(request: Request):
    return await run_in_threadpool(_demo(request).new_claim)


@router.get("/holder-card", dependencies=[Depends(require_admin)])
async def holder_card(request: Request):
    """The demo badge's holder card (D-09), made on the laptop with `provision.py holder` and saved as holder.txt."""
    try:
        return {"card": (_demo(request).dir / "holder.txt").read_text(encoding="utf-8").strip()}
    except OSError:
        raise ApiError(404)
