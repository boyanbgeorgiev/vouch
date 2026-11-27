# SPDX-License-Identifier: AGPL-3.0-or-later
"""S2.4: TSA proxy and check (T-14 offline part), shares (K-05), status (A-04 over the API), teams (F-26),
bankruptcy (T-15), reset-demo, body limits (§8.5) and the TTL cleanup (T-13)."""
import base64
import hashlib
import os
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pasport_server import clock, config, db, tsa
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
OCTET = {"Content-Type": "application/octet-stream"}
T0 = KAT["times"]["t0"]
STATION_ID = KAT["keys"]["station_pub"][:16]
P1, P2 = (bytes.fromhex(KAT["packets"][n]["hex"]) for n in ("P1", "P2"))
DAY_ROOT = KAT["merkle"]["mth_P1_P2_B1"]
TOKEN = (Path(__file__).parent / "fixtures" / "freetsa_kat_day_root.tsr").read_bytes()  # real FreeTSA token for DAY_ROOT


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


@pytest.fixture
def now(monkeypatch):
    state = {"t": T0 + 15}
    monkeypatch.setattr(clock, "now", lambda: state["t"])
    return state


@pytest.fixture
def env(tmp_path, now):
    limiter.reset()
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data"), "PSP_BRIGADIER_TOKEN": "b" * 40})
    return TestClient(create_app(settings)), settings


@pytest.fixture
def demo(env):
    """KAT certs in the registry, then reset-demo: the station and the three demo teams."""
    client, settings = env
    for name in ("station", "badge"):
        client.post("/v1/registry/certs", json={"cert": KAT["certs"][name]["hex"], "label": name}, headers=ADMIN)
    assert client.post("/v1/site/admin/reset-demo", headers=ADMIN).json() == {"ok": True}
    return client, settings


# ---- TSA --------------------------------------------------------------------------------------------

def test_tsa_check_saved_token(env):
    _, settings = env
    out = tsa.check(settings, DAY_ROOT, TOKEN)
    assert out["ok"] is True and out["tsa"] == "freetsa" and out["reason"] is None
    assert 1795700000 < out["gen_time"] < T0
    assert tsa.check(settings, "00" * 32, TOKEN)["reason"] == "E-07"
    assert tsa.check(settings, DAY_ROOT, b"not a token")["reason"] == "E-08"
    assert tsa.check(settings, DAY_ROOT, TOKEN[:-40] + bytes(40))["reason"] == "E-08"


def test_tsa_falls_back_and_logs_only_hashes(env, monkeypatch):
    client, settings = env
    calls = []

    def fake_ask(_settings, name, _url, digest_hex):
        calls.append(name)
        if name == "freetsa":
            raise tsa.TsaError("timeout")
        return TOKEN, 1795801621

    monkeypatch.setattr(tsa, "ask", fake_ask)
    r = client.post("/v1/relay/tsa", json={"digest": DAY_ROOT})
    assert r.status_code == 200
    body = r.json()
    assert [t["tsa"] for t in body["tokens"]] == ["digicert"] and body["tokens"][0]["tsr"] == b64url(TOKEN)
    assert body["errors"] == [{"tsa": "freetsa", "error": "timeout"}]
    assert calls == ["freetsa", "digicert"]
    rows = sqlite3.connect(settings.data_dir / "relay.db").execute("SELECT digest, tsa, ok, gen_time FROM tsa_log").fetchall()
    assert rows == [(bytes.fromhex(DAY_ROOT), "freetsa", 0, None), (bytes.fromhex(DAY_ROOT), "digicert", 1, 1795801621)]


def test_tsa_502_and_bad_digest(env, monkeypatch):
    client, _ = env
    monkeypatch.setattr(tsa, "ask", lambda *a: (_ for _ in ()).throw(tsa.TsaError("down")))
    assert client.post("/v1/relay/tsa", json={"digest": DAY_ROOT}).status_code == 502
    assert client.post("/v1/relay/tsa", json={"digest": "xyz"}).status_code == 400


def test_tsa_verify_endpoint(env):
    client, _ = env
    r = client.post("/v1/relay/tsa/verify", json={"digest": DAY_ROOT, "tsr": b64url(TOKEN)}).json()
    assert r["ok"] is True and r["tsa"] == "freetsa"


@pytest.mark.skipif(os.environ.get("PSP_TEST_NETWORK") != "1", reason="set PSP_TEST_NETWORK=1 for the live FreeTSA test")
def test_tsa_live_freetsa(env):
    """T-14 with network: a real token from FreeTSA that passes openssl ts -verify."""
    _, settings = env
    digest = hashlib.sha256(os.urandom(32)).hexdigest()
    der, gen_time = tsa.ask(settings, "freetsa", settings.tsa_freetsa_url, digest)
    assert tsa.check(settings, digest, der)["ok"] is True


# ---- shares -----------------------------------------------------------------------------------------

def test_share_lifecycle(env, now):
    client, _ = env
    r = client.post("/v1/relay/shares", content=b"PSH1-blob", headers={**OCTET, "X-Share-Max-Views": "2"})
    assert r.status_code == 201
    share = r.json()
    assert len(share["share_id"]) == 22 and share["expires_at"] == now["t"] + 7 * 86400
    got = client.get(f"/v1/relay/shares/{share['share_id']}")
    assert got.content == b"PSH1-blob" and got.headers["cache-control"] == "no-store"
    assert client.get(f"/v1/relay/shares/{share['share_id']}").status_code == 200
    assert client.get(f"/v1/relay/shares/{share['share_id']}").status_code == 410  # out of views
    assert client.delete(f"/v1/relay/shares/{share['share_id']}", headers={"X-Delete-Token": "nope"}).status_code == 403
    assert client.delete(f"/v1/relay/shares/{share['share_id']}",
                         headers={"X-Delete-Token": share["delete_token"]}).status_code == 204
    assert client.get(f"/v1/relay/shares/{share['share_id']}").status_code == 404


def test_share_expiry_and_limits(env, now):
    client, _ = env
    sid = client.post("/v1/relay/shares", content=b"x", headers={**OCTET, "X-Share-TTL-Days": "1"}).json()["share_id"]
    now["t"] += 86400
    assert client.get(f"/v1/relay/shares/{sid}").status_code == 410
    assert client.post("/v1/relay/shares", content=b"x", headers={**OCTET, "X-Share-TTL-Days": "31"}).status_code == 400
    assert client.post("/v1/relay/shares", content=b"x" * (2 * 1024 * 1024 + 1), headers=OCTET).status_code == 413
    for _ in range(8):  # 2 tokens used above (the 413 never reaches the limiter); the 11th is refused
        assert client.post("/v1/relay/shares", content=b"x", headers=OCTET).status_code == 201
    assert client.post("/v1/relay/shares", content=b"x", headers=OCTET).status_code == 429


def test_json_body_limit(env):
    client, _ = env
    r = client.post("/v1/relay/pair", content=b"{" + b" " * 70000 + b"}", headers={"Content-Type": "application/json"})
    assert r.status_code == 413


# ---- status, teams, bankruptcy ----------------------------------------------------------------------

def test_reset_demo_and_status(demo, now):
    client, _ = demo
    info = client.get("/v1/site/info").json()
    assert info["stations"] == [{"station_id": STATION_ID, "label": "station", "packets": 0, "last_time": None}]
    assert info["site_code"] == "BURGAS01"
    assert {t["team_id"]: t["state"] for t in client.get("/v1/site/status").json()["teams"]} == {
        "a": "GREY", "b": "GREY", "c": "GREY"}

    assert client.post("/v1/site/packets", content=P1 + P2, headers=OCTET).json()["accepted"] == 2
    status = client.get("/v1/site/status").json()
    assert status["station"] == {"id": STATION_ID, "label": "station", "last_time": T0 + 10, "fresh": True}
    assert status["demo"] is True and status["time_scale"] == 60
    assert status["wbgt5"] == pytest.approx((30.9 + 31.225) / 2, abs=0.01)
    teams = {t["team_id"]: t for t in status["teams"]}
    assert (teams["a"]["state"], teams["a"]["work_min"]) == ("RED", 50)
    assert (teams["b"]["state"], teams["b"]["work_min"], teams["b"]["rest_min"]) == ("RED", 10, 50)
    assert teams["c"]["state"] == "BLACK" and teams["c"]["message_key"] == "status.black"

    now["t"] = T0 + 10 + 31  # the last packet is 31 s old with interval_s 10
    status = client.get("/v1/site/status").json()
    assert status["station"]["fresh"] is False and status["wbgt5"] is None
    assert {t["state"] for t in status["teams"]} == {"GREY"}

    latest = client.get(f"/v1/site/stations/{STATION_ID}/latest").json()
    assert latest["packet"] == P2.hex() and latest["derived"]["wbgt"] == pytest.approx(31.225, abs=0.01)
    page = client.get(f"/v1/site/stations/{STATION_ID}/packets?after=1").json()
    assert page == {"packets": [P2.hex()], "next_after": 2}


def test_teams_put(demo):
    client, _ = demo
    body = {"name": "Екип Б", "workload": "moderate", "clothing": "sms", "acclimatized": True}
    assert client.put("/v1/site/teams/b", json=body).status_code == 401
    assert client.put("/v1/site/teams/b", json=body, headers={"Authorization": "Bearer " + "b" * 40}).json() == {
        "team_id": "b", **body}
    assert client.put("/v1/site/teams/b", json={**body, "workload": "sprint"}, headers=ADMIN).status_code == 400


def test_bankrupt(demo):
    """T-15: site.db is empty; registry.db and relay.db are unchanged; the board has no data."""
    client, settings = demo
    client.post("/v1/site/packets", content=P1 + P2, headers=OCTET)
    claim = hashlib.sha256(b"ABCDEFGHJKMN").hexdigest()
    client.post("/v1/relay/admin/claims", json={"device_id": KAT["keys"]["badge_pub"][:16], "claim_hash": claim},
                headers=ADMIN)

    def dump(name):
        conn = sqlite3.connect(settings.data_dir / f"{name}.db")
        tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        out = {t: conn.execute(f"SELECT * FROM {t} ORDER BY 1").fetchall() for t in tables}
        conn.close()
        return out

    registry_before, relay_before = dump("registry"), dump("relay")
    assert client.post("/v1/site/admin/bankrupt", json={"confirm": "no"}, headers=ADMIN).status_code == 400
    assert client.post("/v1/site/admin/bankrupt", json={"confirm": "FALIT"}).status_code == 401
    assert client.post("/v1/site/admin/bankrupt", json={"confirm": "FALIT"}, headers=ADMIN).json() == {"deleted": True}
    site = dump("site")
    assert all(rows == [] for rows in site.values()) and set(site) >= {"packets", "stations", "teams"}
    assert dump("registry") == registry_before and dump("relay") == relay_before
    status = client.get("/v1/site/status").json()
    assert status["station"] is None and status["wbgt5"] is None and status["teams"] == []
    assert client.post("/v1/site/packets", content=P1, headers=OCTET).json()["rejected"] == [
        {"i": 0, "code": "NOT_SITE_STATION"}]


# ---- TTL cleanup ------------------------------------------------------------------------------------

def test_cleanup_ttl(demo, now):
    """T-13: the TTL job deletes inbox items after PSP_INBOX_TTL_H, expired shares and old tsa_log rows."""
    client, settings = demo
    badge = KAT["keys"]["badge_pub"][:16]
    client.post("/v1/relay/admin/claims", json={"device_id": badge, "claim_hash": hashlib.sha256(b"CODE").hexdigest()},
                headers=ADMIN)
    assert client.post("/v1/relay/pair", json={"device_id": badge, "claim_code": "code"}).status_code == 201
    b1 = bytes.fromhex(KAT["packets"]["B1"]["hex"])
    assert client.post(f"/v1/relay/badges/{badge}/packets", content=b1, headers=OCTET).json()["accepted"] == 1
    client.post("/v1/relay/shares", content=b"x", headers={**OCTET, "X-Share-TTL-Days": "1"})
    assert db.cleanup(settings.data_dir, now["t"] + 3600, settings.inbox_ttl_h) == {"items": 0, "shares": 0, "tsa_log": 0}
    assert db.cleanup(settings.data_dir, now["t"] + 73 * 3600, settings.inbox_ttl_h) == {
        "items": 1, "shares": 1, "tsa_log": 0}
