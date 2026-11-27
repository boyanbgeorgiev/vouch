// SPDX-License-Identifier: AGPL-3.0-or-later
// D-09 holder attestation (docs/spec-addendum-holder.md §3) and K-06 step j (§5): which person a badge was
// issued to. The bundle carries only the attestation and the salt; the doctor types the names from the
// patient's identity card and the commitment is recomputed here, so the name never travels.
import { sha256 } from "@noble/hashes/sha256";
import type { BundleResult, DayResult } from "./bundle";
import { sortCodes, statusOf } from "./bundle";
import { base64UrlToBytes, bytesToHex, concatBytes, equalBytes, hexToBytes, utf8ToBytes, view } from "./bytes";
import { rootKeyId } from "./cert";
import type { ErrorCode, ReasonCode } from "./codes";
import { sign, verifySignature } from "./ed25519";
import { TYPE_BADGE } from "./packet";

export const ATT_LEN = 130;
export const ATT_BODY_LEN = 66;
export const ATT_VERSION = 1;
export const ATT_TYPE_HOLDER = 1;
export const CTX_HOLDER = utf8ToBytes("PSPHOLD1");
export const CTX_COMMIT = utf8ToBytes("PSPHCOM1");
export const ATT_FLAG_DEMO = 1 << 0;
export const SALT_LEN = 16;
export const NAME_MAX = 120;
/** W-14: badge records from before the attestation, with the same 300 s slack as W-11 */
export const ISSUED_SLACK_S = 300;

const ISSUER = /^[A-Z0-9]{1,8}$/;

/** One D-04 `holders` entry: the attestation and the salt, both hex. Never the name. */
export interface BundleHolder {
  att: string;
  salt: string;
}

export interface Attestation {
  attVersion: number;
  attType: number;
  flags: number;
  badgeId: Uint8Array;
  holderCommit: Uint8Array;
  issuer: string;
  issuedAt: number;
  rootKeyId: Uint8Array;
  reserved: Uint8Array;
  rootSignature: Uint8Array;
  demo: boolean;
}

/** NFC, upper case, runs of tab/LF/CR/space/NBSP collapsed to one space, no space at the ends. Same as Python. */
export function normalizeName(name: string): string {
  return name.normalize("NFC").toUpperCase().normalize("NFC").replace(/[\t\n\r  ]+/g, " ").replace(/^ /, "").replace(/ $/, "");
}

/** UTF-8 of the normalised name; throws outside 1..120 bytes. */
export function nameBytes(name: string): Uint8Array {
  const raw = utf8ToBytes(normalizeName(name));
  if (raw.length < 1 || raw.length > NAME_MAX) throw new Error(`the name is 1..${NAME_MAX} bytes after normalisation`);
  return raw;
}

function commitOf(salt: Uint8Array, raw: Uint8Array): Uint8Array {
  const len = new Uint8Array(2);
  view(len).setUint16(0, raw.length, true);
  return sha256(concatBytes(CTX_COMMIT, salt, len, raw));
}

/** SHA-256("PSPHCOM1" ‖ salt ‖ u16 len(name) ‖ name), name normalised. */
export function holderCommit(salt: Uint8Array, name: string): Uint8Array {
  if (salt.length !== SALT_LEN) throw new Error("salt is 16 bytes");
  return commitOf(salt, nameBytes(name));
}

/** Bytes 0..65 of an attestation. Issuing tool and tests only. */
export function attBody(f: { flags: number; badgeId: Uint8Array; commit: Uint8Array; issuer: string; issuedAt: number; rootPub: Uint8Array }): Uint8Array {
  if (f.badgeId.length !== 8 || f.commit.length !== 32 || f.rootPub.length !== 32) throw new Error("badge_id 8 bytes, commit and root 32");
  if (!ISSUER.test(f.issuer)) throw new Error("issuer_code is 1..8 characters A-Z or 0-9");
  const b = new Uint8Array(ATT_BODY_LEN);
  const d = view(b);
  d.setUint8(0, ATT_VERSION);
  d.setUint8(1, ATT_TYPE_HOLDER);
  d.setUint16(2, f.flags, true);
  b.set(f.badgeId, 4);
  b.set(f.commit, 12);
  b.set(utf8ToBytes(f.issuer), 44); // zero padded
  d.setUint32(52, f.issuedAt, true);
  b.set(rootKeyId(f.rootPub), 56);
  // bytes 64..65 reserved, zero
  return b;
}

export function signAtt(body: Uint8Array, rootSeed: Uint8Array): Uint8Array {
  if (body.length !== ATT_BODY_LEN) throw new Error("attestation body is 66 bytes");
  return concatBytes(body, sign(rootSeed, concatBytes(CTX_HOLDER, body)));
}

export function parseAtt(a: Uint8Array): Attestation {
  if (a.length !== ATT_LEN) throw new Error("attestation is 130 bytes");
  const d = view(a);
  const flags = d.getUint16(2, true);
  const issuerRaw = a.slice(44, 52);
  const end = issuerRaw.indexOf(0);
  return {
    attVersion: d.getUint8(0),
    attType: d.getUint8(1),
    flags,
    badgeId: a.slice(4, 12),
    holderCommit: a.slice(12, 44),
    issuer: String.fromCharCode(...(end < 0 ? issuerRaw : issuerRaw.slice(0, end))),
    issuedAt: d.getUint32(52, true),
    rootKeyId: a.slice(56, 64),
    reserved: a.slice(64, 66),
    rootSignature: a.slice(66, 130),
    demo: (flags & ATT_FLAG_DEMO) !== 0,
  };
}

/** null when well formed and signed by this root, else E-14. Same order and answers as the Python core. */
export function verifyAtt(a: Uint8Array, rootPub: Uint8Array): ErrorCode | null {
  if (a.length !== ATT_LEN || a[0] !== ATT_VERSION || a[1] !== ATT_TYPE_HOLDER) return "E-14";
  const att = parseAtt(a);
  if ((att.flags & ~ATT_FLAG_DEMO) !== 0 || att.reserved.some((x) => x !== 0) || !ISSUER.test(att.issuer)) return "E-14";
  if (!equalBytes(att.rootKeyId, rootKeyId(rootPub))) return "E-14";
  if (!verifySignature(rootPub, concatBytes(CTX_HOLDER, a.slice(0, ATT_BODY_LEN)), att.rootSignature)) return "E-14";
  return null;
}

export interface HolderCard {
  att: Uint8Array;
  salt: Uint8Array;
  /** as printed on the card, already normalised by the issuing tool */
  name: string;
}

/** D-07 holder card: PSPH1.<att>.<salt>.<name UTF-8>, base64url. Only the format; see checkHolderCard. */
export function parseHolderCard(text: string): HolderCard | null {
  const m = /^PSPH1\.([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(text.trim());
  if (!m) return null;
  try {
    const att = base64UrlToBytes(m[1]!);
    const salt = base64UrlToBytes(m[2]!);
    const name = new TextDecoder("utf-8", { fatal: true }).decode(base64UrlToBytes(m[3]!));
    return att.length === ATT_LEN && salt.length === SALT_LEN && name.length > 0 ? { att, salt, name } : null;
  } catch {
    return null;
  }
}

/** The card is signed by this root, is for this badge and its name fits the commitment. */
export function checkHolderCard(card: HolderCard, rootPub: Uint8Array, badgeId: string): "bad_card" | "other_badge" | null {
  if (verifyAtt(card.att, rootPub) !== null) return "bad_card";
  const att = parseAtt(card.att);
  try {
    if (!equalBytes(holderCommit(card.salt, card.name), att.holderCommit)) return "bad_card";
  } catch {
    return "bad_card";
  }
  return bytesToHex(att.badgeId) === badgeId ? null : "other_badge";
}

export type HolderState = "confirmed" | "unconfirmed" | "mismatch" | "invalid" | "missing";

/** The holder of one badge in a day, after step j. */
export interface DayHolder {
  deviceId: string;
  state: HolderState;
  issuer: string;
  issuedAt: number | null;
}

function hexOrNull(s: unknown): Uint8Array | null {
  if (typeof s !== "string") return null;
  try {
    return hexToBytes(s);
  } catch {
    return null;
  }
}

/**
 * K-06 step j for every badge of every day. Without an attestation: W-15. A broken one: E-14 (red, that day only).
 * Badge records from before the attestation: W-14. Until the typed name fits the commitment: W-16; then I-03.
 * Runs on the page after the worker's K-06, so typing a name never repeats the signature checks.
 */
export function applyHolders(result: BundleResult, rootPub: Uint8Array, typedName: string | null): BundleResult {
  if (result.codes.length > 0) return result; // E-11 or E-03: the days are already red
  let typed: Uint8Array | null = null;
  try {
    typed = typedName ? nameBytes(typedName) : null;
  } catch {
    typed = null;
  }
  type Entry = { att: Uint8Array; salt: Uint8Array | null; ok: boolean } | "conflict";
  const entries = new Map<string, Entry>();
  for (const e of result.holders) {
    const att = hexOrNull(e?.att);
    if (!att || att.length !== ATT_LEN) continue;
    const id = bytesToHex(att.slice(4, 12));
    const prev = entries.get(id);
    if (prev) {
      if (prev === "conflict" || !equalBytes(prev.att, att)) entries.set(id, "conflict"); // at most one per badge
      continue;
    }
    const salt = hexOrNull(e.salt);
    entries.set(id, { att, salt: salt && salt.length === SALT_LEN ? salt : null, ok: verifyAtt(att, rootPub) === null });
  }

  const days = result.days.map((day): DayResult => {
    const add: ReasonCode[] = [];
    const holders: DayHolder[] = [];
    for (const dev of day.devices) {
      if (dev.type !== TYPE_BADGE) continue;
      const e = entries.get(dev.deviceId);
      const invalid = () => {
        add.push("E-14");
        holders.push({ deviceId: dev.deviceId, state: "invalid", issuer: "", issuedAt: null });
      };
      if (!e) {
        add.push("W-15");
        holders.push({ deviceId: dev.deviceId, state: "missing", issuer: "", issuedAt: null });
        continue;
      }
      if (e === "conflict" || !e.ok || !e.salt) {
        invalid();
        continue;
      }
      const att = parseAtt(e.att);
      if (att.demo !== dev.demo) {
        invalid();
        continue;
      }
      if (dev.firstTime < att.issuedAt - ISSUED_SLACK_S) add.push("W-14");
      const state: HolderState = typed === null ? "unconfirmed" : equalBytes(commitOf(e.salt, typed), att.holderCommit) ? "confirmed" : "mismatch";
      add.push(state === "confirmed" ? "I-03" : "W-16");
      holders.push({ deviceId: dev.deviceId, state, issuer: att.issuer, issuedAt: att.issuedAt });
    }
    if (holders.length === 0) return day;
    const codes = sortCodes([...day.codes, ...add]);
    return { ...day, codes, status: statusOf(codes), holders };
  });
  return { ...result, days };
}
