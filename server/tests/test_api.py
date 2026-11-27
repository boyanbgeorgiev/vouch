# SPDX-License-Identifier: AGPL-3.0-or-later
"""S1.2: registry, site/packets, relay pairing, badge packets and inbox over HTTP (parts of T-11, T-12, T-13),
and the MQTT batch handler (spec/mqtt.md §3, §6). The server trusts the KAT root; the clock is fixed near t0."""
import hashlib
import json
import os
import sqlite3

import pytest
from fastapi.testclient import TestClient

from pasport_server import clock, config, mqtt
from pasport_server.core import ed25519
from pasport_server.core import packet as packets
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
T0 = KAT["times"]["t0"]
STATION_ID = KAT["keys"]["station_pub"][:16]
BADGE_ID = KAT["keys"]["badge_pub"][:16]
P1, P2, B1 = (bytes.fromhex(KAT["packets"][n]["hex"]) for n in ("P1", "P2", "B1"))
ENVELOPE = bytes.fromhex(KAT["d06"]["envelope"])
CLAIM = "ABCD-EFGH-JKMN"
OCTET = {"Content-Type": "application/octet-stream"}


def station_packet(counter: int, time: int, values=(40.0, 27.0, 33.0, 60.0)) -> bytes:
    seed = bytes.fromhex(KAT["seeds"]["station"]["seed"])
    body = packets.packet_body(1, ed25519.public_key(seed)[:8], counter, time, values)
    return packets.sign_packet(body, seed)


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: T0 + 30)
    limiter.reset()
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    client = TestClient(create_app(settings))
    return client, settings


@pytest.fixture
def seeded(env):
    client, settings = env
    for name in ("station", "badge"):
        r = client.post("/v1/registry/certs", json={"cert": KAT["certs"][name]["hex"], "label": name}, headers=ADMIN)
        assert r.status_code == 201, r.text
    assert client.post("/v1/site/admin/stations", json={"station_id": STATION_ID, "label": "Бургас-1"},
                       headers=ADMIN).status_code == 201
    claim_hash = hashlib.sha256(CLAIM.replace("-", "").encode()).hexdigest()
    assert client.post("/v1/relay/admin/claims", json={"device_id": BADGE_ID, "claim_hash": claim_hash},
                       headers=ADMIN).status_code == 201
    return client, settings


def pair(client, code=CLAIM, recipient=None):
    body = {"device_id": BADGE_ID, "claim_code": code}
    if recipient:
        body["recipient_pub"] = recipient
    return client.post("/v1/relay/pair", json=body)


# ---- registry ---------------------------------------------------------------------------------------

def test_registry_root(env):
    client, _ = env
    body = client.get("/v1/registry/root").json()
    assert body["root_pub"] == KAT["keys"]["root_pub"]
    assert body["root_key_id"] == KAT["keys"]["root_key_id"]
    assert body["fingerprint"].replace("-", "") == KAT["keys"]["root_key_id"]


def test_registry_holders(seeded):
    """T-27: the attestation only, one per badge; a second holder for the same badge is 409."""
    client, settings = seeded
    att = KAT["d09"]["att"]
    assert client.post("/v1/registry/holders", json={"att": att}).status_code == 401
    assert client.get(f"/v1/registry/holders/{BADGE_ID}").status_code == 404
    r = client.post("/v1/registry/holders", json={"att": att}, headers=ADMIN)
    assert r.status_code == 201 and r.json() == {"badge_id": BADGE_ID}
    assert client.post("/v1/registry/holders", json={"att": att}, headers=ADMIN).status_code == 201  # same again
    assert client.get(f"/v1/registry/holders/{BADGE_ID}").json() == {"att": att}
    for bad in (KAT["d09"]["att_other_root"], att[:-2], "zz"):
        r = client.post("/v1/registry/holders", json={"att": bad}, headers=ADMIN)
        assert r.status_code == 400 and r.json()["error"]["code"] == "E-14"
    # another holder for the same badge, correctly signed: refused
    from pasport_server.core import holder
    seed = bytes.fromhex(KAT["seeds"]["root"]["seed"])
    root_pub = bytes.fromhex(KAT["keys"]["root_pub"])
    salt = bytes(16)
    second = holder.sign_att(holder.att_body(holder.FLAG_DEMO, bytes.fromhex(BADGE_ID), holder.holder_commit(salt, "Петър Иванов"),
                                             "SYNDDEMO", T0, root_pub), seed)
    assert client.post("/v1/registry/holders", json={"att": second.hex()}, headers=ADMIN).status_code == 409
    # the station is not a badge; a non-DEMO attestation does not fit the DEMO badge
    station = holder.sign_att(holder.att_body(holder.FLAG_DEMO, bytes.fromhex(STATION_ID), holder.holder_commit(salt, "X"),
                                              "SYNDDEMO", T0, root_pub), seed)
    assert client.post("/v1/registry/holders", json={"att": station.hex()}, headers=ADMIN).status_code == 400
    live = holder.sign_att(holder.att_body(0, bytes.fromhex(BADGE_ID), holder.holder_commit(salt, "X"), "SYNDDEMO", T0, root_pub), seed)
    assert client.post("/v1/registry/holders", json={"att": live.hex()}, headers=ADMIN).status_code == 400
    # no name and no salt in the database
    raw = (settings.data_dir / "registry.db").read_bytes()
    assert "ИВАН".encode() not in raw and bytes.fromhex(KAT["d09"]["salt"]["first_16_of_sha256"]) not in raw


def test_registry_certs(seeded):
    client, settings = seeded
    assert client.post("/v1/registry/certs", json={"cert": KAT["certs"]["station"]["hex"]}).status_code == 401
    got = client.get(f"/v1/registry/certs/{STATION_ID}").json()
    assert got == {"cert": KAT["certs"]["station"]["hex"], "type": 1, "label": "station", "revoked": False}
    assert client.get("/v1/registry/certs?type=1").json() == [{"device_id": STATION_ID, "type": 1, "label": "station"}]
    assert client.get("/v1/registry/certs/0000000000000000").status_code == 404
    # the same key again replaces the certificate
    assert client.post("/v1/registry/certs", json={"cert": KAT["certs"]["station"]["hex"], "label": "re"},
                       headers=ADMIN).status_code == 201
    other_root = next(c for c in KAT["verify_packet"]["cases"] if c["name"] == "certificate from another root")
    r = client.post("/v1/registry/certs", json={"cert": other_root["cert"]}, headers=ADMIN)
    assert r.status_code == 400 and r.json()["error"]["code"] == "E-03"
    # another key with the same device_id
    conn = sqlite3.connect(settings.data_dir / "registry.db")
    conn.execute("UPDATE devices SET pubkey = ? WHERE device_id = ?", (bytes(32), BADGE_ID))
    conn.commit()
    conn.close()
    r = client.post("/v1/registry/certs", json={"cert": KAT["certs"]["badge"]["hex"]}, headers=ADMIN)
    assert r.status_code == 409


# ---- site -------------------------------------------------------------------------------------------

def test_site_packets_accept_and_duplicates(seeded):
    client, _ = seeded
    r = client.post("/v1/site/packets", content=P1 + P2, headers=OCTET)
    assert r.json() == {"accepted": 2, "duplicates": 0, "rejected": []}
    r = client.post("/v1/site/packets", content=P1 + P2, headers=OCTET)
    assert r.json() == {"accepted": 0, "duplicates": 2, "rejected": []}
    assert client.get(f"/v1/site/stations/{STATION_ID}/latest.bin").content == P2


def test_site_one_changed_byte_is_e05(seeded):
    """V1.3: a good packet is accepted, the same packet with one byte changed is E-05."""
    client, _ = seeded
    bad = bytearray(P1)
    bad[20] ^= 0x01
    r = client.post("/v1/site/packets", content=P1 + bytes(bad), headers=OCTET)
    assert r.json() == {"accepted": 1, "duplicates": 0, "rejected": [{"i": 1, "code": "E-05"}]}


def test_site_rules(seeded, monkeypatch):
    client, _ = seeded
    r = client.post("/v1/site/packets", content=B1, headers=OCTET)
    assert r.json()["rejected"] == [{"i": 0, "code": "NOT_SITE_STATION"}]
    client.post("/v1/site/packets", content=P1, headers=OCTET)
    other_bytes = station_packet(1, T0, values=(41.0, 27.0, 33.0, 60.0))
    assert client.post("/v1/site/packets", content=other_bytes, headers=OCTET).json()["rejected"] == [
        {"i": 0, "code": "E-09"}]
    monkeypatch.setattr(clock, "now", lambda: T0 + 2 * 86400)
    assert client.post("/v1/site/packets", content=P2, headers=OCTET).json()["rejected"] == [
        {"i": 0, "code": "TIME"}]
    assert client.post("/v1/site/packets", content=P1[:129], headers=OCTET).status_code == 400
    assert client.post("/v1/site/packets", content=P1 * 33, headers=OCTET).status_code == 413


def test_site_unregistered_station(env):
    client, _ = env
    client.post("/v1/registry/certs", json={"cert": KAT["certs"]["station"]["hex"]}, headers=ADMIN)
    r = client.post("/v1/site/packets", content=P1, headers=OCTET)
    assert r.json()["rejected"] == [{"i": 0, "code": "NOT_SITE_STATION"}]


def test_site_unknown_device_is_e02(env):
    client, _ = env
    assert client.post("/v1/site/packets", content=P1, headers=OCTET).json()["rejected"] == [{"i": 0, "code": "E-02"}]


# ---- relay ------------------------------------------------------------------------------------------

def test_pair_wrong_code_and_rate_limit(seeded):
    client, _ = seeded
    for _ in range(5):
        assert pair(client, "WRON-GCOD-E000").status_code == 403
    assert pair(client).status_code == 429  # 6th try within a minute, even with the right code


def test_relay_flow(seeded):
    client, _ = seeded
    url = f"/v1/relay/badges/{BADGE_ID}/packets"
    assert client.post(url, content=B1, headers=OCTET).status_code == 409  # not paired yet

    r = pair(client, recipient=KAT["d06"]["wallet_pub"])
    assert r.status_code == 201
    inbox, token = r.json()["inbox_id"], r.json()["inbox_token"]
    auth = {"Authorization": f"Bearer {token}"}
    assert client.get(f"/v1/relay/badges/{BADGE_ID}/recipient").json() == {"recipient_pub": KAT["d06"]["wallet_pub"]}

    assert client.post(url, content=B1, headers=OCTET).json() == {"accepted": 1, "duplicates": 0, "rejected": []}
    assert client.post(url, content=B1, headers=OCTET).json()["duplicates"] == 1
    assert client.post(url, content=ENVELOPE, headers=OCTET).json()["accepted"] == 1
    wrong_id_env = ENVELOPE[:4] + bytes.fromhex(STATION_ID) + ENVELOPE[12:]
    assert client.post(url, content=wrong_id_env, headers=OCTET).json()["rejected"] == [
        {"i": 0, "code": "DEVICE_MISMATCH"}]
    assert client.post(url, content=P1, headers=OCTET).json()["rejected"] == [{"i": 0, "code": "NOT_BADGE"}]

    assert client.get(f"/v1/relay/inbox/{inbox}").status_code == 401
    assert client.get(f"/v1/relay/inbox/{inbox}", headers={"Authorization": "Bearer nope"}).status_code == 403
    body = client.get(f"/v1/relay/inbox/{inbox}", headers=auth).json()
    assert [(i["seq"], i["sealed"]) for i in body["items"]] == [(1, False), (2, True)]
    assert body["items"][0]["data"] == B1.hex() and body["next_after"] == 2
    assert client.get(f"/v1/relay/inbox/{inbox}?after=1", headers=auth).json()["items"][0]["seq"] == 2

    assert client.post(f"/v1/relay/inbox/{inbox}/ack", json={"up_to_seq": 1}, headers=auth).json() == {"deleted": 1}
    assert [i["seq"] for i in client.get(f"/v1/relay/inbox/{inbox}", headers=auth).json()["items"]] == [2]

    # a new pairing replaces the old inbox (lost phone)
    second = pair(client).json()
    assert client.get(f"/v1/relay/inbox/{inbox}", headers=auth).status_code == 403
    auth2 = {"Authorization": f"Bearer {second['inbox_token']}"}
    assert client.get(f"/v1/relay/inbox/{second['inbox_id']}", headers=auth2).json()["items"] == []
    assert client.delete(f"/v1/relay/inbox/{second['inbox_id']}", headers=auth2).status_code == 204
    assert client.post(url, content=B1, headers=OCTET).status_code == 409


# ---- MQTT handler -----------------------------------------------------------------------------------

def ack(out):
    topic, payload = out
    return topic, json.loads(payload)


def test_mqtt_station_batch(seeded):
    _, settings = seeded
    topic, body = ack(mqtt.handle(settings, f"pasport/v1/site/stations/{STATION_ID}/packets/9f3a0c12", P1 + P2))
    assert topic == f"pasport/v1/site/stations/{STATION_ID}/ack"
    assert body == {"batch": "9f3a0c12", "status": 200, "n": 2, "accepted": 2, "duplicates": 0, "rejected": []}
    _, body = ack(mqtt.handle(settings, f"pasport/v1/site/stations/{STATION_ID}/packets/9f3a0c13", P1))
    assert body["duplicates"] == 1


def test_mqtt_topic_must_match_packet(seeded):
    _, settings = seeded
    _, body = ack(mqtt.handle(settings, f"pasport/v1/site/stations/{BADGE_ID}/packets/00000001", P1))
    assert body["rejected"] == [{"i": 0, "code": "DEVICE_MISMATCH"}]


def test_mqtt_dropped_and_errors(seeded):
    _, settings = seeded
    assert mqtt.handle(settings, "pasport/v1/site/stations/NOTHEX0000000000/packets/00000001", P1) is None
    assert mqtt.handle(settings, f"pasport/v1/site/stations/{STATION_ID}/packets/123", P1) is None
    assert mqtt.handle(settings, f"pasport/v1/site/stations/{STATION_ID}/status", b'{"online":true}') is None
    _, body = ack(mqtt.handle(settings, f"pasport/v1/site/stations/{STATION_ID}/packets/00000002", P1[:100]))
    assert body["status"] == 400 and body["batch"] == "00000002"
    _, body = ack(mqtt.handle(settings, f"pasport/v1/relay/badges/{BADGE_ID}/packets/00000003", B1))
    assert body == {"batch": "00000003", "status": 409, "n": 1, "error": {"code": "CONFLICT", "message": "not paired"}}


def test_mqtt_badge_after_pairing(seeded):
    client, settings = seeded
    assert pair(client).status_code == 201
    _, body = ack(mqtt.handle(settings, f"pasport/v1/relay/badges/{BADGE_ID}/packets/0000000a", ENVELOPE))
    assert body["status"] == 200 and body["accepted"] == 1


def test_mqtt_log_template_hides_ids():
    assert mqtt.template(f"pasport/v1/relay/badges/{BADGE_ID}/packets/0000000a") == "relay/badges/+/packets/+"
    assert mqtt.template(f"pasport/v1/site/stations/{STATION_ID}/status") == "site/stations/+/status"
