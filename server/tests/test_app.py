# SPDX-License-Identifier: AGPL-3.0-or-later
"""S0.4 skeleton: /v1/health, /v1/time, error shape, headers (SPEC §8.5), log without values, start rules."""
import logging
import time

import pytest
from fastapi.testclient import TestClient

from pasport_server import config


@pytest.fixture(scope="module")
def client():
    from pasport_server.main import app
    return TestClient(app)


def test_health(client):
    r = client.get("/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert body["dbs"] == {"registry": True, "site": True, "relay": True}
    assert isinstance(body["version"], str)


def test_time(client):
    unix = client.get("/v1/time").json()["unix"]
    assert isinstance(unix, int) and abs(unix - time.time()) < 5


def test_error_shape(client):
    r = client.get("/v1/does-not-exist")
    assert r.status_code == 404
    assert r.json() == {"error": {"code": "NOT_FOUND", "message": ""}}


def test_security_headers(client):
    h = client.get("/v1/health").headers
    assert "frame-ancestors 'self'" in h["content-security-policy"]  # D-11: only our own stage frames the pages
    assert h["referrer-policy"] == "no-referrer"
    assert h["x-content-type-options"] == "nosniff"
    assert h["permissions-policy"] == "camera=(self)"


def test_cors_only_for_public_origin(client):
    ok = client.get("/v1/health", headers={"Origin": "https://pasport.test"})
    assert ok.headers.get("access-control-allow-origin") == "https://pasport.test"
    other = client.get("/v1/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in other.headers


def test_access_log_has_template_only(client, caplog):
    logger = logging.getLogger("pasport.access")
    logger.propagate = True
    try:
        with caplog.at_level(logging.INFO, logger="pasport.access"):
            client.get("/v1/time?token=SECRET123", headers={"Authorization": "Bearer SECRET456"})
            client.get("/v1/nothing/SECRET789")
    finally:
        logger.propagate = False
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "GET /v1/time 200" in text
    assert "GET <unmatched> 404" in text
    assert "SECRET" not in text and "testclient" not in text


def test_admin_token_is_required():
    with pytest.raises(RuntimeError):
        config.load({})
    with pytest.raises(RuntimeError):
        config.load({"PSP_ADMIN_TOKEN": "short"})


def test_health_reports_missing_db(tmp_path):
    from pasport_server import db
    assert db.health(tmp_path) == {"registry": False, "site": False, "relay": False}
    assert not (tmp_path / "site.db").exists()
