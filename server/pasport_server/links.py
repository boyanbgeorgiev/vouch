# SPDX-License-Identifier: AGPL-3.0-or-later
"""Short links for printed QR codes: /q/<code> redirects to a target that can be changed later and counts the scans.

Not part of the SPEC services: its own file links.db, outside registry/site/relay, so "bankruptcy" and the demo
reset never touch it. A scan stores the time, the code, a random visitor id from a cookie (Path=/q, so it is sent
nowhere else) and a coarse device class. Never the IP, the full User-Agent or anything from the target.

A target without a fragment keeps the fragment of the scanned address (RFC 9110 §10.2.2), so a QR of
/q/<code>#s=…&k=… opens a share whose key never reaches the server. A target with its own #… replaces it.
"""
import re
import secrets
import sqlite3
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from . import clock
from .auth import require_admin
from .errors import ApiError

router = APIRouter()

COOKIE = "vouch_q"
COOKIE_MAX_AGE = 90 * 86400
CODE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
VISITOR = re.compile(r"^[A-Za-z0-9_-]{16,32}$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS links(
  code       TEXT PRIMARY KEY,
  target     TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scans(
  id      INTEGER PRIMARY KEY,
  code    TEXT NOT NULL,
  t       INTEGER NOT NULL,
  visitor TEXT NOT NULL,
  first   INTEGER NOT NULL CHECK(first IN (0,1)),   -- 1 when this scan set the cookie
  device  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scans_code_t ON scans(code, t);
"""


def connect(data_dir: Path) -> sqlite3.Connection:
    data_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(data_dir / "links.db")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(SCHEMA)
    return conn


def device_class(user_agent: str) -> str:
    ua = user_agent.lower()
    for needle, name in (("iphone", "iPhone"), ("ipad", "iPad"), ("android", "Android"), ("macintosh", "Mac"),
                         ("windows", "Windows"), ("linux", "Linux")):
        if needle in ua:
            return name
    return "other"


def valid_target(target: str) -> bool:
    """Same-site paths ("/v#…") or https URLs; never "//host", which a browser reads as another site."""
    if len(target) > 2048 or any(c.isspace() for c in target):
        return False
    return (target.startswith("/") and not target.startswith("//")) or target.startswith("https://")


def check_code(code: str) -> str:
    if not CODE.match(code):
        raise ApiError(400, "BAD_REQUEST", "code: 1-32 of A-Z a-z 0-9 _ -")
    return code


@router.get("/q/{code}", include_in_schema=False)
def scan(code: str, request: Request):
    settings = request.app.state.settings
    target = None
    if CODE.match(code):
        conn = connect(settings.data_dir)
        try:
            row = conn.execute("SELECT target FROM links WHERE code=?", (code,)).fetchone()
            if row:
                target = row[0]
                visitor = request.cookies.get(COOKIE, "")
                first = not VISITOR.match(visitor)
                if first:
                    visitor = secrets.token_urlsafe(12)
                with conn:
                    conn.execute("INSERT INTO scans(code, t, visitor, first, device) VALUES (?,?,?,?,?)",
                                 (code, clock.now(), visitor, int(first),
                                  device_class(request.headers.get("user-agent", ""))))
        finally:
            conn.close()
    if target is None:
        return RedirectResponse("/", status_code=302, headers={"Cache-Control": "no-store"})
    response = RedirectResponse(target, status_code=302, headers={"Cache-Control": "no-store"})
    if first:
        response.set_cookie(COOKIE, visitor, max_age=COOKIE_MAX_AGE, path="/q", httponly=True, samesite="lax",
                            secure=request.url.scheme == "https")
    return response


class LinkIn(BaseModel):
    target: str
    note: str = ""


@router.get("/v1/links/admin", dependencies=[Depends(require_admin)])
def list_links(request: Request):
    conn = connect(request.app.state.settings.data_dir)
    try:
        rows = conn.execute(
            "SELECT l.code, l.target, l.note, l.updated_at, COUNT(s.id), COUNT(DISTINCT s.visitor), MAX(s.t) "
            "FROM links l LEFT JOIN scans s ON s.code = l.code GROUP BY l.code ORDER BY l.code").fetchall()
    finally:
        conn.close()
    return [{"code": c, "target": t, "note": n, "updated_at": u, "scans": s, "visitors": v, "last_scan": last}
            for c, t, n, u, s, v, last in rows]


@router.put("/v1/links/admin/{code}", dependencies=[Depends(require_admin)])
def put_link(code: str, body: LinkIn, request: Request):
    check_code(code)
    if not valid_target(body.target):
        raise ApiError(400, "BAD_REQUEST", "target: a path starting with / or an https:// URL")
    conn = connect(request.app.state.settings.data_dir)
    try:
        with conn:
            conn.execute("INSERT INTO links(code, target, note, updated_at) VALUES (?,?,?,?) "
                         "ON CONFLICT(code) DO UPDATE SET target=excluded.target, note=excluded.note, "
                         "updated_at=excluded.updated_at", (code, body.target, body.note[:200], clock.now()))
    finally:
        conn.close()
    return {"code": code, "target": body.target}


@router.delete("/v1/links/admin/{code}", dependencies=[Depends(require_admin)])
def delete_link(code: str, request: Request, scans: bool = False):
    """Removes the link; its scans stay unless ?scans=true."""
    check_code(code)
    conn = connect(request.app.state.settings.data_dir)
    try:
        with conn:
            gone = conn.execute("DELETE FROM links WHERE code=?", (code,)).rowcount
            if scans:
                conn.execute("DELETE FROM scans WHERE code=?", (code,))
    finally:
        conn.close()
    if not gone:
        raise ApiError(404, "NOT_FOUND", "no such link")
    return {"deleted": code}


@router.get("/v1/links/admin/{code}/scans", dependencies=[Depends(require_admin)])
def list_scans(code: str, request: Request, limit: Optional[int] = 200):
    check_code(code)
    conn = connect(request.app.state.settings.data_dir)
    try:
        rows = conn.execute("SELECT t, visitor, first, device FROM scans WHERE code=? ORDER BY t DESC, id DESC LIMIT ?",
                            (code, max(1, min(limit or 200, 1000)))).fetchall()
    finally:
        conn.close()
    # the visitor id is shortened: enough to tell repeat scans apart, useless as a cookie
    return [{"t": t, "visitor": v[:6], "first": bool(f), "device": d} for t, v, f, d in rows]
