// SPDX-License-Identifier: AGPL-3.0-or-later
import { bytesToHex, concatBytes, equalBytes, hexToBytes } from "../../core/bytes";
import { parseCert } from "../../core/cert";
import { verifySignature } from "../../core/ed25519";
import { CTX_PACKET, PACKET_BODY_LEN, PACKET_VERSION, parsePacket, TYPE_BADGE } from "../../core/packet";
import { SEALED_LEN, openSealed } from "../../core/seal";

export interface SoundPreview {
  badgeId: string;
  time: number;
  dbfs: number;
  profile: number;
  clipped: boolean;
}

export function soundIsFresh(time: number, now: number): boolean {
  return time >= now - 15 && time <= now + 3;
}

/** The caller supplies the root-checked certificate of this pairing. A malformed preview cannot interrupt inbox sync. */
export function openSoundPreview(hex: string, walletKey: Uint8Array, certRaw: Uint8Array, badgeId: string, now: number): SoundPreview | undefined {
  if (typeof hex !== "string" || hex.length !== 2 * SEALED_LEN) return;
  try {
    const cert = parseCert(certRaw);
    if (cert.deviceType !== TYPE_BADGE || !cert.demo || !cert.uncalibrated || bytesToHex(cert.deviceId) !== badgeId) return;
    const frame = openSealed(hexToBytes(hex), walletKey);
    const f = parsePacket(frame);
    const [dbfs, profile, clipped] = f.values;
    if (f.version !== PACKET_VERSION || f.type !== 0x82 || !equalBytes(f.deviceId, cert.deviceId) ||
        !soundIsFresh(f.time, now) || f.time < cert.issuedAt || !Number.isFinite(dbfs) || dbfs < -300 || dbfs > 10 ||
        (profile !== 0 && profile !== 1) || (clipped !== 0 && clipped !== 1)) return;
    if (!verifySignature(cert.devicePub, concatBytes(CTX_PACKET, frame.subarray(0, PACKET_BODY_LEN)), f.signature)) return;
    return { badgeId, time: f.time, dbfs, profile, clipped: clipped === 1 };
  } catch {
    return;
  }
}

/** The demo badge's quiet, speech and shout comparisons. Outside them, report a range, without extrapolating. */
export function phoneEstimate(raw: number, t: (key: string) => string): string {
  if (raw < -42) return t("today.sound.low");
  if (raw > -7) return t("today.sound.high");
  const estimate = raw <= -18 ? 35 + (raw + 42) * 25 / 24 : 60 + (raw + 18) * 20 / 11;
  return `≈ ${Math.round(estimate)} dB`;
}
