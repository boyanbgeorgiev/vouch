# SPDX-License-Identifier: AGPL-3.0-or-later
"""K-04 RFC 3161 timestamps (SPEC §5.5). Only the hash leaves the server; tsa_log keeps hash, TSA, ok, genTime."""
import os
import subprocess
import tempfile
from typing import List, Optional, Tuple

import httpx
from asn1crypto import tsp

from . import btrust, clock, db

TIMEOUT_S = 10
SYSTEM_CA = "/etc/ssl/certs/ca-certificates.crt"


class TsaError(Exception):
    pass


# every TSA whose tokens this server can check, whether or not it is asked for new ones
KNOWN = ("btrust", "freetsa", "digicert")


def btrust_used_today(settings) -> int:
    """Requests sent to B-Trust since 00:00 UTC, failed ones too: each one is a real request to a paid service."""
    start = clock.now() - clock.now() % 86400
    conn = db.connect(settings.data_dir, "relay")
    try:
        return conn.execute("SELECT COUNT(*) FROM tsa_log WHERE tsa = 'btrust' AND created_at >= ?", (start,)).fetchone()[0]
    finally:
        conn.close()


def tsa_list(settings) -> List[Tuple[str, str]]:
    """The TSAs to ask, in order. B-Trust (qualified, D-13) is first when it is switched on and under its daily cap."""
    free = [("freetsa", settings.tsa_freetsa_url), ("digicert", settings.tsa_digicert_url)]
    if settings.tsa_btrust and btrust_used_today(settings) < settings.tsa_btrust_daily_max:
        return [("btrust", settings.tsa_btrust_url), *free]
    return free


def _openssl(args: List[str], data: Optional[bytes] = None) -> subprocess.CompletedProcess:
    return subprocess.run(["openssl", "ts", *args], input=data, capture_output=True, timeout=TIMEOUT_S)


def make_query(digest_hex: str) -> bytes:
    """DER TimeStampReq for a SHA-256 digest, with a nonce and certReq (`openssl ts -query ... -cert`)."""
    out = _openssl(["-query", "-digest", digest_hex, "-sha256", "-cert"])
    if out.returncode != 0 or not out.stdout:
        raise TsaError("openssl ts -query failed")
    return out.stdout


def parse(der: bytes) -> dict:
    """{granted, gen_time, imprint (hex), nonce} from a DER TimeStampResp (asn1crypto)."""
    resp = tsp.TimeStampResp.load(der)
    status = resp["status"]["status"].native
    if status not in ("granted", "granted_with_mods"):
        return {"granted": False, "status": status}
    info = resp["time_stamp_token"]["content"]["encap_content_info"]["content"].parsed
    imprint = info["message_imprint"]
    return {
        "granted": True,
        "gen_time": int(info["gen_time"].native.timestamp()),
        "imprint": imprint["hashed_message"].native.hex(),
        "imprint_alg": imprint["hash_algorithm"]["algorithm"].native,
        "nonce": info["nonce"].native,
    }


def _query_nonce(query: bytes) -> Optional[int]:
    return tsp.TimeStampReq.load(query)["nonce"].native


def openssl_verify(settings, digest_hex: str, der: bytes, name: str) -> bool:
    """`openssl ts -verify -digest`: FreeTSA against its own chain, DigiCert against the system CA bundle,
    B-Trust against the BORICA qualified CAs and its time-stamp policy (btrust.py)."""
    if name == "btrust":
        try:
            btrust.verify(digest_hex, der)
            return True
        except btrust.BtrustError:
            return False
    chain = (["-CAfile", str(settings.tsa_freetsa_ca), "-untrusted", str(settings.tsa_freetsa_cert)]
             if name == "freetsa" else ["-CAfile", SYSTEM_CA])
    fd, path = tempfile.mkstemp(suffix=".tsr")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(der)
        out = _openssl(["-verify", "-digest", digest_hex, "-in", path, *chain])
    finally:
        os.unlink(path)
    return out.returncode == 0 and b"Verification: OK" in out.stdout


def ask(settings, name: str, url: str, digest_hex: str) -> Tuple[bytes, int]:
    """One TSA: (token DER, genTime), or TsaError. Checks status, imprint, nonce and the chain."""
    if name == "btrust":
        try:
            token = btrust.stamp(digest_hex, url)
        except btrust.BtrustError as e:
            raise TsaError(str(e)[:120])
        return token["der"], token["gen_time"]
    query = make_query(digest_hex)
    try:
        r = httpx.post(url, content=query, headers={"Content-Type": "application/timestamp-query"}, timeout=TIMEOUT_S)
    except httpx.HTTPError as e:
        raise TsaError(type(e).__name__)
    if r.status_code != 200:
        raise TsaError(f"HTTP {r.status_code}")
    try:
        info = parse(r.content)
    except Exception:
        raise TsaError("not a TimeStampResp")
    if not info["granted"]:
        raise TsaError(f"status {info['status']}")
    if info["imprint_alg"] != "sha256" or info["imprint"] != digest_hex:
        raise TsaError("imprint mismatch")
    if info["nonce"] != _query_nonce(query):
        raise TsaError("nonce mismatch")
    if not openssl_verify(settings, digest_hex, r.content, name):
        raise TsaError("chain or signature")
    return r.content, info["gen_time"]


def _log(settings, digest_hex: str, name: str, ok: bool, gen_time: Optional[int]) -> None:
    conn = db.connect(settings.data_dir, "relay")
    try:
        conn.execute("INSERT INTO tsa_log(digest, tsa, ok, gen_time, created_at) VALUES (?, ?, ?, ?, ?)",
                     (bytes.fromhex(digest_hex), name, int(ok), gen_time, clock.now()))
        conn.commit()
    finally:
        conn.close()


def stamp(settings, digest_hex: str, free_only: bool = False) -> dict:
    """POST /v1/relay/tsa: the first TSA of tsa_list that answers; the next one on any failure; all when
    PSP_TSA_BOTH=1."""
    tokens, errors = [], []
    for name, url in tsa_list(settings):
        if free_only and name == "btrust":
            continue
        if tokens and not settings.tsa_both:
            break
        try:
            der, gen_time = ask(settings, name, url, digest_hex)
        except (TsaError, subprocess.TimeoutExpired) as e:
            errors.append({"tsa": name, "error": str(e) or type(e).__name__})
            _log(settings, digest_hex, name, False, None)
            continue
        tokens.append({"tsa": name, "der": der, "gen_time": gen_time})
        _log(settings, digest_hex, name, True, gen_time)
    return {"tokens": tokens, "errors": errors}


def check(settings, digest_hex: str, der: bytes) -> dict:
    """POST /v1/relay/tsa/verify: {ok, tsa, gen_time, reason}. reason is E-07 (other data) or E-08 (not genuine)."""
    try:
        info = parse(der)
    except Exception:
        return {"ok": False, "tsa": None, "gen_time": None, "reason": "E-08"}
    if not info["granted"]:
        return {"ok": False, "tsa": None, "gen_time": None, "reason": "E-08"}
    if info["imprint_alg"] != "sha256" or info["imprint"] != digest_hex:
        return {"ok": False, "tsa": None, "gen_time": info["gen_time"], "reason": "E-07"}
    for name in KNOWN:
        if openssl_verify(settings, digest_hex, der, name):
            return {"ok": True, "tsa": name, "gen_time": info["gen_time"], "reason": None}
    return {"ok": False, "tsa": None, "gen_time": info["gen_time"], "reason": "E-08"}
