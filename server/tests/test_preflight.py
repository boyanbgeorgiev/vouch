# SPDX-License-Identifier: AGPL-3.0-or-later
"""tools/preflight.py against the real app with the KAT root: an empty site fails, a reset demo with a fresh
station packet passes, and a hot station is needed for the red teams."""
import json
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pasport_server import clock, config
from pasport_server.core import ed25519
from pasport_server.core import packet as packets
from pasport_server.main import create_app
from pasport_server.ratelimit import limiter

from conftest import KAT

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
import preflight  # noqa: E402

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
T0 = KAT["times"]["t0"]


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: T0 + 15)
    limiter.reset()
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    return TestClient(create_app(settings))


def kat_repo(tmp_path: Path) -> Path:
    (tmp_path / "server" / "pasport_server").mkdir(parents=True)
    (tmp_path / "server" / "pasport_server" / "root_pub.txt").write_text(KAT["keys"]["root_pub"] + "\n")
    return tmp_path


def by_name(results):
    return {r.name: r for r in results}


def run(app, repo, **kw):
    return preflight.run(app, "http://testserver", now=lambda: T0 + 15, tls=False, tsa=False, mqtt=False, repo=repo, **kw)


def test_an_empty_site_fails_with_reasons(app, tmp_path):
    results = by_name(run(app, kat_repo(tmp_path)))
    assert results["backend"].level == "PASS"
    assert results["root"].level == "PASS"
    assert results["registry: station"].level == "FAIL"
    assert results["site: stations"].level == "FAIL"


def test_a_reset_demo_with_a_hot_station_passes(app, tmp_path):
    for name in ("station", "badge"):
        assert app.post("/v1/registry/certs", json={"cert": KAT["certs"][name]["hex"], "label": "SIM"}, headers=ADMIN).status_code == 201
    assert app.post("/v1/site/admin/reset-demo", headers=ADMIN).status_code == 200
    assert app.post("/v1/site/packets", content=bytes.fromhex(KAT["packets"]["P2"]["hex"]),
                    headers={"Content-Type": "application/octet-stream"}).status_code == 200
    repo = kat_repo(tmp_path)
    # SPEC v1.1: a badge without a holder card warns, with one it passes
    assert by_name(run(app, repo))["registry: holder cards"].level == "WARN"
    assert app.post("/v1/registry/holders", json={"att": KAT["d09"]["att"]}, headers=ADMIN).status_code == 201
    results = run(app, repo)
    levels = {r.name: r.level for r in results}
    assert all(level == "PASS" for level in levels.values()), levels
    detail = by_name(results)
    assert "DEMO" in detail["registry: badge"].detail and "SIM" in detail["registry: badge"].detail
    assert "SYNDDEMO" in detail["registry: holder cards"].detail
    assert detail["board: WBGT"].detail.startswith("31.")


def test_a_cold_station_warns_and_a_wrong_root_fails(app, tmp_path):
    for name in ("station", "badge"):
        app.post("/v1/registry/certs", json={"cert": KAT["certs"][name]["hex"]}, headers=ADMIN)
    app.post("/v1/site/admin/reset-demo", headers=ADMIN)
    seed = bytes.fromhex(KAT["seeds"]["station"]["seed"])
    cold = packets.sign_packet(packets.packet_body(1, ed25519.public_key(seed)[:8], 3, T0 + 10, (16.0, 12.0, 15.0, 45.0)), seed)
    app.post("/v1/site/packets", content=cold, headers={"Content-Type": "application/octet-stream"})
    repo = kat_repo(tmp_path)
    assert by_name(run(app, repo))["board: WBGT"].level == "WARN"
    (repo / "server" / "pasport_server" / "root_pub.txt").write_text("00" * 32 + "\n")
    assert by_name(run(app, repo))["root"].level == "FAIL"


def test_the_cli_prints_the_manual_checklist(app, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["preflight.py", "--server", "http://testserver", "--no-tls", "--no-tsa", "--no-mqtt"])
    import httpx

    monkeypatch.setattr(httpx, "Client", lambda **kw: app)
    assert preflight.main() == 1  # empty site
    out = capsys.readouterr().out
    assert "FAIL  site: stations" in out and "By hand (SPEC §13.1)" in out and "T−10" in out
    json.dumps([r._asdict() for r in run(app, kat_repo(tmp_path))])  # results serialise for --json
