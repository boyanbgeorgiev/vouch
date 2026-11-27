// SPDX-License-Identifier: AGPL-3.0-or-later
// K-02 verify_packet (SPEC §5.3): the same function and the same answers as the Python core.
import { concatBytes, equalBytes, view } from "./bytes";
import { parseCert, verifyCert } from "./cert";
import type { ErrorCode } from "./codes";
import { verifySignature } from "./ed25519";
import { CTX_PACKET, PACKET_BODY_LEN, PACKET_LEN, PACKET_VERSION, TYPE_BADGE, TYPE_STATION } from "./packet";

/** Returns the 130-byte certificate for an 8-byte device_id, or null if it is unknown. */
export type GetCert = (deviceId: Uint8Array) => Uint8Array | null;

/**
 * null if the packet is valid, otherwise exactly one of E-01..E-05.
 * Quality warnings (A-05) are a separate function.
 */
export function verifyPacket(p: Uint8Array, getCert: GetCert, rootPub: Uint8Array): ErrorCode | null {
  // 1. shape
  if (p.length !== PACKET_LEN || p[0] !== PACKET_VERSION || (p[1] !== TYPE_STATION && p[1] !== TYPE_BADGE)) {
    return "E-01";
  }
  // 2. certificate
  const deviceId = p.slice(2, 10);
  const c = getCert(deviceId);
  if (c === null) return "E-02";
  // 3. certificate checks, in SPEC order: all E-03 checks first, then all E-04 checks
  const certCode = verifyCert(c, rootPub);
  if (certCode === "E-03") return "E-03";
  const cert = parseCert(c);
  if (!equalBytes(cert.deviceId, deviceId)) return "E-03";
  if (certCode === "E-04" || cert.deviceType !== p[1]) return "E-04";
  // 4. device signature
  const body = p.slice(0, PACKET_BODY_LEN);
  if (!verifySignature(cert.devicePub, concatBytes(CTX_PACKET, body), p.slice(PACKET_BODY_LEN))) return "E-05";
  // 5. aligned interval start
  if (view(p).getUint32(14, true) % cert.intervalS !== 0) return "E-01";
  return null;
}
