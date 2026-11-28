#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Qualified RFC 3161 timestamps from B-Trust (BORICA AD), a qualified trust service provider under eIDAS.

A client with no dependencies beyond Python's standard library and the `openssl` command. The backend uses it
(tsa.py); it also runs on its own:

    python server/pasport_server/btrust.py <sha256 hex>                 one REAL timestamp, written to <hex>.tsr
    python server/pasport_server/btrust.py --verify token.tsr <sha256 hex>    offline check of a saved token

Only the 32-byte digest leaves this machine. A token is accepted only if all of this holds (fail closed):
  - the reply is "granted" and carries the digest and the nonce that were sent;
  - its signature chains to "B-Trust Root Qualified CA" through "B-Trust Operational Qualified CA"
    (server/tsa/btrust-root-qca.pem, btrust-oper-qca.pem), checked by `openssl ts -verify`;
  - its policy is 0.4.0.2023.1.1, the ETSI EN 319 421 best-practices policy for time-stamps.

Every request is a real qualified timestamp of a paid service: tests never call it (they check a saved token).
The same client in PHP is tools/btrust/btrust_tsa.php.
"""
import calendar
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable, List, Optional

URL = "http://tsa.b-trust.org"
POLICY = "0.4.0.2023.1.1"
TSA_DIR = Path(__file__).resolve().parent.parent / "tsa"
ROOT = TSA_DIR / "btrust-root-qca.pem"
INTERMEDIATE = TSA_DIR / "btrust-oper-qca.pem"
TIMEOUT_S = 15
MAX_REPLY = 1 << 20
DIGEST = re.compile(r"^[0-9a-f]{64}$")


class BtrustError(Exception):
    pass


def _openssl(args: List[str]) -> str:
    try:
        out = subprocess.run(["openssl", "ts", *args], capture_output=True, timeout=TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise BtrustError(f"openssl: {type(e).__name__}")
    if out.returncode != 0:
        raise BtrustError("openssl ts " + args[0] + " failed: " + out.stderr.decode("utf-8", "replace").strip()[:300])
    return out.stdout.decode("utf-8", "replace")


def _post(url: str, query: bytes) -> bytes:
    request = urllib.request.Request(url, data=query, method="POST", headers={
        "Content-Type": "application/timestamp-query", "Accept": "application/timestamp-reply"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as r:  # noqa: S310 - the URL is configuration
            if r.status != 200:
                raise BtrustError(f"HTTP {r.status}")
            return r.read(MAX_REPLY + 1)
    except urllib.error.HTTPError as e:
        raise BtrustError(f"HTTP {e.code}")
    except (urllib.error.URLError, OSError) as e:
        raise BtrustError(type(e).__name__)


def _describe(reply_path: str) -> dict:
    """{gen_time, serial, policy} from `openssl ts -reply -text`."""
    text = _openssl(["-reply", "-in", reply_path, "-text"])
    policy = re.search(r"Policy OID:\s*(\S+)", text)
    serial = re.search(r"Serial number:\s*(\S+)", text)
    stamp = re.search(r"Time stamp:\s*(\w{3})\s+(\d+)\s+(\d\d):(\d\d):(\d\d)(?:\.\d+)?\s+(\d{4})\s+GMT", text)
    if not (policy and serial and stamp):
        raise BtrustError("the reply has no policy, serial number or time")
    month = time.strptime(stamp.group(1), "%b").tm_mon
    gen_time = calendar.timegm((int(stamp.group(6)), month, int(stamp.group(2)), int(stamp.group(3)),
                                int(stamp.group(4)), int(stamp.group(5)), 0, 0, 0))
    return {"gen_time": gen_time, "serial": serial.group(1).lower().removeprefix("0x"), "policy": policy.group(1)}


def _check(reply: bytes, how: List[str], root: Path, intermediate: Path) -> dict:
    if not reply or len(reply) > MAX_REPLY:
        raise BtrustError("empty or oversized reply")
    if not root.is_file() or not intermediate.is_file():
        raise BtrustError("the B-Trust CA certificates are missing")
    fd, path = tempfile.mkstemp(suffix=".tsr")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(reply)
        # status, imprint, nonce (with -queryfile), signature and chain in one step
        out = _openssl(["-verify", "-in", path, *how, "-CAfile", str(root), "-untrusted", str(intermediate)])
        if "Verification: OK" not in out:
            raise BtrustError("the token did not verify")
        info = _describe(path)
    finally:
        os.unlink(path)
    if info["policy"] != POLICY:
        raise BtrustError(f"policy {info['policy']} is not the qualified time-stamp policy {POLICY}")
    return {"der": reply, **info}


def verify(digest_hex: str, reply: bytes, root: Path = ROOT, intermediate: Path = INTERMEDIATE) -> dict:
    """Offline: {der, gen_time, serial, policy} if `reply` is a valid B-Trust qualified timestamp of the digest."""
    if not DIGEST.match(digest_hex):
        raise BtrustError("the digest is 64 lower-case hex characters (SHA-256)")
    return _check(reply, ["-digest", digest_hex], root, intermediate)


def stamp(digest_hex: str, url: str = URL, root: Path = ROOT, intermediate: Path = INTERMEDIATE,
          post: Optional[Callable[[str, bytes], bytes]] = None) -> dict:
    """One real qualified timestamp of a SHA-256 digest: {der, gen_time, serial, policy}, or BtrustError."""
    if not DIGEST.match(digest_hex):
        raise BtrustError("the digest is 64 lower-case hex characters (SHA-256)")
    fd, query_path = tempfile.mkstemp(suffix=".tsq")
    os.close(fd)
    try:
        _openssl(["-query", "-digest", digest_hex, "-sha256", "-cert", "-out", query_path])  # with a nonce
        reply = (post or _post)(url, Path(query_path).read_bytes())
        return _check(reply, ["-queryfile", query_path], root, intermediate)
    finally:
        os.unlink(query_path)


def main(argv: List[str]) -> int:
    try:
        if len(argv) == 3 and argv[0] == "--verify":
            info = verify(argv[2].lower(), Path(argv[1]).read_bytes())
        elif len(argv) == 1 and not argv[0].startswith("-"):
            info = stamp(argv[0].lower())
            Path(f"{argv[0].lower()}.tsr").write_bytes(info["der"])
            print(f"saved {argv[0].lower()}.tsr ({len(info['der'])} bytes)")
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except (BtrustError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    print(f"OK  B-Trust qualified timestamp  time {time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime(info['gen_time']))} UTC  "
          f"serial {info['serial']}  policy {info['policy']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
