#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/e2e.sh only: a D-02 certificate for a KAT device key (station or badge), signed by the public KAT root and
issued an hour ago, in demo mode. The KAT certificates in spec/vectors.json are dated in the future, which rightly
gives W-11, so the end-to-end run needs fresh ones."""
import json
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "server"))
from pasport_server.core import cert as c, ed25519 as e  # noqa: E402


def main() -> int:
    kind = sys.argv[1]
    v = json.loads((REPO / "spec" / "vectors.json").read_text())
    station = kind == "station"
    root = bytes.fromhex(v["seeds"]["root"]["seed"])
    dev = bytes.fromhex(v["seeds"][kind]["seed"])
    body = c.cert_body(1 if station else 2, c.FLAG_DEMO, e.public_key(dev), "BURGAS01" if station else "",
                       int(time.time()) - 3600, 10, 60, 0 if station else 12000, e.public_key(root))
    print(c.sign_cert(body, root).hex())
    return 0


if __name__ == "__main__":
    sys.exit(main())
