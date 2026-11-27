# SPDX-License-Identifier: AGPL-3.0-or-later
"""Shared parts of sim_station.py and sim_badge.py. Seeds are never printed."""
import argparse
import json
import os
import random
import ssl
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

import httpx

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "server"))

from pasport_server.core import cert as certs  # noqa: E402
from pasport_server.core import ed25519  # noqa: E402
from pasport_server.core import packet as packets  # noqa: E402

OCTET = {"Content-Type": "application/octet-stream"}


def add_args(parser: argparse.ArgumentParser, kind: str) -> None:
    parser.add_argument("--server", default="http://127.0.0.1:8000", help="base URL of the backend")
    keys = parser.add_mutually_exclusive_group()
    keys.add_argument("--seed-file", type=Path, default=REPO / "secrets" / f"sim_{kind}.key",
                      help=f"32-byte seed from `provision.py device --sim` (default secrets/sim_{kind}.key)")
    keys.add_argument("--kat", action="store_true",
                      help="use the public KAT key; only for a test server that trusts the KAT root")
    parser.add_argument("--count", type=int, default=0, help="packets to send; 0 = until Ctrl+C")
    parser.add_argument("--tamper", action="store_true",
                        help="send one batch: a good packet and the same packet with one byte changed, then stop")
    parser.add_argument("--mqtt", metavar="URL",
                        help="send batches over MQTT like the firmware (spec/mqtt.md), e.g. wss://passport.stampr.eu/mqtt; "
                             "password from PSP_MQTT_PASS")


def load_seed(args, kind: str) -> bytes:
    if args.kat:
        vectors = json.loads((REPO / "spec" / "vectors.json").read_text(encoding="utf-8"))
        return bytes.fromhex(vectors["seeds"][kind]["seed"])
    try:
        seed = args.seed_file.read_bytes()
    except OSError:
        sys.exit(f"no seed file {args.seed_file}; create it with `provision.py device --sim --type {kind}`")
    if len(seed) != 32:
        sys.exit(f"{args.seed_file} is not a 32-byte seed")
    return seed


def fetch_cert(client: httpx.Client, device_id: str, kat_kind: str = "") -> certs.Cert:
    r = client.get(f"/v1/registry/certs/{device_id}")
    if r.status_code == 404 and kat_kind:  # --kat against a registry without the KAT certificates
        vectors = json.loads((REPO / "spec" / "vectors.json").read_text(encoding="utf-8"))
        return certs.parse_cert(bytes.fromhex(vectors["certs"][kat_kind]["hex"]))
    if r.status_code == 404:
        sys.exit(f"device {device_id} is not in the registry; run `provision.py device --sim` first")
    r.raise_for_status()
    return certs.parse_cert(bytes.fromhex(r.json()["cert"]))


def last_closed_interval(interval_s: int) -> int:
    """Start of the newest interval that has ended."""
    return (int(time.time()) // interval_s - 1) * interval_s


def wait_for_next_boundary(interval_s: int) -> None:
    time.sleep(interval_s - time.time() % interval_s + 0.2)


def tampered(p: bytes) -> bytes:
    """The same packet with one byte of v0 changed: the old signature no longer fits (E-05)."""
    return p[:20] + bytes([p[20] ^ 0x01]) + p[21:]


def report(label: str, response: httpx.Response) -> None:
    try:
        body = response.json()
    except ValueError:
        body = response.text
    print(f"{label} -> HTTP {response.status_code} {json.dumps(body, ensure_ascii=False)}", flush=True)


class MqttLink:
    """Reference client of spec/mqtt.md, the same steps as the firmware: client id = device_id, user
    pasport-device, retained status with LWT {"online":false}, ack subscription before any batch, one batch
    in flight (stop-and-wait), a new 8-hex batch id for every publish, ack matched by batch, 10 s timeout."""

    ACK_TIMEOUT = 10.0

    def __init__(self, url: str, branch: str, device_id: str, device_type: int, fw: str = "sim-0.1.0"):
        import paho.mqtt.client as mqtt

        password = os.environ.get("PSP_MQTT_PASS", "")
        if not password:
            sys.exit("set PSP_MQTT_PASS (the device password from secrets.h; it is never printed)")
        u = urlparse(url)
        self.base = f"pasport/v1/{branch}/{device_id}"
        self.batch = random.getrandbits(32)
        self._acks = {}
        self._cv = threading.Condition()
        self._ready = threading.Event()
        self.client = mqtt.Client(callback_api_version=mqtt.CallbackAPIVersion.VERSION2, client_id=device_id,
                                  transport="websockets" if u.scheme in ("ws", "wss") else "tcp", clean_session=True)
        if u.scheme in ("ws", "wss"):
            self.client.ws_set_options(path=u.path or "/mqtt")
        if u.scheme in ("wss", "mqtts"):
            self.client.tls_set(cert_reqs=ssl.CERT_REQUIRED)
        self.client.username_pw_set("pasport-device", password)
        self.client.will_set(f"{self.base}/status", '{"online":false}', qos=1, retain=True)
        status = json.dumps({"online": True, "type": device_type, "fw": fw}, separators=(",", ":"))

        def on_connect(client, userdata, flags, rc, props):
            if rc.is_failure:
                print(f"MQTT connect refused: {rc}", flush=True)
                return
            client.subscribe(f"{self.base}/ack", qos=1)
            client.publish(f"{self.base}/status", status, qos=1, retain=True)

        def on_message(client, userdata, msg):
            try:
                ack = json.loads(msg.payload)
            except ValueError:
                return
            with self._cv:
                self._acks[ack.get("batch")] = ack
                self._cv.notify_all()

        self.client.on_connect = on_connect
        self.client.on_subscribe = lambda *a: self._ready.set()
        self.client.on_message = on_message
        port = u.port or {"wss": 443, "ws": 80, "mqtts": 8883}.get(u.scheme, 1883)
        self.client.connect(u.hostname, port, keepalive=30)
        self.client.loop_start()
        if not self._ready.wait(15):
            sys.exit(f"MQTT: no subscription to {self.base}/ack within 15 s")

    def send(self, records: bytes) -> dict:
        """Publishes one batch and waits for its ack; on timeout returns {"status": None}. The next call uses
        a new batch id, so a retry of the same records is also a new batch (duplicates are answered as such)."""
        self.batch = (self.batch + 1) & 0xFFFFFFFF
        batch = f"{self.batch:08x}"
        self.client.publish(f"{self.base}/packets/{batch}", records, qos=1)
        with self._cv:
            if not self._cv.wait_for(lambda: batch in self._acks, timeout=self.ACK_TIMEOUT):
                return {"batch": batch, "status": None, "error": {"code": "TIMEOUT"}}
            return self._acks.pop(batch)

    def close(self) -> None:
        self.client.publish(f"{self.base}/status", '{"online":false}', qos=1, retain=True).wait_for_publish(5)
        self.client.disconnect()
        self.client.loop_stop()


def report_ack(label: str, ack: dict) -> None:
    print(f"{label} -> MQTT ack {json.dumps(ack, ensure_ascii=False)}", flush=True)


__all__ = ["add_args", "load_seed", "fetch_cert", "last_closed_interval", "wait_for_next_boundary", "tampered",
           "report", "report_ack", "MqttLink", "ed25519", "packets", "OCTET"]
