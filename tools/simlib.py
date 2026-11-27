# SPDX-License-Identifier: AGPL-3.0-or-later
"""Shared parts of sim_station.py and sim_badge.py. Seeds are never printed."""
import argparse
import json
import sys
import time
from pathlib import Path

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


def fetch_cert(client: httpx.Client, device_id: str) -> certs.Cert:
    r = client.get(f"/v1/registry/certs/{device_id}")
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


__all__ = ["add_args", "load_seed", "fetch_cert", "last_closed_interval", "wait_for_next_boundary", "tampered",
           "report", "ed25519", "packets", "OCTET"]
