# SPDX-License-Identifier: AGPL-3.0-or-later
"""provision.py holder (SPEC v1.1, docs/spec-addendum-holder.md §4.3) against the real app with the KAT root."""
import base64
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pasport_server import clock, config
from pasport_server.core import holder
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


@pytest.fixture
def server(tmp_path, monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: T0 + 30)
    limiter.reset()
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    return TestClient(create_app(settings), base_url="https://passport.test", headers=ADMIN)


def sim(client, tmp_path, kind="badge"):
    o = provision.DeviceOptions(kind=kind, demo=True, uncalibrated=kind == "badge")
    return provision.provision_device(o, ROOT_SEED, client, repo=tmp_path)["device_id"]


def b64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def test_card_for_a_badge(server, tmp_path):
    badge = sim(server, tmp_path)
    res = provision.provision_holder(badge, "  Иван   петров ", "SYNDDEMO", ROOT_SEED, server, repo=tmp_path, now=lambda: T0)
    prefix, att_b64, salt_b64, name_b64 = res["card"].split(".")
    att, salt = b64(att_b64), b64(salt_b64)
    assert prefix == "PSPH1" and b64(name_b64).decode() == "ИВАН ПЕТРОВ"
    assert holder.verify_att(att, ROOT_PUB) is None
    a = holder.parse_att(att)
    assert (a.badge_id.hex(), a.issuer, a.issued_at, a.demo) == (badge, "SYNDDEMO", T0, True)
    assert a.holder_commit == holder.holder_commit(salt, "Иван Петров")
    assert server.get(f"/v1/registry/holders/{badge}").json() == {"att": att.hex()}
    assert Path(res["sticker"]).read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"
    # one badge, one person: a second card for the same badge is refused
    with pytest.raises(provision.ProvisionError, match="KEYGEN FORCE"):
        provision.provision_holder(badge, "Петър Иванов", "SYNDDEMO", ROOT_SEED, server, repo=tmp_path)


def test_refuses_a_station_an_unknown_badge_and_bad_input(server, tmp_path):
    station = sim(server, tmp_path, "station")
    with pytest.raises(provision.ProvisionError, match="not a registered badge"):
        provision.provision_holder(station, "Иван Петров", "SYNDDEMO", ROOT_SEED, server, repo=tmp_path)
    with pytest.raises(provision.ProvisionError, match="not a registered badge"):
        provision.provision_holder("00" * 8, "Иван Петров", "SYNDDEMO", ROOT_SEED, server, repo=tmp_path)
    with pytest.raises(provision.ProvisionError):
        provision.provision_holder("xyz", "Иван Петров", "SYNDDEMO", ROOT_SEED, server, repo=tmp_path)
    with pytest.raises(provision.ProvisionError):
        provision.provision_holder(station, "   ", "SYNDDEMO", ROOT_SEED, server, repo=tmp_path)
    with pytest.raises(provision.ProvisionError):
        provision.provision_holder(station, "Иван", "synd demo", ROOT_SEED, server, repo=tmp_path)


def test_cli_prints_no_name_and_no_salt(server, tmp_path, monkeypatch, capsys):
    badge = sim(server, tmp_path)
    monkeypatch.setattr(provision, "http_client", lambda s, token: server)
    monkeypatch.setattr(provision, "load_root_seed", lambda repo=None: ROOT_SEED)
    real = provision.provision_holder
    seen = {}

    def spy(*a, **kw):
        kw["repo"] = tmp_path
        seen.update(real(*a, **kw))
        return seen
    monkeypatch.setattr(provision, "provision_holder", spy)
    monkeypatch.setattr(sys, "argv", ["provision.py", "holder", "--badge", badge, "--name", "Иван Петров", "--issuer", "SYNDDEMO"])
    assert provision.main() == 0
    out = capsys.readouterr()
    text = out.out + out.err
    assert f"OK holder {badge}" in text
    _, _, salt_b64, name_b64 = seen["card"].split(".")
    for secret in ("Иван", "ИВАН", "Петров", "ПЕТРОВ", seen["card"], salt_b64, name_b64, b64(salt_b64).hex(), ROOT_SEED.hex(),
                   os.environ["PSP_ADMIN_TOKEN"]):
        assert secret not in text
