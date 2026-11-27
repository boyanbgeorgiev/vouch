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

from . import ingest
from .ratelimit import limiter

log = logging.getLogger("pasport.access")

CLIENT_ID = "pasport-server"
SUBSCRIPTIONS = [
    "pasport/v1/site/stations/+/packets/+",
    "pasport/v1/relay/badges/+/packets/+",
    "pasport/v1/site/stations/+/status",
    "pasport/v1/relay/badges/+/status",
]
TOPIC = re.compile(r"^pasport/v1/(site/stations|relay/badges)/([^/]+)/(packets/([^/]+)|status)$")
DEVICE_ID = re.compile(r"^[0-9a-f]{16}$")
BATCH = re.compile(r"^[0-9a-f]{8}$")


def template(topic: str) -> str:
    """The topic with ids replaced, for the log (spec/mqtt.md §6): never a device_id."""
    m = TOPIC.match(topic)
    if not m:
        return "<unmatched>"
    return f"{m.group(1)}/+/" + ("packets/+" if m.group(4) is not None else "status")


def handle(settings, topic: str, payload: bytes) -> Optional[Tuple[str, bytes]]:
    """(ack topic, ack JSON) for a packet batch; None for status messages and for messages that are dropped."""
    m = TOPIC.match(topic)
    if not m or m.group(4) is None:
        return None
    branch, device, batch = m.group(1), m.group(2), m.group(4)
    if not DEVICE_ID.match(device) or not BATCH.match(batch):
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
