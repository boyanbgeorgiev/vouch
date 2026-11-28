# SPDX-License-Identifier: AGPL-3.0-or-later
"""Short links for printed QR codes (/q/<code>): redirect, cookie, scan log, admin API."""
import os
import sqlite3

import pytest
from fastapi.testclient import TestClient

from pasport_server import config
from pasport_server.main import create_app

ADMIN = {"Authorization": "Bearer " + os.environ["PSP_ADMIN_TOKEN"]}
IPHONE = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15"}


@pytest.fixture
def app(tmp_path):
    settings = config.load({**os.environ, "PSP_DATA_DIR": str(tmp_path / "data")})
    return create_app(settings), settings


def client(app, **kw):
    return TestClient(app[0], base_url="https://passport.test", follow_redirects=False, **kw)


def test_redirects_sets_a_cookie_and_counts_scans(app):
    admin = client(app, headers=ADMIN)
    assert admin.put("/v1/links/admin/j1", json={"target": "/v#s=abc&k=def", "note": "jury 1"}).status_code == 200

    jury = client(app)
    r = jury.get("/q/j1", headers=IPHONE)
    assert r.status_code == 302 and r.headers["location"] == "/v#s=abc&k=def"
    assert r.headers["cache-control"] == "no-store"
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("vouch_q=") and "Path=/q" in cookie and "HttpOnly" in cookie and "Secure" in cookie
    assert jury.get("/q/j1", headers=IPHONE).headers.get("set-cookie") is None  # the same phone again
    client(app).get("/q/j1")  # another phone

    links = admin.get("/v1/links/admin").json()
    assert links == [{"code": "j1", "target": "/v#s=abc&k=def", "note": "jury 1", "updated_at": links[0]["updated_at"],
                      "scans": 3, "visitors": 2, "last_scan": links[0]["last_scan"]}]
    scans = admin.get("/v1/links/admin/j1/scans").json()
    assert [s["first"] for s in scans] == [True, False, True]  # newest first
    assert sorted(s["device"] for s in scans) == ["iPhone", "iPhone", "other"]
    assert all(len(s["visitor"]) == 6 for s in scans)


def test_the_target_can_be_changed_and_scans_stay(app):
    admin = client(app, headers=ADMIN)
    admin.put("/v1/links/admin/j1", json={"target": "/"})
    client(app).get("/q/j1")
    admin.put("/v1/links/admin/j1", json={"target": "https://passport.test/board"})
    assert client(app).get("/q/j1").headers["location"] == "https://passport.test/board"
    assert admin.get("/v1/links/admin").json()[0]["scans"] == 2


def test_unknown_or_malformed_codes_go_home_without_a_log(app):
    for path in ("/q/nope", "/q/" + "x" * 33, "/q/a%20b"):
        r = client(app).get(path)
        assert r.status_code == 302 and r.headers["location"] == "/" and "set-cookie" not in r.headers
    conn = sqlite3.connect(app[1].data_dir / "links.db")
    assert conn.execute("SELECT COUNT(*) FROM scans").fetchone()[0] == 0


def test_nothing_about_the_visitor_but_a_random_id_and_a_device_class(app):
    client(app, headers=ADMIN).put("/v1/links/admin/j1", json={"target": "/"})
    client(app).get("/q/j1", headers={**IPHONE, "X-Forwarded-For": "203.0.113.7", "Referer": "https://x.test/"})
    conn = sqlite3.connect(app[1].data_dir / "links.db")
    row = conn.execute("SELECT * FROM scans").fetchone()
    assert "203.0.113.7" not in repr(row) and "Mozilla" not in repr(row) and "x.test" not in repr(row)


@pytest.mark.parametrize("target", ["//evil.test/", "http://evil.test/", "javascript:alert(1)", "v", "/a b", "/" + "a" * 2048])
def test_bad_targets_are_refused(app, target):
    assert client(app, headers=ADMIN).put("/v1/links/admin/j1", json={"target": target}).status_code == 400


def test_admin_api_needs_the_token(app):
    anon = client(app)
    assert anon.get("/v1/links/admin").status_code == 401
    assert anon.put("/v1/links/admin/j1", json={"target": "/"}).status_code == 401
    assert anon.delete("/v1/links/admin/j1").status_code == 401
    assert anon.get("/v1/links/admin/j1/scans").status_code == 401


def test_delete_keeps_the_scans_unless_asked(app):
    admin = client(app, headers=ADMIN)
    admin.put("/v1/links/admin/j1", json={"target": "/"})
    client(app).get("/q/j1")
    assert admin.delete("/v1/links/admin/j1").status_code == 200
    assert client(app).get("/q/j1").headers["location"] == "/"
    assert len(admin.get("/v1/links/admin/j1/scans").json()) == 1
    admin.put("/v1/links/admin/j1", json={"target": "/"})
    assert admin.delete("/v1/links/admin/j1?scans=true").status_code == 200
    assert admin.get("/v1/links/admin/j1/scans").json() == []
    assert admin.delete("/v1/links/admin/j1").status_code == 404
