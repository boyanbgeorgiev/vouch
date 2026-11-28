#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Badge simulator (S1.2): signs D-01 badge packets like the firmware and POSTs them to the relay.

  python tools/sim_badge.py --station-id <hex16>                 secrets/sim_badge.key, forever
  python tools/sim_badge.py --kat --server <test server> --count 3
  PSP_MQTT_PASS=... python tools/sim_badge.py --mqtt wss://passport.stampr.eu/mqtt   the firmware path (spec/mqtt.md)
  python tools/sim_badge.py --mic --server https://passport.stampr.eu                 G1 fallback: the laptop microphone

The badge must be paired first (claim code from `provision.py device --sim`, then the wallet or POST /v1/relay/pair);
until then the relay answers 409. With --station-id, linked_hash is SHA-256 of that station's newest packet if it
is from the last 3 intervals (D-01), otherwise zeros.
--mic measures the laptop microphone with A-07 (tools/a07.py) instead of random values: provision the key with
`provision.py device --sim --type badge --demo --uncalibrated --label laptop`; it needs `pip install sounddevice` and
PortAudio (Fedora: `sudo dnf install portaudio`). No audio is stored or sent, and the values are not printed.
"""
import argparse
import hashlib
import random
import struct
import time

import httpx

import a07
import simlib


def linked_hash(client: httpx.Client, station_id: str, t: int, interval: int) -> bytes:
    if not station_id:
        return bytes(32)
    # Both simulators wake at the same boundary. If the badge asks first, it gets the station's record of the
    # interval before, and the first badge record of a day then points outside the day (W-04 on a short day).
    # So it waits up to 2 s for the station's record of the same interval, and takes an older one only then.
    content = b""
    for _ in range(10):
        r = client.get(f"/v1/site/stations/{station_id}/latest.bin")
        if r.status_code != 200 or len(r.content) != 130 or r.content[1] != simlib.packets.TYPE_STATION:
            return bytes(32)
        content = r.content
        if struct.unpack_from("<I", content, 14)[0] >= t:
            break
        time.sleep(0.2)
    station_time = struct.unpack_from("<I", content, 14)[0]
    return hashlib.sha256(content).digest() if t - 3 * interval <= station_time <= t else bytes(32)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    simlib.add_args(parser, "badge")
    parser.add_argument("--station-id", default="", help="16-hex device_id of the station to link to")
    parser.add_argument("--laeq", type=float, default=94.0, help="mean LAeq in dB(A) for the random values")
    parser.add_argument("--mic", action="store_true", help="measure the laptop microphone (A-07) instead")
    parser.add_argument("--mic-device", default=None, help="sounddevice input device name or index")
    args = parser.parse_args()

    seed = simlib.load_seed(args, "badge")
    device_id = simlib.ed25519.public_key(seed)[:8]
    with httpx.Client(base_url=args.server, timeout=10) as client:
        cert = simlib.fetch_cert(client, device_id.hex(), "badge" if args.kat else "")
        interval = cert.interval_s
        link = simlib.MqttLink(args.mqtt, "relay/badges", device_id.hex(), 2) if args.mqtt else None
        mic = None
        if args.mic:
            device = int(args.mic_device) if args.mic_device and args.mic_device.isdigit() else args.mic_device
            mic = a07.MicSource(interval, cert.cal_offset_cdb / 100.0, device)
        print(f"badge {device_id.hex()} interval {interval} s, sending to {args.mqtt or args.server}"
              + (" (microphone; the first interval is dropped)" if mic else ""), flush=True)
        sent = 0
        if not mic and not args.tamper:
            # An instance stopped a moment ago may already have sent the last closed interval, with another
            # --laeq or another station packet in linked_hash: the same counter with other bytes is E-09 and a
            # red day. Starting one interval later never repeats a counter.
            simlib.wait_for_next_boundary(interval)
        try:
            while True:
                if mic:
                    t, vals = mic.next_interval()
                else:
                    t = simlib.last_closed_interval(interval)
                    rng = random.Random(t)  # same interval, same values: a restart gives a duplicate, not E-09
                    laeq = round(args.laeq + rng.gauss(0, 1.5), 2)
                    vals = (laeq, round(laeq + 6 + rng.random() * 3, 2), float(interval), 0.0)
                body = simlib.packets.packet_body(simlib.packets.TYPE_BADGE, device_id, t // interval, t, vals,
                                                  linked_hash(client, args.station_id, t, interval))
                p = simlib.packets.sign_packet(body, seed)
                batch = p + simlib.tampered(p) if args.tamper else p
                label = f"t={t} counter={t // interval}" + (" (+ tampered copy)" if args.tamper else "")
                if link:
                    ack = link.send(batch)
                    simlib.report_ack(label, ack)
                    status = ack.get("status")
                else:
                    r = client.post(f"/v1/relay/badges/{device_id.hex()}/packets", content=batch, headers=simlib.OCTET)
                    simlib.report(label, r)
                    status = r.status_code
                if status == 409:
                    print("the badge is not paired yet: pair it in the wallet (claim code) first", flush=True)
                sent += 1
                if args.tamper or (args.count and sent >= args.count):
                    return 0 if status == 200 else 1
                if not mic:
                    simlib.wait_for_next_boundary(interval)
        finally:
            if link:
                link.close()
            if mic:
                mic.close()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(0)
