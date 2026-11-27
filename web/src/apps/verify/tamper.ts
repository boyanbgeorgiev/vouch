// SPDX-License-Identifier: AGPL-3.0-or-later
// F-29 demo panel: change one value of one packet in memory. The signature is left as it was, so the
// record no longer verifies (E-05) and the day's Merkle root no longer matches (E-06).
import type { Bundle } from "../../core/bundle";
import { bytesToHex, hexToBytes, view } from "../../core/bytes";

/** v0 (LAeq for a badge, Tg for a station) of packet `packetIndex` in day `dayIndex` changes by `delta`. */
export function tamperBundle(json: string, dayIndex: number, packetIndex: number, delta = -10): string {
  const bundle = JSON.parse(json) as Bundle;
  const day = bundle.days[dayIndex];
  const hex = day?.packets[packetIndex];
  if (!day || !hex) return json;
  const p = hexToBytes(hex);
  const d = view(p);
  const v0 = d.getFloat32(18, true);
  d.setFloat32(18, (Number.isNaN(v0) ? 0 : v0) + delta, true);
  day.packets[packetIndex] = bytesToHex(p);
  return JSON.stringify(bundle);
}

/** The packets of a day as the panel lists them. */
export function listPackets(json: string, dayIndex: number): { index: number; type: number; time: number; v0: number }[] {
  const bundle = JSON.parse(json) as Bundle;
  return (bundle.days[dayIndex]?.packets ?? []).map((hex, index) => {
    const d = view(hexToBytes(hex));
    return { index, type: d.getUint8(1), time: d.getUint32(14, true), v0: d.getFloat32(18, true) };
  });
}
