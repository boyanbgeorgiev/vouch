#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Pre-flight check before a rehearsal or the pitch (SPEC §13.1, T−60 … T−5). Read-only: it changes nothing
on the server (the TSA check stamps one random hash, which reveals nothing).

  python tools/preflight.py                              https://passport.stampr.eu
  python tools/preflight.py --server http://127.0.0.1:8000 --no-tls --no-mqtt

Every line is PASS, WARN or FAIL; the exit code is 1 if anything FAILs. The things a script cannot see
(the phone, the hotspot, the speaker, the backup video) are printed as a checklist at the end.
"""
import argparse
import datetime
import json
import secrets
import socket
import ssl
import sys
import time
from pathlib import Path
from typing import Callable, List, NamedTuple, Optional
from urllib.parse import urlparse

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "server"))

from pasport_server.core import cert as certs  # noqa: E402
from pasport_server.core import holder  # noqa: E402
from pasport_server.core import packet as packets  # noqa: E402

DEFAULT_SERVER = "https://passport.stampr.eu"
DEMO_TEAMS = 3

MANUAL = [
    "T−6 h: the wallet has at least 3 closed demo days marked „Печат ✓“ (S3.6, rehearsals)",
    "T−6 h: the holder card was scanned in the wallet BEFORE those days (else W-15/W-14); the name for the doctor is on the slide",
    "T−60: laptop on power; this check passes",
    "T−45: tools/demo_reset.sh; hotspot on 2.4 GHz; station and badge LEDs show „working“",
    "T−30: board on the second screen; wallet paired, shift started at the station (heavy, acclimatized, work), sync green",
    "T−15: the speaker and the jackhammer recording tested; the speaker next to the badge, not facing the audience",
    "T−10: share 3 recorded days for 1 day; QR on the phone and on the slide; tested from a spare phone on mobile data",
    "T−5: backup video in the next tab; /site open with the admin token; the tamper panel tried once",
]


class Result(NamedTuple):
    level: str  # PASS, WARN, FAIL
    name: str
    detail: str = ""


def _get(http, path: str):
    r = http.get(path)
    r.raise_for_status()
    return r.json()


def check_health(http) -> Result:
    try:
        h = _get(http, "/v1/health")
    except Exception as e:
        return Result("FAIL", "backend", f"/v1/health: {type(e).__name__}")
    bad = [k for k, ok in h.get("dbs", {}).items() if not ok]
    return Result("PASS" if h.get("ok") and not bad else "FAIL", "backend", f"version {h.get('version')}" + (f", broken: {bad}" if bad else ""))


def check_time(http, now: Callable[[], float]) -> Result:
    try:
        skew = _get(http, "/v1/time")["unix"] - now()
    except Exception as e:
        return Result("FAIL", "clock", type(e).__name__)
    level = "PASS" if abs(skew) <= 5 else "WARN" if abs(skew) <= 60 else "FAIL"
    return Result(level, "clock", f"server − this machine = {skew:+.0f} s")


def check_root(http, repo: Path = REPO) -> Result:
    try:
        root = _get(http, "/v1/registry/root")
    except Exception as e:
        return Result("FAIL", "root", f"/v1/registry/root: {type(e).__name__} (init-root, then restart the server)")
    local = (repo / "server" / "pasport_server" / "root_pub.txt")
    expected = local.read_text().strip() if local.exists() else None
    if expected and expected != root["root_pub"]:
        return Result("FAIL", "root", f"server {root['fingerprint']} differs from root_pub.txt in this checkout (git pull?)")
    return Result("PASS", "root", f"fingerprint {root['fingerprint']}")


def check_tls(url: str, min_days: int = 7) -> Result:
    u = urlparse(url)
    try:
        ctx = ssl.create_default_context()
        with socket.create_connection((u.hostname, u.port or 443), timeout=10) as sock:
            with ctx.wrap_socket(sock, server_hostname=u.hostname) as tls:
                not_after = tls.getpeercert()["notAfter"]
    except Exception as e:
        return Result("FAIL", "TLS", f"{type(e).__name__}: {e}"[:120])
    days = (datetime.datetime.fromtimestamp(ssl.cert_time_to_seconds(not_after), datetime.timezone.utc)
            - datetime.datetime.now(datetime.timezone.utc)).days
    return Result("PASS" if days >= min_days else "WARN", "TLS", f"certificate valid for {days} more days")


def check_devices(http) -> List[Result]:
    try:
        devices = _get(http, "/v1/registry/certs")
    except Exception as e:
        return [Result("FAIL", "registry", type(e).__name__)]
    out = []
    for kind, typ in (("station", 1), ("badge", 2)):
        rows = [d for d in devices if d["type"] == typ]
        if not rows:
            out.append(Result("FAIL" if typ == 1 else "WARN", f"registry: {kind}", "none provisioned (provision.py device)"))
            continue
        parts = []
        for d in rows:
            c = certs.parse_cert(bytes.fromhex(_get(http, f"/v1/registry/certs/{d['device_id']}")["cert"]))
            flags = ["DEMO" if c.demo else "REAL", *(["UNCALIBRATED"] if c.uncalibrated else [])]
            parts.append(f"{d['device_id']} ({d['label'] or '-'}, {', '.join(flags)})")
        out.append(Result("PASS", f"registry: {kind}", "; ".join(parts)))
    # SPEC v1.1: without a holder card every day of that badge is yellow (W-15) on the doctor's page
    held, missing = [], []
    for d in (d for d in devices if d["type"] == 2):
        r = http.get(f"/v1/registry/holders/{d['device_id']}")
        if r.status_code == 200:
            held.append(f"{d['device_id']} ({holder.parse_att(bytes.fromhex(r.json()['att'])).issuer})")
        else:
            missing.append(d["device_id"])
    if missing:
        out.append(Result("WARN", "registry: holder cards", f"none for {', '.join(missing)}: the doctor sees W-15 "
                          "(provision.py holder)" + (f"; with a card: {'; '.join(held)}" if held else "")))
    elif held:
        out.append(Result("PASS", "registry: holder cards", "; ".join(held)))
    return out


def check_site(http, now: Callable[[], float], min_wbgt: float) -> List[Result]:
    out = []
    try:
        info = _get(http, "/v1/site/info")
        status = _get(http, "/v1/site/status")
    except Exception as e:
        return [Result("FAIL", "site", type(e).__name__)]
    if not info["stations"]:
        return [Result("FAIL", "site: stations", "the site has no station (tools/demo_reset.sh after provisioning)")]
    for s in info["stations"]:
        try:
            interval = certs.parse_cert(bytes.fromhex(_get(http, f"/v1/registry/certs/{s['station_id']}")["cert"])).interval_s
            latest = _get(http, f"/v1/site/stations/{s['station_id']}/latest")
            age = now() - packets.parse_packet(bytes.fromhex(latest["packet"])).time
            # fresh as in A-04: a packet within the last 3 · interval_s
            out.append(Result("PASS" if age <= 3 * interval else "FAIL", f"site: station {s['label']}",
                              f"newest packet {age:.0f} s old, {s.get('packets', '?')} stored, WBGT {latest['derived']['wbgt']}"))
        except Exception:
            out.append(Result("FAIL", f"site: station {s['label']}", "no packet yet (is the station or sim_station.py running?)"))
    teams = status.get("teams", [])
    out.append(Result("PASS" if len(teams) >= DEMO_TEAMS else "WARN", "board: teams",
                      ", ".join(f"{t['name']} {t['state']}" for t in teams) or "no teams (tools/demo_reset.sh)"))
    if status.get("station") and status["station"]["fresh"] and status.get("wbgt5") is not None:
        eff = status["wbgt5"] + status["demo_offset_c"]
        offset = f" (with demo_offset_c {status['demo_offset_c']:+.1f})" if status["demo_offset_c"] else ""
        out.append(Result("PASS" if eff >= min_wbgt else "WARN", "board: WBGT",
                          f"{eff:.1f} °C{offset}; the demo needs ≥ {min_wbgt} for the red teams"))
    else:
        out.append(Result("FAIL", "board: WBGT", "GREY: no fresh station data"))
    return out


def check_tsa(http) -> Result:
    try:
        # "free": a rehearsal check must not spend a qualified B-Trust timestamp (D-13)
        r = http.post("/v1/relay/tsa", json={"digest": secrets.token_hex(32), "free": True})
        if r.status_code != 200:
            return Result("FAIL", "TSA", f"HTTP {r.status_code}: recorded days still verify; new days stay „без печат“")
        names = [t["tsa"] for t in r.json()["tokens"]]
    except Exception as e:
        return Result("FAIL", "TSA", type(e).__name__)
    return Result("PASS", "TSA", "token from " + ", ".join(names))


def check_mqtt(url: str) -> Result:
    """An anonymous MQTT connect over WSS must reach the broker and be refused."""
    try:
        import paho.mqtt.client as mqtt
    except ImportError:
        return Result("WARN", "MQTT broker", "paho-mqtt not installed; skipped")
    u = urlparse(url)
    box = {}
    c = mqtt.Client(callback_api_version=mqtt.CallbackAPIVersion.VERSION2, client_id=f"preflight-{secrets.token_hex(4)}",
                    transport="websockets")
    c.ws_set_options(path="/mqtt")
    if u.scheme == "https":
        c.tls_set(cert_reqs=ssl.CERT_REQUIRED)
    c.on_connect = lambda cl, ud, flags, rc, props: box.setdefault("rc", str(rc))
    try:
        c.connect(u.hostname, u.port or (443 if u.scheme == "https" else 80), keepalive=10)
        c.loop_start()
        for _ in range(50):
            if "rc" in box:
                break
            time.sleep(0.1)
    except Exception as e:
        return Result("FAIL", "MQTT broker", f"{type(e).__name__}: {e}"[:120])
    finally:
        c.loop_stop()
        try:
            c.disconnect()
        except Exception:
            pass
    rc = box.get("rc")
    if rc == "Not authorized":
        return Result("PASS", "MQTT broker", "reachable over WSS; anonymous access refused")
    if rc == "Success":
        return Result("FAIL", "MQTT broker", "anonymous access was ACCEPTED: check allow_anonymous")
    return Result("FAIL", "MQTT broker", f"no MQTT answer ({rc or 'timeout'})")


def run(http, server: str, now: Callable[[], float] = time.time, min_wbgt: float = 29.5, tls: bool = True,
        tsa: bool = True, mqtt: bool = True, repo: Path = REPO, clock: Optional[Callable[[], float]] = None) -> List[Result]:
    """`now` dates the packets (tests move it); the clock check always compares real clocks unless `clock` is given."""
    results = [check_health(http), check_time(http, clock or time.time), check_root(http, repo)]
    if tls and server.startswith("https"):
        results.append(check_tls(server))
    results += check_devices(http)
    results += check_site(http, now, min_wbgt)
    if tsa:
        results.append(check_tsa(http))
    if mqtt:
        results.append(check_mqtt(server))
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--server", default=DEFAULT_SERVER)
    parser.add_argument("--min-wbgt", type=float, default=29.5, help="WBGT the board must show for the demo (§13.1 T−15)")
    parser.add_argument("--no-tls", action="store_true")
    parser.add_argument("--no-tsa", action="store_true", help="do not ask the TSA for a token")
    parser.add_argument("--no-mqtt", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    import httpx

    with httpx.Client(base_url=args.server, timeout=20) as http:
        results = run(http, args.server, min_wbgt=args.min_wbgt, tls=not args.no_tls, tsa=not args.no_tsa,
                      mqtt=not args.no_mqtt)
    if args.json:
        print(json.dumps([r._asdict() for r in results], ensure_ascii=False, indent=2))
    else:
        for r in results:
            print(f"{r.level:4}  {r.name}: {r.detail}")
        print("\nBy hand (SPEC §13.1):")
        for line in MANUAL:
            print(f"  [ ] {line}")
    fails = sum(r.level == "FAIL" for r in results)
    warns = sum(r.level == "WARN" for r in results)
    print(f"\n{len(results) - fails - warns} pass, {warns} warn, {fails} fail")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
