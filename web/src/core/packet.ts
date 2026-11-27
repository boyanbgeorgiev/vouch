// SPDX-License-Identifier: AGPL-3.0-or-later
// D-01 packet, 130 bytes, little-endian (SPEC §4.1, §4.3).
import { sha256 } from "@noble/hashes/sha256";
import { concatBytes, utf8ToBytes, view } from "./bytes";
import { sign } from "./ed25519";

export const PACKET_LEN = 130;
export const PACKET_BODY_LEN = 66;
export const PACKET_VERSION = 1;
export const CTX_PACKET = utf8ToBytes("PASPORT1");

export const TYPE_STATION = 1;
export const TYPE_BADGE = 2;

/** binary32 quiet NaN 0x7fc00000, little-endian. Written explicitly: DataView's NaN bits are not specified. */
export const NAN_F32 = Uint8Array.of(0x00, 0x00, 0xc0, 0x7f);

export interface Packet {
  version: number;
  type: number;
  deviceId: Uint8Array;
  counter: number;
  time: number;
  /** station: Tg, Tnwb, Ta, RH; badge: LAeq, LAFmax, valid_s, sat_frac. NaN = no value. */
  values: [number, number, number, number];
  linkedHash: Uint8Array;
  signature: Uint8Array;
}

export interface PacketFields {
  type: number;
  deviceId: Uint8Array;
  counter: number;
  time: number;
  values: ReadonlyArray<number | null>;
  linkedHash?: Uint8Array;
}

/** Bytes 0..65 of a packet. A null or NaN value is written as 0x7fc00000. */
export function packetBody(f: PacketFields): Uint8Array {
  if (f.deviceId.length !== 8) throw new Error("device_id is 8 bytes");
  if (f.values.length !== 4) throw new Error("a packet has 4 values");
  const linked = f.linkedHash ?? new Uint8Array(32);
  if (linked.length !== 32) throw new Error("linked_hash is 32 bytes");
  const b = new Uint8Array(PACKET_BODY_LEN);
  const d = view(b);
  d.setUint8(0, PACKET_VERSION);
  d.setUint8(1, f.type);
  b.set(f.deviceId, 2);
  d.setUint32(10, f.counter, true);
  d.setUint32(14, f.time, true);
  f.values.forEach((v, i) => {
    if (v === null || Number.isNaN(v)) b.set(NAN_F32, 18 + 4 * i);
    else d.setFloat32(18 + 4 * i, v, true);
  });
  b.set(linked, 34);
  return b;
}

/** Full packet: body plus the device signature over "PASPORT1" ‖ body. Simulators and tests only. */
export function signPacket(body: Uint8Array, deviceSeed: Uint8Array): Uint8Array {
  if (body.length !== PACKET_BODY_LEN) throw new Error("packet body is 66 bytes");
  return concatBytes(body, sign(deviceSeed, concatBytes(CTX_PACKET, body)));
}

export function parsePacket(p: Uint8Array): Packet {
  if (p.length !== PACKET_LEN) throw new Error("packet is 130 bytes");
  const d = view(p);
  return {
    version: d.getUint8(0),
    type: d.getUint8(1),
    deviceId: p.slice(2, 10),
    counter: d.getUint32(10, true),
    time: d.getUint32(14, true),
    values: [d.getFloat32(18, true), d.getFloat32(22, true), d.getFloat32(26, true), d.getFloat32(30, true)],
    linkedHash: p.slice(34, 66),
    signature: p.slice(66, 130),
  };
}

/** SHA-256 of the whole 130-byte packet (also a badge's linked_hash of a station packet). */
export function packetHash(p: Uint8Array): Uint8Array {
  return sha256(p);
}
