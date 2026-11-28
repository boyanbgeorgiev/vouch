# SPDX-License-Identifier: AGPL-3.0-or-later
"""D-13: B-Trust qualified timestamps. Nothing here talks to B-Trust: the checks run on one saved real token."""
import os
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pasport_server import btrust, clock, config, tsa
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

FIXTURES = Path(__file__).parent / "fixtures"
DAY_ROOT = KAT["merkle"]["mth_P1_P2_B1"]
TOKEN = (FIXTURES / "btrust_kat_day_root.tsr").read_bytes()  # a real B-Trust token for DAY_ROOT, 2026-11-28
FREE = (FIXTURES / "freetsa_kat_day_root.tsr").read_bytes()
GEN_TIME = 1795862397


def settings_for(tmp_path, **env):
    limiter.reset()
    return config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data"), **env})


def test_saved_token_verifies_offline():
    info = btrust.verify(DAY_ROOT, TOKEN)
    assert info["gen_time"] == GEN_TIME and info["policy"] == "0.4.0.2023.1.1" == btrust.POLICY
    assert info["serial"] == "03a36bdc2a4d" and info["der"] == TOKEN


@pytest.mark.parametrize("digest, token", [
    ("00" * 32, TOKEN),                                # a timestamp of other data
    (DAY_ROOT, TOKEN[:-40] + bytes(40)),               # a changed signature
    (DAY_ROOT, FREE),                                  # a real token of another TSA: not the BORICA chain
    (DAY_ROOT, b"not a token"),
    ("XYZ", TOKEN),
])
def test_everything_else_is_refused(digest, token):
    with pytest.raises(btrust.BtrustError):
        btrust.verify(digest, token)


def test_a_replayed_reply_is_refused_by_the_nonce():
    """stamp() makes a fresh query with a fresh nonce; an old reply for the same digest does not fit it."""
    sent = []

    def replay(url, query):
        sent.append((url, len(query)))
        return TOKEN

    with pytest.raises(btrust.BtrustError):
        btrust.stamp(DAY_ROOT, "http://tsa.invalid", post=replay)
    assert sent and sent[0][0] == "http://tsa.invalid"


def test_off_by_default_and_first_when_on(tmp_path):
    off = settings_for(tmp_path)
    assert off.tsa_btrust is False and [n for n, _ in tsa.tsa_list(off)] == ["freetsa", "digicert"]
    create_app(off)
    on = settings_for(tmp_path, PSP_TSA_BTRUST="1", PSP_TSA_BTRUST_DAILY_MAX="2")
    assert tsa.tsa_list(on)[0] == ("btrust", "http://tsa.b-trust.org")


def test_order_cap_and_the_free_flag(tmp_path, monkeypatch):
    settings = settings_for(tmp_path, PSP_TSA_BTRUST="1", PSP_TSA_BTRUST_DAILY_MAX="2")
    client = TestClient(create_app(settings))
    now = {"t": GEN_TIME + 5}
    monkeypatch.setattr(clock, "now", lambda: now["t"])
    calls = []

    def fake_ask(_settings, name, _url, _digest):
        calls.append(name)
        if name == "btrust":
            return TOKEN, GEN_TIME
        return FREE, GEN_TIME

    monkeypatch.setattr(tsa, "ask", fake_ask)
    first = client.post("/v1/relay/tsa", json={"digest": DAY_ROOT}).json()
    assert [t["tsa"] for t in first["tokens"]] == ["btrust"] and calls == ["btrust"]
    # a check that only wants to know a TSA answers does not spend a qualified stamp
    assert [t["tsa"] for t in client.post("/v1/relay/tsa", json={"digest": DAY_ROOT, "free": True}).json()["tokens"]] == ["freetsa"]
    assert [t["tsa"] for t in client.post("/v1/relay/tsa", json={"digest": DAY_ROOT}).json()["tokens"]] == ["btrust"]
    # the cap of 2 real requests for this UTC day is reached: the free TSA stamps from here on
    assert tsa.btrust_used_today(settings) == 2
    assert [t["tsa"] for t in client.post("/v1/relay/tsa", json={"digest": DAY_ROOT}).json()["tokens"]] == ["freetsa"]
    # the next UTC day starts a new count
    now["t"] += 86400
    assert [t["tsa"] for t in client.post("/v1/relay/tsa", json={"digest": DAY_ROOT}).json()["tokens"]] == ["btrust"]
    rows = sqlite3.connect(settings.data_dir / "relay.db").execute("SELECT tsa, ok FROM tsa_log ORDER BY rowid").fetchall()
    assert rows == [("btrust", 1), ("freetsa", 1), ("btrust", 1), ("freetsa", 1), ("btrust", 1)]


def test_a_failed_btrust_request_falls_back_and_still_counts(tmp_path, monkeypatch):
    settings = settings_for(tmp_path, PSP_TSA_BTRUST="1")
    client = TestClient(create_app(settings))
    monkeypatch.setattr(clock, "now", lambda: GEN_TIME + 5)

    def fake_ask(_settings, name, _url, _digest):
        if name == "btrust":
            raise tsa.TsaError("HTTP 503")
        return FREE, GEN_TIME

    monkeypatch.setattr(tsa, "ask", fake_ask)
    body = client.post("/v1/relay/tsa", json={"digest": DAY_ROOT}).json()
    assert [t["tsa"] for t in body["tokens"]] == ["freetsa"] and body["errors"] == [{"tsa": "btrust", "error": "HTTP 503"}]
    assert tsa.btrust_used_today(settings) == 1


def test_the_server_recognises_a_btrust_token_even_when_btrust_is_off(tmp_path):
    settings = settings_for(tmp_path)
    client = TestClient(create_app(settings))
    out = tsa.check(settings, DAY_ROOT, TOKEN)
    assert out == {"ok": True, "tsa": "btrust", "gen_time": GEN_TIME, "reason": None}
    import base64
    r = client.post("/v1/relay/tsa/verify", json={"digest": DAY_ROOT, "tsr": base64.urlsafe_b64encode(TOKEN).rstrip(b"=").decode()}).json()
    assert r["ok"] is True and r["tsa"] == "btrust"
    assert tsa.check(settings, "00" * 32, TOKEN)["reason"] == "E-07"
