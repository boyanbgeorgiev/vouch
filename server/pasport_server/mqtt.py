# SPDX-License-Identifier: AGPL-3.0-or-later
"""MQTT subscriber for device batches (docs/decisions.md D-06, spec/mqtt.md §3, §6).

`handle()` is pure (topic, payload) → ack and is what the tests call. `run()` connects as `pasport-server` with a
persistent session (QoS 1) and publishes each ack to `.../{id}/ack` after the records are committed."""
import asyncio
import json
import logging
import re
import sqlite3
import time
from typing import Optional, Tuple

from . import clock, db, ingest
from .ratelimit import limiter

log = logging.getLogger("pasport.access")

CLIENT_ID = "pasport-server"
SUBSCRIPTIONS = [
    "pasport/v1/site/stations/+/packets/+",
    "pasport/v1/relay/badges/+/packets/+",
    "pasport/v1/site/stations/+/status",
    "pasport/v1/site/stations/+/dust",
    "pasport/v1/relay/badges/+/status",
]
TOPIC = re.compile(r"^pasport/v1/(site/stations|relay/badges)/([^/]+)/(packets/([^/]+)|status)$")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")
DUST_TOPIC = re.compile(r"pasport/v1/site/stations/([0-9a-f]{16})/dust")
BATCH = re.compile(r"^[0-9a-f]{8}$")


def template(topic: str) -> str:
    """The topic with ids replaced, for the log (spec/mqtt.md §6): never a device_id."""
    if DUST_TOPIC.fullmatch(topic):
        return "site/stations/+/dust"
    m = TOPIC.match(topic)
    if not m:
        return "<unmatched>"
    return f"{m.group(1)}/+/" + ("packets/+" if m.group(4) is not None else "status")


def _receive_dust(settings, station_id: str, payload: bytes) -> None:
    if len(payload) > 160:
        return
    try:
        sample = json.loads(payload)
    except (ValueError, UnicodeError, RecursionError):
        return
    if not isinstance(sample, dict) or sample.keys() != {"time", "vo_mv", "zero_mv"}:
        return
    ts, mv, zero = sample["time"], sample["vo_mv"], sample["zero_mv"]
    now = clock.now()
    if type(ts) is not int or not now - 30 <= ts <= now + 3:
        return
    if mv is not None and (type(mv) is not int or not 300 <= mv <= 5500):
        return
    if zero is not None and (type(zero) is not int or not 300 <= zero <= 1500):
        return
    reg = db.connect(settings.data_dir, "registry")
    try:
        active = reg.execute("SELECT 1 FROM devices WHERE device_id=? AND type=1 AND revoked_at IS NULL",
                             (station_id,)).fetchone()
    finally:
        reg.close()
    if not active or not limiter.allow("dust", station_id):
        return
    conn = db.connect(settings.data_dir, "site")
    try:
        with conn:
            conn.execute(
                "INSERT INTO station_dust(station_id, measured_at, received_at, vo_mv, zero_mv) "
                "SELECT station_id, ?, ?, ?, ? FROM stations WHERE station_id=? "
                "ON CONFLICT(station_id) DO UPDATE SET measured_at=excluded.measured_at, "
                "received_at=excluded.received_at, vo_mv=excluded.vo_mv, zero_mv=excluded.zero_mv "
                "WHERE excluded.measured_at > station_dust.measured_at",
                (ts, now, mv, zero, station_id))
    finally:
        conn.close()


def _receive_sound(settings, device: str, payload: bytes) -> None:
    # Normal retained status and LWT carry no preview. Values only exist inside the wallet's ciphertext.
    if len(payload) < 2 * ingest.ENVELOPE or len(payload) > 512:
        return
    try:
        message = json.loads(payload)
    except (ValueError, UnicodeError, RecursionError):
        return
    if not isinstance(message, dict) or message.get("online") is not True or message.get("type") != 2:
        return
    sound = message.get("sound")
    if not isinstance(sound, str) or len(sound) != 2 * ingest.ENVELOPE:
        return
    try:
        sealed = bytes.fromhex(sound)
    except ValueError:
        return
    if len(sealed) != ingest.ENVELOPE or sealed[:4] != b"PSE1" or sealed[4:12].hex() != device:
        return
    reg = db.connect(settings.data_dir, "registry")
    try:
        active = reg.execute("SELECT 1 FROM devices WHERE device_id=? AND type=2 AND revoked_at IS NULL",
                             (device,)).fetchone()
    finally:
        reg.close()
    if not active or not limiter.allow("live_sound", device):
        return
    conn = db.connect(settings.data_dir, "relay")
    try:
        with conn:
            conn.execute(
                "INSERT INTO live_sound(inbox_id, envelope, received_at) "
                "SELECT inbox_id, ?, ? FROM inboxes WHERE device_id=? AND recipient_pub IS NOT NULL "
                "ON CONFLICT(inbox_id) DO UPDATE SET envelope=excluded.envelope, received_at=excluded.received_at",
                (sealed, clock.now(), device))
    finally:
        conn.close()


def handle(settings, topic: str, payload: bytes) -> Optional[Tuple[str, bytes]]:
    """(ack topic, ack JSON) for a packet batch; None for status messages and for messages that are dropped."""
    dust = DUST_TOPIC.fullmatch(topic)
    if dust:
        try:
            _receive_dust(settings, dust.group(1), payload)
        except sqlite3.Error:
            log.warning("Dust reading unavailable (database)")
        return None
    m = TOPIC.match(topic)
    if not m or not DEVICE_ID.fullmatch(m.group(2)):
        return None
    branch, device, batch = m.group(1), m.group(2), m.group(4)
    if batch is None:
        if branch == "relay/badges":
            try:
                _receive_sound(settings, device, payload)
            except sqlite3.Error:
                log.warning("Sound preview unavailable (database)")
        return None
    if not BATCH.match(batch):
        return None  # dropped without an ack (spec/mqtt.md §6)
    ack_topic = f"pasport/v1/{branch}/{device}/ack"
    badge = branch == "relay/badges"

    def error(status: int, code: str, message: str = "", n: int = 0) -> Tuple[str, bytes]:
        body = {"batch": batch, "status": status, "n": n, "error": {"code": code, "message": message}}
        return ack_topic, json.dumps(body, separators=(",", ":")).encode()

    if not limiter.allow("packets", device, ingest.record_cost(payload)):
        return error(429, "RATE_LIMITED")
    try:
        records, size = ingest.split(payload, allow_envelopes=badge)
    except ingest.BatchError as e:
        return error(e.status, e.code, e.message)
    try:
        if badge:
            result = ingest.ingest_badge(settings, bytes.fromhex(device), records, size)
        else:
            result = ingest.ingest_site(settings, records, topic_device_id=bytes.fromhex(device))
    except ingest.BatchError as e:
        return error(e.status, e.code, e.message, len(records))
    except sqlite3.Error:
        return error(503, "UNAVAILABLE", "database error", len(records))
    body = {"batch": batch, "status": 200, "n": len(records), **result}
    return ack_topic, json.dumps(body, separators=(",", ":")).encode()


async def run(settings) -> None:
    """Runs until cancelled; reconnects 2 s after any broker error."""
    import aiomqtt

    while True:
        try:
            async with aiomqtt.Client(hostname=settings.mqtt_host, port=settings.mqtt_port,
                                      username=settings.mqtt_user, password=settings.mqtt_password,
                                      identifier=CLIENT_ID, clean_session=False, keepalive=30) as client:
                for topic in SUBSCRIPTIONS:
                    await client.subscribe(topic, qos=1)
                log.info("MQTT connected")
                async for message in client.messages:
                    start = time.monotonic()
                    topic = str(message.topic)
                    payload = message.payload if isinstance(message.payload, bytes) else bytes(message.payload or b"")
                    out = await asyncio.to_thread(handle, settings, topic, payload)
                    status = "-"
                    if out is not None:
                        await client.publish(out[0], out[1], qos=1)
                        status = str(json.loads(out[1])["status"])
                    log.info("MQTT %s %s %.0fms", template(topic), status, (time.monotonic() - start) * 1000)
        except aiomqtt.MqttError as e:
            log.warning("MQTT disconnected (%s); retrying in 2 s", type(e).__name__)
            await asyncio.sleep(2)
