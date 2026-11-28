// SPDX-License-Identifier: AGPL-3.0-or-later
// D-02 device certificate, 130 bytes (SPEC §4.2), and the certificate half of K-02 (SPEC §5.3).
import { sha256 } from "@noble/hashes/sha256";
import { concatBytes, equalBytes, utf8ToBytes, view } from "./bytes";
import type { ErrorCode } from "./codes";
import { sign, verifySignature } from "./ed25519";

export const CERT_LEN = 130;
export const CERT_BODY_LEN = 66;
export const CERT_VERSION = 1;
export const CTX_CERT = utf8ToBytes("PSPRTCRT");

export const FLAG_DEMO = 1 << 0;
export const FLAG_OUTDOOR = 1 << 1; // station only
export const FLAG_UNCALIBRATED = 1 << 2; // badge only

/** (DEMO, time_scale, interval_s) combinations that are allowed; anything else is E-04. */
const ALLOWED_TIMING = new Set(["0,1,60", "1,60,10"]);

export interface Cert {
  certVersion: number;
  deviceType: number;
  flags: number;
  devicePub: Uint8Array;
  deviceId: Uint8Array;
  siteCode: string;
  issuedAt: number;
  intervalS: number;
  timeScale: number;
  calOffsetCdb: number;
  rootKeyId: Uint8Array;
  reserved: Uint8Array;
  rootSignature: Uint8Array;
  demo: boolean;
  outdoor: boolean;
  uncalibrated: boolean;
}

export interface CertFields {
  deviceType: number;
  flags: number;
  devicePub: Uint8Array;
  siteCode: string;
  issuedAt: number;
  intervalS: number;
  timeScale: number;
  calOffsetCdb: number;
  rootPub: Uint8Array;
}

/** First 8 bytes of SHA-256(root public key). */
export function rootKeyId(rootPub: Uint8Array): Uint8Array {
  return sha256(rootPub).slice(0, 8);
}

/** Bytes 0..65 of a certificate. */
export function certBody(f: CertFields): Uint8Array {
  if (f.devicePub.length !== 32 || f.rootPub.length !== 32) throw new Error("keys are 32 bytes");
  const site = utf8ToBytes(f.siteCode);
  if (site.length > 8 || /[^\x20-\x7e]/.test(f.siteCode)) throw new Error("site_code is at most 8 ASCII characters");
  const b = new Uint8Array(CERT_BODY_LEN);
  const d = view(b);
  d.setUint8(0, CERT_VERSION);
  d.setUint8(1, f.deviceType);
  d.setUint16(2, f.flags, true);
  b.set(f.devicePub, 4);
  b.set(site, 36); // zero padded
  d.setUint32(44, f.issuedAt, true);
  d.setUint16(48, f.intervalS, true);
  d.setUint16(50, f.timeScale, true);
  d.setInt16(52, f.calOffsetCdb, true);
  b.set(rootKeyId(f.rootPub), 54);
  // bytes 62..65 reserved, zero
  return b;
}

/** Full certificate: body plus the root signature over "PSPRTCRT" ‖ body. Provisioning and tests only. */
export function signCert(body: Uint8Array, rootSeed: Uint8Array): Uint8Array {
  if (body.length !== CERT_BODY_LEN) throw new Error("certificate body is 66 bytes");
  return concatBytes(body, sign(rootSeed, concatBytes(CTX_CERT, body)));
}

export function parseCert(c: Uint8Array): Cert {
  if (c.length !== CERT_LEN) throw new Error("certificate is 130 bytes");
  const d = view(c);
  const flags = d.getUint16(2, true);
  const devicePub = c.slice(4, 36);
  const siteRaw = c.slice(36, 44);
  const end = siteRaw.indexOf(0);
  return {
    certVersion: d.getUint8(0),
    deviceType: d.getUint8(1),
    flags,
    devicePub,
    deviceId: devicePub.slice(0, 8),
    siteCode: String.fromCharCode(...(end < 0 ? siteRaw : siteRaw.slice(0, end))),
    issuedAt: d.getUint32(44, true),
    intervalS: d.getUint16(48, true),
    timeScale: d.getUint16(50, true),
    calOffsetCdb: d.getInt16(52, true),
    rootKeyId: c.slice(54, 62),
    reserved: c.slice(62, 66),
    rootSignature: c.slice(66, 130),
    demo: (flags & FLAG_DEMO) !== 0,
    outdoor: (flags & FLAG_OUTDOOR) !== 0,
    uncalibrated: (flags & FLAG_UNCALIBRATED) !== 0,
  };
}

/**
 * Certificate checks of K-02 step 3 that do not need the packet: null, E-03 (not issued by this root)
 * or E-04 (timing combination not allowed). Same order and answers as the Python core.
 * D-07 (accepted): K-02 does not check reserved flag bits, OUTDOOR on a badge or UNCALIBRATED on a station.
 */
export function verifyCert(c: Uint8Array, rootPub: Uint8Array): ErrorCode | null {
  if (c.length !== CERT_LEN || c[0] !== CERT_VERSION) return "E-03";
  const cert = parseCert(c);
  if (!equalBytes(cert.rootKeyId, rootKeyId(rootPub))) return "E-03";
  if (!verifySignature(rootPub, concatBytes(CTX_CERT, c.slice(0, CERT_BODY_LEN)), cert.rootSignature)) return "E-03";
  if (!ALLOWED_TIMING.has(`${cert.demo ? 1 : 0},${cert.timeScale},${cert.intervalS}`)) return "E-04";
  return null;
}
