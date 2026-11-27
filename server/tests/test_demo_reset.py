# SPDX-License-Identifier: AGPL-3.0-or-later
"""POST /v1/relay/admin/reset-demo (tools/demo_reset.sh): inboxes and shares go, claims and the registry stay."""
import hashlib
import os
import sqlite3

from fastapi.testclient import TestClient

from pasport_server import clock, config
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
OCTET = {"Content-Type": "application/octet-stream"}
BADGE_ID = KAT["keys"]["badge_pub"][:16]


def test_relay_reset_demo(tmp_path, monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: KAT["times"]["t0"] + 30)
    limiter.reset()
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    client = TestClient(create_app(settings))
    client.post("/v1/registry/certs", json={"cert": KAT["certs"]["badge"]["hex"]}, headers=ADMIN)
    client.post("/v1/relay/admin/claims", json={"device_id": BADGE_ID, "claim_hash": hashlib.sha256(b"CODE").hexdigest()},
                headers=ADMIN)
    pair = client.post("/v1/relay/pair", json={"device_id": BADGE_ID, "claim_code": "code"}).json()
    client.post(f"/v1/relay/badges/{BADGE_ID}/packets", content=bytes.fromhex(KAT["packets"]["B1"]["hex"]), headers=OCTET)
    client.post("/v1/relay/shares", content=b"x", headers=OCTET)

    assert client.post("/v1/relay/admin/reset-demo").status_code == 401
    assert client.post("/v1/relay/admin/reset-demo", headers=ADMIN).json() == {"inboxes": 1, "items": 1, "shares": 1}

    relay = sqlite3.connect(settings.data_dir / "relay.db")
    assert [relay.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("inboxes", "items", "shares", "claims")] == [
        0, 0, 0, 1]
    assert client.get(f"/v1/relay/inbox/{pair['inbox_id']}",
                      headers={"Authorization": f"Bearer {pair['inbox_token']}"}).status_code == 403
    assert client.get(f"/v1/registry/certs/{BADGE_ID}").status_code == 200
    # the sticker still pairs after the reset
    assert client.post("/v1/relay/pair", json={"device_id": BADGE_ID, "claim_code": "code"}).status_code == 201
