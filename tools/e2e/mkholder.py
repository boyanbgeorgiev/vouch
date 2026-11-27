#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/e2e.sh only: a D-09 holder card (PSPH1...) for the KAT badge, DEMO, signed by the public KAT root and
issued an hour ago. The KAT attestation in spec/vectors.json is dated after an end-to-end run's records, which
rightly gives W-14, so the run needs a fresh one."""
import json
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "server"))
from pasport_server.core import ed25519 as e, holder as h  # noqa: E402


def main() -> int:
    name = sys.argv[1]
    v = json.loads((REPO / "spec" / "vectors.json").read_text())
    root = bytes.fromhex(v["seeds"]["root"]["seed"])
    badge_id = bytes.fromhex(v["keys"]["badge_pub"])[:8]
    salt = bytes.fromhex(v["d09"]["salt"]["first_16_of_sha256"])
    body = h.att_body(h.FLAG_DEMO, badge_id, h.holder_commit(salt, name), "SYNDDEMO", int(time.time()) - 3600,
                      e.public_key(root))
    print(h.card_text(h.sign_att(body, root), salt, name))
    return 0


if __name__ == "__main__":
    sys.exit(main())
