# SPDX-License-Identifier: AGPL-3.0-or-later
"""S2.3: provision.py device against the real app (KAT root) and a fake device that speaks the §5.2 serial
protocol and checks SETCERT like the firmware does. Also --sim, option checks and no secrets on stdout."""
import os
import sqlite3
import stat
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pasport_server import clock, config
from pasport_server.core import cert as certs
from pasport_server.core import ed25519
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import provision  # noqa: E402

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
ROOT_SEED = bytes.fromhex(KAT["seeds"]["root"]["seed"])
ROOT_PUB = bytes.fromhex(KAT["keys"]["root_pub"])
T0 = KAT["times"]["t0"]


class FakeDevice:
    """Firmware side of §5.2: INFO, KEYGEN, SETCAL, SETCERT (verified as on the device), SETURL."""

    def __init__(self, kind: str, seed: bytes = None):
        self.type = provision.TYPES[kind]
        self.seed = seed
        self.cert = None
        self.cal = 0
        self.url = ""
        self.log = []

    def pub(self) -> bytes:
        return ed25519.public_key(self.seed) if self.seed else b""

    def command(self, line: str) -> str:
        cmd, _, arg = line.partition(" ")
        self.log.append(cmd)
        if cmd == "INFO":
            pub = self.pub().hex()
            return (f"OK type={self.type} id={pub[:16]} pub={pub} cert={int(self.cert is not None)} ctr=0 "
                    f"url={self.url} fw=0.1.0")
        if cmd == "KEYGEN":
            if self.seed:
                return "ERR exists"
            self.seed = os.urandom(32)
            return "OK"
        if cmd == "SETCAL":
            if self.type != 2:
                return "ERR badge only"
            self.cal = int(arg)
            return "OK"
        if cmd == "SETCERT":
            c = bytes.fromhex(arg)
            if certs.verify_cert(c, ROOT_PUB) is not None:
                return "ERR root"
            parsed = certs.parse_cert(c)
            if parsed.device_pub != self.pub():
                return "ERR pub"
            if parsed.device_type != self.type:
                return "ERR type"
            if parsed.cal_offset_cdb != (self.cal if self.type == 2 else 0):
                return "ERR cal"
            self.cert = c
            return "OK"
        if cmd == "SETURL":
            self.url = arg
            return "OK"
        return "ERR unknown"


@pytest.fixture
def server(tmp_path, monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: T0 + 30)
    limiter.reset()
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    client = TestClient(create_app(settings), base_url="https://passport.test", headers=ADMIN)
    return client, settings


def registry_cert(client, device_id: str) -> dict:
    r = client.get(f"/v1/registry/certs/{device_id}")
    assert r.status_code == 200, r.text
    return r.json()


def test_station(server, tmp_path):
    client, settings = server
    dev = FakeDevice("station")
    o = provision.DeviceOptions(kind="station", demo=True)
    res = provision.provision_device(o, ROOT_SEED, client, repo=tmp_path, dev=dev)
    assert dev.log == ["INFO", "KEYGEN", "INFO", "SETCERT", "SETURL"]
    assert dev.url == "https://passport.test"
    assert res["device_id"] == dev.pub()[:8].hex()
    assert registry_cert(client, res["device_id"])["cert"] == dev.cert.hex() == res["cert"]
    c = certs.parse_cert(dev.cert)
    assert (c.device_type, c.demo, c.interval_s, c.time_scale, c.site) == (1, True, 10, 60, "BURGAS01")
    with sqlite3.connect(settings.data_dir / "site.db") as db:
        assert db.execute("SELECT station_id FROM stations").fetchall() == [(res["device_id"],)]
    assert res["payload"] == f"PSPS1.{res['device_id']}.BURGAS01"
    assert Path(res["sticker"]).read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"


def test_station_by_its_public_key_when_the_port_is_elsewhere(server, tmp_path):
    """--pub: the key comes from INFO on another computer; the device gets the printed lines by hand and accepts
    them exactly as it would from the port."""
    client, settings = server
    dev = FakeDevice("station")
    assert dev.command("KEYGEN") == "OK"
    pub = provision.parse_info(dev.command("INFO"))["pub"]
    o = provision.DeviceOptions(kind="station", demo=True, label="Бургас-1 станция")
    res = provision.provision_device(o, ROOT_SEED, client, repo=tmp_path, pub=bytes.fromhex(pub))
    assert [line.split(" ")[0] for line in res["serial"]] == ["SETCERT", "SETURL"]
    for line in res["serial"]:
        assert dev.command(line) == "OK"
    assert dev.url == "https://passport.test"
    assert res["device_id"] == pub[:16]
    assert registry_cert(client, res["device_id"])["cert"] == dev.cert.hex()
    assert registry_cert(client, res["device_id"])["label"] == "Бургас-1 станция"
    with sqlite3.connect(settings.data_dir / "site.db") as db:
        assert db.execute("SELECT station_id FROM stations").fetchall() == [(res["device_id"],)]


def test_badge_pairs_with_the_sticker_code(server, tmp_path):
    client, _ = server
    dev = FakeDevice("badge")
    o = provision.DeviceOptions(kind="badge", demo=True, cal=12000)
    res = provision.provision_device(o, ROOT_SEED, client, repo=tmp_path, dev=dev)
    assert dev.log == ["INFO", "KEYGEN", "INFO", "SETCAL", "SETCERT", "SETURL"]
    assert certs.parse_cert(dev.cert).cal_offset_cdb == 12000
    code = res["claim_code"]
    assert len(code) == 12 and set(code) <= set(provision.CROCKFORD)
    assert res["payload"] == f"PSPB1.{res['device_id']}.{code}"
    pair = client.post("/v1/relay/pair", json={"device_id": res["device_id"], "claim_code": provision.format_claim(code)})
    assert pair.status_code == 201, pair.text


def test_reprovision_keeps_the_key_and_replaces_the_certificate(server, tmp_path):
    client, _ = server
    dev = FakeDevice("badge")
    first = provision.provision_device(provision.DeviceOptions(kind="badge", demo=True, uncalibrated=True),
                                       ROOT_SEED, client, repo=tmp_path, dev=dev)
    assert certs.parse_cert(dev.cert).uncalibrated
    assert certs.parse_cert(dev.cert).cal_offset_cdb == 12000  # SPEC §6.6 step 5, not 0
    assert dev.cal == 12000
    second = provision.provision_device(provision.DeviceOptions(kind="badge", demo=True, cal=11870),
                                        ROOT_SEED, client, repo=tmp_path, dev=dev)
    assert second["device_id"] == first["device_id"]
    assert dev.log.count("KEYGEN") == 2  # the second one answered ERR exists
    stored = certs.parse_cert(bytes.fromhex(registry_cert(client, second["device_id"])["cert"]))
    assert (stored.cal_offset_cdb, stored.uncalibrated) == (11870, False)


def test_sim_keeps_its_key_in_a_file(server, tmp_path):
    client, _ = server
    o = provision.DeviceOptions(kind="station", demo=True)
    first = provision.provision_device(o, ROOT_SEED, client, repo=tmp_path)
    key = tmp_path / "secrets" / "sim_station.key"
    assert len(key.read_bytes()) == 32
    if os.name == "posix":
        assert stat.S_IMODE(key.stat().st_mode) == 0o600
    assert registry_cert(client, first["device_id"])["label"] == "SIM"
    assert provision.provision_device(o, ROOT_SEED, client, repo=tmp_path)["device_id"] == first["device_id"]


def test_a_simulator_label_always_says_so():
    assert provision.sim_label(None) == "SIM"
    assert provision.sim_label("laptop") == "laptop"
    assert provision.sim_label("SIM 2") == "SIM 2"
    assert provision.sim_label("Бургас-1") == "SIM Бургас-1"


@pytest.mark.parametrize("opts, message", [
    (dict(kind="badge", demo=True), "exactly one of --cal"),
    (dict(kind="badge", cal=12000, uncalibrated=True), "exactly one of --cal"),
    (dict(kind="badge", cal=12000, outdoor=True), "stations only"),
    (dict(kind="station", cal=12000), "badges only"),
    (dict(kind="station", site="TOO-LONG-SITE"), "at most 8"),
])
def test_refuses_bad_options(opts, message):
    with pytest.raises(provision.ProvisionError, match=message):
        provision.check_options(provision.DeviceOptions(**opts))


def test_wrong_firmware_type_stops_before_anything_is_written(server, tmp_path):
    client, _ = server
    dev = FakeDevice("badge")
    with pytest.raises(provision.ProvisionError, match="firmware is a badge"):
        provision.provision_device(provision.DeviceOptions(kind="station"), ROOT_SEED, client, repo=tmp_path, dev=dev)
    assert dev.log == ["INFO"]
    assert client.get("/v1/registry/certs").json() == []


def test_another_root_stops_before_the_device_is_touched(server, tmp_path):
    client, _ = server
    dev = FakeDevice("station")
    other = bytes.fromhex(KAT["verify_packet"]["other_root"]["seed"])
    with pytest.raises(provision.ProvisionError, match="does not trust this root"):
        provision.provision_device(provision.DeviceOptions(kind="station"), other, client, repo=tmp_path, dev=dev)
    assert dev.log == []


def test_cli_prints_no_secrets(server, tmp_path, monkeypatch, capsys):
    client, _ = server
    (tmp_path / "secrets").mkdir()
    (tmp_path / provision.ROOT_KEY).write_bytes(ROOT_SEED)
    monkeypatch.setattr(provision, "REPO", tmp_path)
    monkeypatch.setattr(provision, "http_client", lambda server, token: client)
    monkeypatch.setattr(provision, "load_root_seed", lambda repo=None: ROOT_SEED)
    real = provision.provision_device
    seen = {}

    def spy(*a, **kw):
        kw["repo"] = tmp_path
        seen.update(real(*a, **kw))
        return seen
    monkeypatch.setattr(provision, "provision_device", spy)
    monkeypatch.setattr(sys, "argv", ["provision.py", "device", "--sim", "--type", "badge", "--demo", "--uncalibrated"])
    assert provision.main() == 0
    out = capsys.readouterr()
    text = out.out + out.err
    assert seen["device_id"] in text
    assert seen["claim_code"] not in text and provision.format_claim(seen["claim_code"]) not in text
    assert (tmp_path / "secrets" / "sim_badge.key").read_bytes().hex() not in text
    assert ROOT_SEED.hex() not in text and os.environ["PSP_ADMIN_TOKEN"] not in text
