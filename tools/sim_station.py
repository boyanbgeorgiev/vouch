#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Station simulator (S1.2): signs D-01 station packets like the firmware and POSTs them to /v1/site/packets.

  python tools/sim_station.py --server http://127.0.0.1:8000            secrets/sim_station.key, forever
  python tools/sim_station.py --kat --server <test server> --tamper     V1.3: accepted 1, the changed copy E-05
  PSP_MQTT_PASS=... python tools/sim_station.py --mqtt wss://passport.stampr.eu/mqtt   the firmware path (spec/mqtt.md)

The device needs a certificate in the registry and a row in site stations (`provision.py device --sim`).
Counter = time / interval_s, so it only grows and needs no state file.
"""
import argparse
import random

import httpx

import simlib

PROFILES = {
    # Tg, Tnwb, Ta, RH: the demo chamber of SPEC §3.7 (WBGT about 30.9) and a November room (about 16)
    "chamber": (40.0, 27.0, 33.0, 60.0),
    "room": (21.5, 13.9, 21.0, 45.0),
}


def values(profile: str, t: int) -> tuple:
    """Seeded by the interval, so a restart inside the same interval repeats the packet (duplicate, not E-09)."""
    rng = random.Random(t)
    tg, tnwb, ta, rh = PROFILES[profile]
    return (round(tg + rng.gauss(0, 0.3), 2), round(tnwb + rng.gauss(0, 0.2), 2),
            round(ta + rng.gauss(0, 0.2), 2), round(min(100.0, max(0.0, rh + rng.gauss(0, 1.0))), 1))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    simlib.add_args(parser, "station")
    parser.add_argument("--profile", choices=sorted(PROFILES), default="chamber")
    args = parser.parse_args()

    seed = simlib.load_seed(args, "station")
    device_id = simlib.ed25519.public_key(seed)[:8]
    with httpx.Client(base_url=args.server, timeout=10) as client:
        cert = simlib.fetch_cert(client, device_id.hex(), "station" if args.kat else "")
        interval = cert.interval_s
        link = simlib.MqttLink(args.mqtt, "site/stations", device_id.hex(), 1) if args.mqtt else None
        print(f"station {device_id.hex()} interval {interval} s, sending to {args.mqtt or args.server}", flush=True)
        sent = 0
        try:
            while True:
                t = simlib.last_closed_interval(interval)
                body = simlib.packets.packet_body(simlib.packets.TYPE_STATION, device_id, t // interval, t,
                                                  values(args.profile, t))
                p = simlib.packets.sign_packet(body, seed)
                batch = p + simlib.tampered(p) if args.tamper else p
                label = f"t={t} counter={t // interval}" + (" (+ tampered copy)" if args.tamper else "")
                if link:
                    ack = link.send(batch)
                    simlib.report_ack(label, ack)
                    ok = ack.get("status") == 200
                else:
                    r = client.post("/v1/site/packets", content=batch, headers=simlib.OCTET)
                    simlib.report(label, r)
                    ok = r.status_code == 200
                sent += 1
                if args.tamper or (args.count and sent >= args.count):
                    return 0 if ok else 1
                simlib.wait_for_next_boundary(interval)
        finally:
            if link:
                link.close()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(0)
