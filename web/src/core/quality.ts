// SPDX-License-Identifier: AGPL-3.0-or-later
// A-05 quality checks (SPEC §6.5): warnings only, never a red day. Used by K-06 step g.
import type { DayFacts } from "./bundle";
import { bytesToHex } from "./bytes";
import { type Cert, parseCert } from "./cert";
import type { WarningCode } from "./codes";
import { packetHash, type Packet, parsePacket, TYPE_BADGE, TYPE_STATION } from "./packet";

/** Stull (2011) wet-bulb temperature, angles in radians; valid for RH 5-99 % and T −20…50 °C. */
export function stull(t: number, rh: number): number {
  return (
    t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(t + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) -
    4.686035
  );
}

const inRange = (v: number, lo: number, hi: number) => v >= lo && v <= hi; // false for NaN

/** Station packet: W-06 (missing or implausible), W-07 (probably a dry wick). values = Tg, Tnwb, Ta, RH. */
export function stationWarnings([tg, tnwb, ta, rh]: readonly number[]): WarningCode[] {
  const out: WarningCode[] = [];
  const plausible =
    inRange(ta!, -20, 60) && inRange(rh!, 0, 100) && inRange(tg!, -20, 90) && inRange(tnwb!, -20, 45) && tnwb! <= ta! + 1.0;
  if (!plausible) out.push("W-06");
  if (inRange(ta!, -20, 50) && inRange(rh!, 5, 99) && !Number.isNaN(tnwb!)) {
    const depression = ta! - stull(ta!, rh!);
    if (depression >= 2.0 && ta! - tnwb! < 0.3 * depression) out.push("W-07");
  }
  return out;
}

/** Badge packet: W-06 (LAeq outside 30…125 with audio), W-05 (saturation), W-08 (low audio coverage). */
export function badgeWarnings([laeq, , validS, satFrac]: readonly number[], intervalS: number): WarningCode[] {
  const out: WarningCode[] = [];
  if (validS! > 0 && !inRange(laeq!, 30, 125)) out.push("W-06");
  if (satFrac! > 0.001) out.push("W-05");
  if (!(validS! >= 0.9 * intervalS)) out.push("W-08");
  return out;
}

/**
 * §6.5: a restart is counter 1, or a counter ≡ 1 (mod 64) whose predecessor is not counter − 1 (7.4 blocks).
 * For the first packet of a day the predecessor is outside the day and unknown, so only counter 1 counts:
 * otherwise one day in 64 would get a W-09 for nothing.
 * D-07 (accepted): §6.5 does not say what to do when the predecessor is unknown.
 */
export function isRestart(previousCounter: number | undefined, counter: number): boolean {
  if (counter === 1) return true;
  return previousCounter !== undefined && counter % 64 === 1 && previousCounter !== counter - 1;
}

interface Series {
  cert: Cert;
  packets: Packet[];
}

/** W-02 gaps in counter or time that are not restarts; W-09 station packets ≤ 20 real minutes after a restart. */
export function seriesWarnings({ cert, packets }: Series): WarningCode[] {
  const out = new Set<WarningCode>();
  let stabilizeUntil = -Infinity;
  packets.forEach((p, i) => {
    const prev = packets[i - 1];
    const restart = isRestart(prev?.counter, p.counter);
    if (prev && !restart && (p.counter !== prev.counter + 1 || p.time !== prev.time + cert.intervalS)) out.add("W-02");
    if (restart) stabilizeUntil = p.time + 1200;
    if (cert.deviceType === TYPE_STATION && p.time < stabilizeUntil) out.add("W-09");
  });
  return [...out];
}

function groups(facts: DayFacts): { cert: Cert; packets: Packet[]; raw: Uint8Array[] }[] {
  const byDevice = new Map<string, { cert: Cert; packets: Packet[]; raw: Uint8Array[] }>();
  for (const raw of facts.validPackets) {
    const id = bytesToHex(raw.slice(2, 10));
    const c = facts.certs.get(id);
    if (!c) continue;
    let g = byDevice.get(id);
    if (!g) byDevice.set(id, (g = { cert: parseCert(c), packets: [], raw: [] }));
    g.packets.push(parsePacket(raw));
    g.raw.push(raw);
  }
  for (const g of byDevice.values()) {
    const order = g.packets.map((_, i) => i).sort((a, b) => g.packets[a]!.counter - g.packets[b]!.counter);
    g.packets = order.map((i) => g.packets[i]!);
    g.raw = order.map((i) => g.raw[i]!);
  }
  return [...byDevice.values()];
}

/** K-06 step g: every A-05 warning of the day (W-02, W-04…W-09, W-11, W-13). */
export function dayQuality(facts: DayFacts): WarningCode[] {
  const out = new Set<WarningCode>();
  const devices = groups(facts);
  const stationHashes = new Set<string>();
  for (const g of devices) if (g.cert.deviceType === TYPE_STATION) for (const r of g.raw) stationHashes.add(bytesToHex(packetHash(r)));
  let badgePackets = 0;
  let unlinked = 0;
  for (const g of devices) {
    for (const code of seriesWarnings(g)) out.add(code);
    if (g.cert.deviceType === TYPE_BADGE && g.cert.uncalibrated) out.add("W-13");
    for (const p of g.packets) {
      if (p.time < g.cert.issuedAt - 300) out.add("W-11");
      const w = g.cert.deviceType === TYPE_STATION ? stationWarnings(p.values) : badgeWarnings(p.values, g.cert.intervalS);
      for (const code of w) out.add(code);
      if (g.cert.deviceType === TYPE_BADGE) {
        badgePackets++;
        if (!stationHashes.has(bytesToHex(p.linkedHash))) unlinked++; // zero or not found
      }
    }
  }
  if (badgePackets > 0 && unlinked > 0.1 * badgePackets) out.add("W-04");
  return [...out];
}

/** §6.5 coverage per device: packets · interval_s / (t_end − t_start), in percent. */
export function coverage(facts: DayFacts): Record<string, number> {
  const span = facts.day.t_end - facts.day.t_start;
  const out: Record<string, number> = {};
  for (const g of groups(facts)) {
    out[bytesToHex(g.cert.deviceId)] = span > 0 ? (100 * g.packets.length * g.cert.intervalS) / span : 0;
  }
  return out;
}
