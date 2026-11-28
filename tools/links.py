#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Short links for printed QR codes: https://passport.stampr.eu/q/<code> → a target you can change at any time.

  python tools/links.py set j1 j2 j3 j4 j5 --target "https://passport.stampr.eu/v#s=…&k=…" --note жури
  python tools/links.py list                     codes, targets, scans and distinct phones
  python tools/links.py scans j1                 every scan of j1: time, phone (cookie), device class
  python tools/links.py qr j1 j2 j3 j4 j5        stickers/q_<code>.png to print (the QR holds only /q/<code>)
  python tools/links.py delete j1 [--scans]

One code per jury member tells you who scanned; the cookie tells repeat scans of one phone apart. The admin token
comes from PSP_ADMIN_TOKEN or is asked for; it is never printed. A target with the share key (#s=…&k=…) is stored
on the server, so for these QR codes the key does reach the server: fine for demo days, never for real workers.
"""
import argparse
import datetime
import getpass
import os
import sys
from pathlib import Path

DEFAULT_SERVER = "https://passport.stampr.eu"
REPO = Path(__file__).resolve().parent.parent


def when(t) -> str:
    return datetime.datetime.fromtimestamp(t).strftime("%d.%m %H:%M:%S") if t else "-"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--server", default=DEFAULT_SERVER)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("set", help="create or change codes")
    p.add_argument("codes", nargs="+")
    p.add_argument("--target", required=True, help="a path (/v#…, /board) or an https:// URL")
    p.add_argument("--note", default="")
    sub.add_parser("list", help="all codes with their scan counts")
    p = sub.add_parser("scans", help="the scans of one code")
    p.add_argument("code")
    p = sub.add_parser("qr", help="PNG stickers to print")
    p.add_argument("codes", nargs="+")
    p.add_argument("--out", default=str(REPO / "stickers"))
    p = sub.add_parser("delete", help="remove codes")
    p.add_argument("codes", nargs="+")
    p.add_argument("--scans", action="store_true", help="also delete their scans")
    args = parser.parse_args()

    if args.cmd == "qr":
        sys.path.insert(0, str(REPO / "tools"))
        from provision import write_sticker

        for code in args.codes:
            url = f"{args.server.rstrip('/')}/q/{code}"
            print(write_sticker(Path(args.out) / f"q_{code}.png", url, ["Vouch", url.split("://", 1)[1]]))
        return 0

    import httpx

    token = os.environ.get("PSP_ADMIN_TOKEN") or getpass.getpass("admin token: ")
    with httpx.Client(base_url=args.server, headers={"Authorization": f"Bearer {token}"}, timeout=20) as http:
        if args.cmd == "set":
            for code in args.codes:
                r = http.put(f"/v1/links/admin/{code}", json={"target": args.target, "note": args.note})
                print(f"{code}: {'OK' if r.status_code == 200 else r.status_code} {r.json().get('error', {}).get('message', '')}".rstrip())
        elif args.cmd == "list":
            r = http.get("/v1/links/admin")
            r.raise_for_status()
            for link in r.json():
                print(f"{link['code']:<10} {link['scans']:>4} scans  {link['visitors']:>3} phones  last {when(link['last_scan'])}"
                      f"  → {link['target'][:60]}{'…' if len(link['target']) > 60 else ''}  {link['note']}")
        elif args.cmd == "scans":
            r = http.get(f"/v1/links/admin/{args.code}/scans")
            r.raise_for_status()
            for s in r.json():
                print(f"{when(s['t'])}  phone {s['visitor']}  {s['device']:<8} {'first scan' if s['first'] else 'again'}")
        elif args.cmd == "delete":
            for code in args.codes:
                r = http.delete(f"/v1/links/admin/{code}", params={"scans": "true"} if args.scans else None)
                print(f"{code}: {'deleted' if r.status_code == 200 else r.status_code}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
