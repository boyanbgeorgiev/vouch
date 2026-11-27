#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""T-22 (SPEC §12.3): no token, claim code, share key or holder card in any log; tsa_log holds hashes only.

Runs on the server, where the logs are.

  tools/check_logs.py --self-test --env-file ~/passport-setup/server.env
      goes through the flows that carry secrets on the live server (claim code, pairing, inbox reads with the
      token, a share with its delete token, a timestamp), then looks for exactly those values; cleans up after.
  tools/check_logs.py --since "2 hours ago" < secrets.txt
      after a demo run: one secret per line on stdin (inbox token, claim code, share key, ...).

Also searched every time: PSP_ADMIN_TOKEN and PSP_MQTT_PASSWORD (from the environment or --env-file) and header or
field names that should never be logged. Secrets and matching lines are never printed, only counts and line numbers.
Exit 0 when nothing is found.
"""
import argparse
import base64
import hashlib
import os
import secrets
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional

import httpx

REPO = Path(__file__).resolve().parent.parent
FILES = [Path("/var/log/apache2/passport_access.log"), Path("/var/log/apache2/passport_error.log"),
         Path("/var/log/mosquitto/mosquitto.log")]
# "psph1." is the holder card (SPEC v1.1): it carries the holder's name and salt and is never logged
NAMES = ["authorization:", "bearer ", "claim_code", "inbox_token", "delete_token", "x-delete-token", "psp_admin_token",
         "psph1."]
CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
THROWAWAY_DEVICE = "ffffffffffff7e22"  # not a real device; its claim row is removed at the end
TSA_LOG_COLUMNS = ["id", "digest", "tsa", "ok", "gen_time", "created_at"]


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def load_env_file(path: Path) -> Dict[str, str]:
    out = {}
    for line in path.read_text().splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip().startswith("PSP_"):
            out[key.strip()] = value.strip()
    return out


def variants(secret: str) -> List[str]:
    """A claim code is also searched without dashes and in lower case."""
    found = {secret, secret.lower(), secret.upper()}
    if "-" in secret:
        found |= {secret.replace("-", ""), secret.replace("-", "").lower()}
    return sorted(s for s in found if len(s) >= 8)


def self_test(server: str, admin_token: str, data_dir: Path) -> List[str]:
    """The secrets one pass through the relay creates. Returns them; never prints them."""
    claim = "".join(secrets.choice(CROCKFORD) for _ in range(12))
    claim_display = "-".join(claim[i:i + 4] for i in range(0, 12, 4))
    found = [claim_display]
    admin = {"Authorization": f"Bearer {admin_token}"}
    with httpx.Client(base_url=server, timeout=20) as c:
        r = c.post("/v1/relay/admin/claims", headers=admin,
                   json={"device_id": THROWAWAY_DEVICE, "claim_hash": hashlib.sha256(claim.encode()).hexdigest()})
        r.raise_for_status()
        pair = c.post("/v1/relay/pair", json={"device_id": THROWAWAY_DEVICE, "claim_code": claim_display.lower()})
        pair.raise_for_status()
        inbox, token = pair.json()["inbox_id"], pair.json()["inbox_token"]
        found.append(token)
        bearer = {"Authorization": f"Bearer {token}"}
        c.get(f"/v1/relay/inbox/{inbox}?after=0", headers=bearer).raise_for_status()
        c.post(f"/v1/relay/inbox/{inbox}/ack", headers=bearer, json={"up_to_seq": 0}).raise_for_status()

        share_key = b64url(secrets.token_bytes(32))  # lives only after '#'; a browser never sends it
        found.append(share_key)
        blob = b"PSH1\x00" + secrets.token_bytes(24) + secrets.token_bytes(64)
        share = c.post("/v1/relay/shares", content=blob, headers={"Content-Type": "application/octet-stream",
                                                                    "X-Share-Max-Views": "1"})
        share.raise_for_status()
        share_id, delete_token = share.json()["share_id"], share.json()["delete_token"]
        found.append(delete_token)
        c.get(f"/v1/relay/shares/{share_id}").raise_for_status()
        c.delete(f"/v1/relay/shares/{share_id}", headers={"X-Delete-Token": delete_token}).raise_for_status()

        digest = hashlib.sha256(secrets.token_bytes(32)).hexdigest()
        c.post("/v1/relay/tsa", json={"digest": digest})  # 502 is fine too: the point is the log row

        c.delete(f"/v1/relay/inbox/{inbox}", headers=bearer).raise_for_status()
    conn = sqlite3.connect(data_dir / "relay.db")
    try:
        conn.execute("DELETE FROM claims WHERE device_id = ?", (THROWAWAY_DEVICE,))
        conn.commit()
    finally:
        conn.close()
    return found


def journal(since: str) -> str:
    out = subprocess.run(["journalctl", "--user", "-u", "pasport.service", "--since", since, "--no-pager", "-o", "cat"],
                         capture_output=True, text=True)
    return out.stdout


def scan(label: str, text: str, needles: List[str], names: List[str]) -> int:
    lines = text.splitlines()
    hits = [n for n, line in enumerate(lines, 1) if any(s in line for s in needles)]
    lowered = [n for n, line in enumerate(lines, 1) if any(k in line.lower() for k in names)]
    if hits or lowered:
        print(f"FOUND {label}: {len(hits)} line(s) with a secret, {len(lowered)} with a forbidden name; "
              f"line numbers {sorted(set(hits + lowered))[:20]}")
        return 1
    print(f"OK    {label}: {len(lines)} lines, nothing found")
    return 0


def check_tsa_log(data_dir: Path) -> int:
    conn = sqlite3.connect(f"file:{data_dir / 'relay.db'}?mode=ro", uri=True)
    try:
        columns = [r[1] for r in conn.execute("PRAGMA table_info(tsa_log)")]
        bad = conn.execute("SELECT COUNT(*) FROM tsa_log WHERE length(digest) != 32").fetchone()[0]
        rows = conn.execute("SELECT COUNT(*) FROM tsa_log").fetchone()[0]
    finally:
        conn.close()
    if columns != TSA_LOG_COLUMNS or bad:
        print(f"FOUND tsa_log: columns {columns}, {bad} row(s) whose digest is not a 32-byte hash")
        return 1
    print(f"OK    tsa_log: {rows} rows, columns {', '.join(columns)}, every digest is a 32-byte hash")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--self-test", action="store_true", help="create the secrets with one pass through the relay")
    parser.add_argument("--since", default=None, help='journal window, e.g. "2 hours ago" (default: since the self-test)')
    parser.add_argument("--server", default="https://passport.stampr.eu")
    parser.add_argument("--env-file", type=Path, help="read PSP_* variables from this file (values are never printed)")
    args = parser.parse_args()

    env = dict(os.environ)
    if args.env_file:
        env.update(load_env_file(args.env_file.expanduser()))
    data_dir = Path(env.get("PSP_DATA_DIR", REPO / "data"))
    started = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(time.time() - 2))

    needles: List[str] = [env[k] for k in ("PSP_ADMIN_TOKEN", "PSP_MQTT_PASSWORD") if env.get(k)]
    if args.self_test:
        if not env.get("PSP_ADMIN_TOKEN"):
            sys.exit("--self-test needs PSP_ADMIN_TOKEN (environment or --env-file)")
        needles += self_test(args.server, env["PSP_ADMIN_TOKEN"], data_dir)
        time.sleep(1.5)  # let journald and Apache write their lines
    elif not sys.stdin.isatty():
        needles += [line.strip() for line in sys.stdin if line.strip()]
    needles = sorted({v for s in needles for v in variants(s)})
    print(f"searching for {len(needles)} secret value(s) and {len(NAMES)} forbidden names")

    failures = scan("server journal (pasport.service)", journal(args.since or started), needles, NAMES)
    for path in FILES:
        try:
            text = path.read_text(errors="replace")
        except PermissionError:
            print(f"SKIP  {path}: not readable without sudo")
            continue
        except FileNotFoundError:
            print(f"SKIP  {path}: missing")
            continue
        failures += scan(str(path), text, needles, NAMES)
    failures += check_tsa_log(data_dir)
    print("T-22 passed" if not failures else f"T-22 FAILED in {failures} place(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
