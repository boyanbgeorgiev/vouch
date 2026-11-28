# SPDX-License-Identifier: AGPL-3.0-or-later
"""D-11: the demo devices inside the backend (demo.py). The same ingest path as real devices."""
import hashlib
import os

import pytest
from fastapi.testclient import TestClient

from pasport_server import clock, config, db
from pasport_server.core import packet as packets
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
T0 = KAT["times"]["t0"]
STATION_ID = KAT["keys"]["station_pub"][:16]
BADGE_ID = KAT["keys"]["badge_pub"][:16]


@pytest.fixture
def app(tmp_path, monkeypatch):
    limiter.reset()
    monkeypatch.setattr(clock, "now", lambda: T0 + 15)
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    return create_app(settings), settings


def configure(client, settings):
    settings.demo_dir.mkdir(parents=True)
    for name in ("station", "badge"):
        (settings.demo_dir / f"{name}.key").write_bytes(bytes.fromhex(KAT["seeds"][name]["seed"]))
        client.post("/v1/registry/certs", json={"cert": KAT["certs"][name]["hex"], "label": f"SIM {name}"}, headers=ADMIN)
    client.post("/v1/site/admin/reset-demo", headers=ADMIN)


def test_state_without_keys_and_start_refused(app):
    client = TestClient(app[0])
    state = client.get("/v1/demo/state").json()
    assert state["configured"] is False and state["running"] is False
    assert {"station_key", "badge_key"} <= set(state["missing"])
    assert client.post("/v1/demo/start", json={}, headers=ADMIN).status_code == 409
    assert client.post("/v1/demo/start", json={}).status_code == 401


def test_tick_sends_signed_packets_through_ingest(app):
    application, settings = app
    client = TestClient(application)
    configure(client, settings)
    demo = application.state.demo
    state = client.get("/v1/demo/state").json()
    assert state["configured"] and state["station_id"] == STATION_ID and state["badge_id"] == BADGE_ID
    assert state["station_on_site"] and not state["badge_paired"] and state["interval_s"] == 10

    demo.tick(T0)  # the badge is not paired yet: its packet is refused with 409, which is not an error
    assert demo.sent == {"station": 1, "badge": 0} and demo.note is None
    latest = client.get(f"/v1/site/stations/{STATION_ID}/latest").json()
    station_packet = bytes.fromhex(latest["packet"])
    assert packets.parse_packet(station_packet).time == T0 and 29.5 < latest["derived"]["wbgt"] < 32.5

    claim = client.post("/v1/demo/claim", headers=ADMIN).json()
    assert claim["payload"] == f"PSPB1.{BADGE_ID}.{claim['claim_code']}" and len(claim["claim_code"]) == 12
    paired = client.post("/v1/relay/pair", json={"device_id": BADGE_ID, "claim_code": claim["claim_code"]}).json()
    assert client.get("/v1/demo/state").json()["badge_paired"]

    demo.set_levels("hammer", "extreme")
    demo.tick(T0 + 10)
    assert demo.sent == {"station": 2, "badge": 1}
    inbox = client.get(f"/v1/relay/inbox/{paired['inbox_id']}", headers={"Authorization": f"Bearer {paired['inbox_token']}"}).json()
    badge_packet = packets.parse_packet(bytes.fromhex(inbox["items"][0]["data"]))
    newest = bytes.fromhex(client.get(f"/v1/site/stations/{STATION_ID}/latest").json()["packet"])
    assert badge_packet.linked_hash == hashlib.sha256(newest).digest()
    assert 95 < badge_packet.values[0] < 107
    assert client.get(f"/v1/site/stations/{STATION_ID}/latest").json()["derived"]["wbgt"] > 34

    demo.tick(T0 + 10)  # the same interval again is a duplicate, never a second record
    assert demo.sent == {"station": 2, "badge": 1}


def test_after_bankruptcy_the_station_is_refused(app):
    application, settings = app
    client = TestClient(application)
    configure(client, settings)
    client.post("/v1/site/admin/bankrupt", json={"confirm": "FALIT"}, headers=ADMIN)
    application.state.demo.tick(T0)
    state = client.get("/v1/demo/state").json()
    assert state["station_on_site"] is False and state["sent"]["station"] == 0


def test_start_stop_and_levels(app):
    application, settings = app
    with TestClient(application) as client:
        configure(client, settings)
        assert client.post("/v1/demo/start", json={"noise": "loud"}, headers=ADMIN).status_code == 400
        started = client.post("/v1/demo/start", json={"noise": "quiet", "heat": "room", "minutes": 5}, headers=ADMIN).json()
        assert started["running"] and started["noise"] == "quiet" and started["heat"] == "room"
        assert client.post("/v1/demo/levels", json={"noise": "hammer"}, headers=ADMIN).json()["noise"] == "hammer"
        assert client.post("/v1/demo/levels", json={"heat": "x"}, headers=ADMIN).status_code == 400
        assert client.post("/v1/demo/stop", headers=ADMIN).json()["running"] is False
        assert client.get("/v1/demo/holder-card", headers=ADMIN).status_code == 404
