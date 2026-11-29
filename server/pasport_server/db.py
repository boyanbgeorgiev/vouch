# SPDX-License-Identifier: AGPL-3.0-or-later
"""The three SQLite files (SPEC §8.2). Each router opens only its own file."""
import sqlite3
from pathlib import Path

NAMES = ("registry", "site", "relay")
SOUND_FRESH_S = 15

SCHEMAS = {
    "registry": """
CREATE TABLE IF NOT EXISTS devices(
  device_id  TEXT PRIMARY KEY,                       -- hex, 16 characters
  type       INTEGER NOT NULL CHECK(type IN (1,2)),
  pubkey     BLOB NOT NULL CHECK(length(pubkey)=32),
  cert       BLOB NOT NULL CHECK(length(cert)=130),
  label      TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS holders(
  badge_id   TEXT PRIMARY KEY,                       -- hex, 16 characters (SPEC v1.1, D-09)
  att        BLOB NOT NULL CHECK(length(att)=130),   -- only the attestation: never a name or a salt
  created_at INTEGER NOT NULL
);
""",
    "site": """
CREATE TABLE IF NOT EXISTS stations(
  station_id TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  added_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS packets(
  hash        BLOB PRIMARY KEY CHECK(length(hash)=32),
  device_id   TEXT NOT NULL,
  counter     INTEGER NOT NULL,
  t           INTEGER NOT NULL,
  raw         BLOB NOT NULL CHECK(length(raw)=130),
  received_at INTEGER NOT NULL,
  UNIQUE(device_id, counter)
);
CREATE INDEX IF NOT EXISTS packets_dev_t ON packets(device_id, t);
CREATE TABLE IF NOT EXISTS station_dust(
  station_id   TEXT PRIMARY KEY REFERENCES stations(station_id) ON DELETE CASCADE,
  measured_at  INTEGER NOT NULL,
  received_at  INTEGER NOT NULL,
  vo_mv        INTEGER,
  zero_mv      INTEGER
);
CREATE TABLE IF NOT EXISTS teams(
  team_id      TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  workload     TEXT NOT NULL CHECK(workload IN ('rest','light','moderate','heavy','very_heavy')),
  clothing     TEXT NOT NULL CHECK(clothing IN ('work','coveralls','sms','polyolefin','double','vapor')),
  acclimatized INTEGER NOT NULL CHECK(acclimatized IN (0,1)),
  sort         INTEGER NOT NULL DEFAULT 0
);
""",
    "relay": """
CREATE TABLE IF NOT EXISTS claims(
  device_id  TEXT PRIMARY KEY,
  claim_hash BLOB NOT NULL,                          -- SHA-256(claim_code without dashes, upper case)
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inboxes(
  inbox_id      TEXT PRIMARY KEY,                    -- 16 random bytes, base64url
  token_hash    BLOB NOT NULL,
  device_id     TEXT NOT NULL UNIQUE,
  recipient_pub BLOB,                                -- F-09
  created_at    INTEGER NOT NULL,
  last_seen     INTEGER
);
CREATE TABLE IF NOT EXISTS live_sound(
  inbox_id TEXT PRIMARY KEY REFERENCES inboxes(inbox_id) ON DELETE CASCADE,
  envelope BLOB NOT NULL CHECK(length(envelope)=214),
  received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS items(
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  inbox_id    TEXT NOT NULL REFERENCES inboxes(inbox_id) ON DELETE CASCADE,
  h           BLOB NOT NULL UNIQUE,                  -- SHA-256(raw), for duplicates
  raw         BLOB NOT NULL,                         -- 130 or 214 bytes
  sealed      INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shares(
  share_id    TEXT PRIMARY KEY,
  blob        BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  delete_hash BLOB NOT NULL,
  views       INTEGER NOT NULL DEFAULT 0,
  max_views   INTEGER
);
CREATE TABLE IF NOT EXISTS tsa_log(
  id         INTEGER PRIMARY KEY,
  digest     BLOB NOT NULL,
  tsa        TEXT NOT NULL,
  ok         INTEGER NOT NULL,
  gen_time   INTEGER,
  created_at INTEGER NOT NULL
);
""",
}


def path(data_dir: Path, name: str) -> Path:
    return data_dir / f"{name}.db"


def connect(data_dir: Path, name: str) -> sqlite3.Connection:
    conn = sqlite3.connect(path(data_dir, name))
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_all(data_dir: Path) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    for name in NAMES:
        with connect(data_dir, name) as conn:
            conn.executescript(SCHEMAS[name])
        conn.close()


def health(data_dir: Path) -> dict:
    """{name: True if the existing file opens and answers a query}. Never creates a file."""
    out = {}
    for name in NAMES:
        try:
            conn = sqlite3.connect(f"file:{path(data_dir, name)}?mode=rw", uri=True)
            try:
                conn.execute("SELECT 1").fetchone()
                out[name] = True
            finally:
                conn.close()
        except sqlite3.Error:
            out[name] = False
    return out


def recreate(data_dir: Path, name: str) -> None:
    """Deletes the file with its -wal and -shm and creates an empty schema (bankruptcy, reset-demo)."""
    base = path(data_dir, name)
    for suffix in ("", "-wal", "-shm"):
        Path(str(base) + suffix).unlink(missing_ok=True)
    with connect(data_dir, name) as conn:
        conn.executescript(SCHEMAS[name])
    conn.close()


def cleanup(data_dir: Path, now: int, inbox_ttl_h: int) -> dict:
    """The 60-second job of §8.2: inbox items older than the TTL, expired shares, tsa_log older than 30 days."""
    conn = connect(data_dir, "relay")
    try:
        conn.execute("DELETE FROM live_sound WHERE received_at < ?", (now - SOUND_FRESH_S,))
        out = {
            "items": conn.execute("DELETE FROM items WHERE received_at < ?", (now - inbox_ttl_h * 3600,)).rowcount,
            "shares": conn.execute("DELETE FROM shares WHERE expires_at <= ?", (now,)).rowcount,
            "tsa_log": conn.execute("DELETE FROM tsa_log WHERE created_at < ?", (now - 30 * 86400,)).rowcount,
        }
        conn.commit()
    finally:
        conn.close()
    return out
