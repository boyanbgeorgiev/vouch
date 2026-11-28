# SPDX-License-Identifier: AGPL-3.0-or-later
"""Batch acceptance for `site` and `relay` (SPEC §8.4; spec/mqtt.md §2, §6).
HTTP POST and the MQTT subscriber call exactly these functions, so a record is judged the same either way."""
import hashlib
import sqlite3
from typing import List, Optional, Tuple

from . import clock, db
from .core import packet as packets

MAX_BATCH = 32
PACKET = 130
ENVELOPE = 214
TIME_WINDOW_S = 86400


class BatchError(Exception):
    """The whole batch is refused (HTTP status, or `status` in the MQTT ack)."""

    def __init__(self, status: int, code: str, message: str = ""):
        super().__init__(code)
        self.status, self.code, self.message = status, code, message


def record_cost(body: bytes) -> int:
    """Tokens for the 120/min packet limit, before the length is checked."""
    return max(1, len(body) // PACKET)


def split(body: bytes, allow_envelopes: bool) -> Tuple[List[bytes], int]:
    """N × 130 (or, for badges, N × 214) bytes into records. 400 for a bad length, 413 for N > 32."""
    if not body:
        raise BatchError(400, "BAD_REQUEST", "empty batch")
    if len(body) % PACKET == 0:
        size = PACKET
    elif allow_envelopes and len(body) % ENVELOPE == 0:
        size = ENVELOPE
    else:
        raise BatchError(400, "BAD_REQUEST", "length is not a multiple of 130" + (" or 214" if allow_envelopes else ""))
    if len(body) // size > MAX_BATCH:
        raise BatchError(413, "TOO_LARGE", "more than 32 records")
    return [body[i:i + size] for i in range(0, len(body), size)], size


def _require_root(settings) -> bytes:
    if settings.root_pub is None:
        raise BatchError(503, "UNAVAILABLE", "root key not provisioned")
    return settings.root_pub


def _cert_lookup(registry: sqlite3.Connection):
    def get_cert(device_id: bytes) -> Optional[bytes]:
        row = registry.execute("SELECT cert FROM devices WHERE device_id = ?", (device_id.hex(),)).fetchone()
        return bytes(row[0]) if row else None
    return get_cert


def _new_result() -> dict:
    return {"accepted": 0, "duplicates": 0, "rejected": []}


def ingest_site(settings, records: List[bytes], topic_device_id: Optional[bytes] = None) -> dict:
    """Station packets: verify_packet → type 1 → (MQTT: device_id = topic) → registered station → |time − now| ≤ 1 day
    → same (device_id, counter): same bytes = duplicate, other bytes = E-09."""
    root_pub = _require_root(settings)
    result = _new_result()
    registry = db.connect(settings.data_dir, "registry")
    site = db.connect(settings.data_dir, "site")
    try:
        get_cert = _cert_lookup(registry)
        stations = {row[0] for row in site.execute("SELECT station_id FROM stations")}
        now = clock.now()
        for i, p in enumerate(records):
            code = packets.verify_packet(p, get_cert, root_pub)
            if code is None and p[1] != packets.TYPE_STATION:
                code = "NOT_SITE_STATION"
            if code is None and topic_device_id is not None and p[2:10] != topic_device_id:
                code = "DEVICE_MISMATCH"
            if code is None and p[2:10].hex() not in stations:
                code = "NOT_SITE_STATION"
            fields = packets.parse_packet(p) if code is None else None
            if code is None and abs(fields.time - now) > TIME_WINDOW_S:
                code = "TIME"
            if code is None:
                code = _store_site_packet(site, p, fields, now, result)
            if code is not None:
                result["rejected"].append({"i": i, "code": code})
        site.commit()
    finally:
        site.close()
        registry.close()
    return result


def _store_site_packet(site: sqlite3.Connection, p: bytes, fields, now: int, result: dict) -> Optional[str]:
    device = fields.device_id.hex()
    for _ in range(2):  # a second pass covers a concurrent insert of the same counter (HTTP and MQTT at once)
        row = site.execute("SELECT raw FROM packets WHERE device_id = ? AND counter = ?",
                           (device, fields.counter)).fetchone()
        if row is not None:
            if bytes(row[0]) == p:
                result["duplicates"] += 1
                return None
            return "E-09"
        try:
            site.execute("INSERT INTO packets(hash, device_id, counter, t, raw, received_at) VALUES (?, ?, ?, ?, ?, ?)",
                         (hashlib.sha256(p).digest(), device, fields.counter, fields.time, p, now))
            result["accepted"] += 1
            return None
        except sqlite3.IntegrityError:
            continue
    return "E-09"


def ingest_badge(settings, path_device_id: bytes, records: List[bytes], size: int) -> dict:
    """Badge records into the paired inbox. 130 B: verify_packet → type 2 → device_id = path → duplicate by hash.
    214 B (D-06): "PSE1" → device_id = path → duplicate by hash; the wallet checks the signature after opening it.
    No inbox for the badge: 409 for the whole batch."""
    root_pub = _require_root(settings) if size == PACKET else None
    result = _new_result()
    registry = db.connect(settings.data_dir, "registry")
    relay = db.connect(settings.data_dir, "relay")
    try:
        row = relay.execute("SELECT inbox_id FROM inboxes WHERE device_id = ?", (path_device_id.hex(),)).fetchone()
        if row is None:
            raise BatchError(409, "CONFLICT", "not paired")
        inbox_id = row[0]
        get_cert = _cert_lookup(registry)
        now = clock.now()
        for i, p in enumerate(records):
            if size == PACKET:
                code = packets.verify_packet(p, get_cert, root_pub)
                if code is None and p[1] != packets.TYPE_BADGE:
                    code = "NOT_BADGE"  # D-07 (accepted): §8.4 names no code for "type 2" failing
                if code is None and p[2:10] != path_device_id:
                    code = "DEVICE_MISMATCH"
            else:
                code = "E-01" if p[:4] != b"PSE1" else ("DEVICE_MISMATCH" if p[4:12] != path_device_id else None)
            if code is None:
                try:
                    relay.execute("INSERT INTO items(inbox_id, h, raw, sealed, received_at) VALUES (?, ?, ?, ?, ?)",
                                  (inbox_id, hashlib.sha256(p).digest(), p, int(size == ENVELOPE), now))
                    result["accepted"] += 1
                except sqlite3.IntegrityError:
                    result["duplicates"] += 1
            else:
                result["rejected"].append({"i": i, "code": code})
        relay.commit()
    finally:
        relay.close()
        registry.close()
    return result
