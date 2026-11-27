// SPDX-License-Identifier: AGPL-3.0-or-later
// D-04 share bundle (SPEC §4.4) and K-06 verification of a decrypted bundle (SPEC §5.7, steps 1-4).
// Step 0 (fetch and decrypt the D-05 share) lives in share.ts. One bad day never colours the others.
import { base64UrlToBytes, bytesToHex, equalBytes, hexToBytes, view } from "./bytes";
import { parseCert } from "./cert";
import { ERROR_CODES, INFO_CODES, type ErrorCode, type ReasonCode, WARNING_CODES, type WarningCode } from "./codes";
import type { BundleHolder, DayHolder } from "./holder";
import { dayOrder, mth, verifyInclusion } from "./merkle";
import { PACKET_LEN } from "./packet";
import { dayQuality } from "./quality";
import { type DaySummary, summarizeDay } from "./summary";
import { OID_SHA256, parseTimeStampResp, type TimestampInfo } from "./tsa";
import { verifyPacket } from "./verify";

export const BUNDLE_FMT = "pasport.bundle.v1";

export interface Declaration {
  workload?: string;
  clothing?: string;
  acclimatized?: boolean;
  site_code?: string;
}

export interface BundleTsaToken {
  tsa: string;
  /** base64url DER TimeStampResp */
  tsr: string;
}

export interface BundleProof {
  i: number;
  path: string[];
}

export interface BundleDay {
  day_id: string;
  label: string;
  t_start: number;
  t_end: number;
  decl?: Declaration | null;
  leaf_count: number;
  root: string;
  tsa: BundleTsaToken[];
  packets: string[];
  proofs: BundleProof[] | null;
}

export interface Bundle {
  fmt: string;
  created: number;
  root_pub: string;
  certs: string[];
  days: BundleDay[];
  note?: string;
  /** D-09 holder attestations, at most one per badge (SPEC v1.1); optional, old bundles still verify */
  holders?: BundleHolder[];
}

/** Where the TSA signature and chain were verified: in the browser (F-28), only by the relay (W-10), or not at all. */
export type TsaSignatureCheck = "browser" | "server" | "failed";

export interface DayFacts {
  day: BundleDay;
  /** packets of the day that passed K-02, as bytes */
  validPackets: Uint8Array[];
  /** certificate bytes by device_id hex */
  certs: ReadonlyMap<string, Uint8Array>;
}

export interface VerifyBundleOptions {
  /** the embedded root (root_pub.ts); never the bundle's own root_pub */
  rootPub: Uint8Array;
  /** signature and chain of one token whose imprint already matched the day root */
  checkTsaSignature: (token: { tsa: string; der: Uint8Array }, root: Uint8Array) => Promise<TsaSignatureCheck>;
  /** A-05 quality warnings of one day (W-02, W-04..W-09, W-11, W-13); default dayQuality, tests replace it */
  quality?: (facts: DayFacts) => WarningCode[];
  /** token reader; tests replace it */
  parseToken?: (der: Uint8Array) => TimestampInfo;
  /** called after each day, for the progress bar (N-05) */
  onProgress?: (done: number, total: number) => void;
}

export type DayStatus = "green" | "yellow" | "red";

export interface DayResult {
  dayId: string;
  label: string;
  tStart: number;
  tEnd: number;
  status: DayStatus;
  /** sorted E, W, I codes; I-01 is always present */
  codes: ReasonCode[];
  /** index into day.packets and its K-02 code */
  packetErrors: { index: number; code: ErrorCode }[];
  packetCount: number;
  leafCount: number;
  /** a part of the day with inclusion proofs (F-22) */
  partial: boolean;
  /** earliest genTime of the tokens that match the root, unix seconds */
  genTime: number | null;
  tsaNames: string[];
  /** the worker's declaration, shown with the label "declared"; it is not signed */
  declared: Declaration | null;
  /** A-09 over the packets that passed K-02; null when the day could not be read at all */
  summary: DaySummary | null;
  /** devices whose packets are in the day */
  devices: DayDevice[];
  /** packets that passed K-02 */
  validCount: number;
  /** step j, filled by applyHolders (holder.ts); empty straight out of verifyBundle */
  holders: DayHolder[];
}

export interface DayDevice {
  deviceId: string;
  type: number;
  siteCode: string;
  demo: boolean;
  uncalibrated: boolean;
  /** earliest `time` among the device's valid packets in the day (W-14) */
  firstTime: number;
}

export interface BundleResult {
  /** bundle-wide codes: E-11 (unreadable) or E-03 (other root) */
  codes: ErrorCode[];
  /** any certificate in the bundle has DEMO: show the W-01 banner */
  demo: boolean;
  created: number | null;
  note: string;
  days: DayResult[];
  /** the bundle's holder entries, checked by applyHolders */
  holders: BundleHolder[];
}

const ORDER: readonly ReasonCode[] = [...ERROR_CODES, ...WARNING_CODES, ...INFO_CODES];

export function sortCodes(codes: Iterable<ReasonCode>): ReasonCode[] {
  return [...new Set(codes)].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}

export function statusOf(codes: ReadonlyArray<ReasonCode>): DayStatus {
  if (codes.some((c) => c.startsWith("E"))) return "red";
  if (codes.some((c) => c.startsWith("W") && c !== "W-01")) return "yellow";
  return "green";
}

function hexOrNull(s: unknown): Uint8Array | null {
  if (typeof s !== "string") return null;
  try {
    return hexToBytes(s);
  } catch {
    return null;
  }
}

function isDay(d: unknown): d is BundleDay {
  const x = d as BundleDay;
  return (
    typeof x === "object" && x !== null &&
    typeof x.day_id === "string" && Number.isInteger(x.t_start) && Number.isInteger(x.t_end) &&
    Number.isInteger(x.leaf_count) && typeof x.root === "string" &&
    Array.isArray(x.packets) && Array.isArray(x.tsa) && (x.proofs === null || Array.isArray(x.proofs))
  );
}

function unreadable(): BundleResult {
  return { codes: ["E-11"], demo: false, created: null, note: "", days: [], holders: [] };
}

function dayShell(day: BundleDay): Omit<DayResult, "status" | "codes"> {
  return {
    dayId: day.day_id,
    label: typeof day.label === "string" ? day.label : "",
    tStart: day.t_start,
    tEnd: day.t_end,
    packetErrors: [],
    packetCount: day.packets.length,
    leafCount: day.leaf_count,
    partial: day.proofs !== null,
    genTime: null,
    tsaNames: [],
    declared: day.decl && typeof day.decl === "object" ? day.decl : null,
    summary: null,
    devices: [],
    validCount: 0,
    holders: [],
  };
}

/** K-06 steps 1-4 on the decrypted bundle JSON. */
export async function verifyBundle(json: string, opts: VerifyBundleOptions): Promise<BundleResult> {
  // 1. JSON and format
  let bundle: Bundle;
  try {
    bundle = JSON.parse(json) as Bundle;
  } catch {
    return unreadable();
  }
  if (typeof bundle !== "object" || bundle === null || bundle.fmt !== BUNDLE_FMT) return unreadable();
  if (!Array.isArray(bundle.days) || !bundle.days.every(isDay) || !Array.isArray(bundle.certs)) return unreadable();
  const note = typeof bundle.note === "string" ? bundle.note.slice(0, 280) : "";
  const created = Number.isInteger(bundle.created) ? bundle.created : null;

  // 3. certificate table (K-02 checks each certificate again for every packet)
  const certs = new Map<string, Uint8Array>();
  for (const c of bundle.certs) {
    const bytes = hexOrNull(c);
    if (bytes && bytes.length === 130) certs.set(bytesToHex(parseCert(bytes).deviceId), bytes);
  }
  const demo = [...certs.values()].some((c) => parseCert(c).demo);

  // 2. the bundle's root_pub must be the embedded root, otherwise E-03 for everything
  const bundleRoot = hexOrNull(bundle.root_pub);
  if (!bundleRoot || !equalBytes(bundleRoot, opts.rootPub)) {
    return {
      codes: ["E-03"],
      demo,
      created,
      note,
      days: bundle.days.map((d) => ({ ...dayShell(d), status: "red", codes: ["E-03", "I-01"] })),
      holders: [],
    };
  }

  const days: DayResult[] = [];
  for (const day of bundle.days) {
    days.push(await verifyDay(day, certs, opts));
    opts.onProgress?.(days.length, bundle.days.length);
  }
  const holders = Array.isArray(bundle.holders)
    ? bundle.holders.filter((x) => typeof x?.att === "string" && typeof x?.salt === "string").slice(0, 16).map((x) => ({ att: x.att, salt: x.salt }))
    : [];
  return { codes: [], demo, created, note, days, holders };
}

async function verifyDay(day: BundleDay, certs: ReadonlyMap<string, Uint8Array>, opts: VerifyBundleOptions): Promise<DayResult> {
  const result = dayShell(day);
  const codes: ReasonCode[] = ["I-01"];
  if (result.declared) codes.push("I-02");
  const getCert = (id: Uint8Array) => certs.get(bytesToHex(id)) ?? null;

  // a. K-02 for every packet; b. inside the day; c. one (device_id, counter) with different bytes
  const raw: Uint8Array[] = [];
  const valid: Uint8Array[] = [];
  const seen = new Map<string, Uint8Array>();
  day.packets.forEach((hex, index) => {
    const p = hexOrNull(hex) ?? new Uint8Array(0);
    raw.push(p);
    const code = verifyPacket(p, getCert, opts.rootPub);
    if (code) {
      result.packetErrors.push({ index, code });
      codes.push(code);
      return;
    }
    const time = view(p).getUint32(14, true);
    if (time < day.t_start || time >= day.t_end) {
      result.packetErrors.push({ index, code: "E-13" });
      codes.push("E-13");
    }
    const key = bytesToHex(p.slice(2, 14)); // device_id ‖ counter
    const other = seen.get(key);
    if (other && !equalBytes(other, p)) codes.push("E-09");
    seen.set(key, p);
    valid.push(p);
    if (parseCert(getCert(p.slice(2, 10))!).demo) codes.push("W-01");
  });

  // d. the Merkle root over the bytes as given
  const root = hexOrNull(day.root);
  let rootOk = root !== null && root.length === 32;
  if (rootOk && day.proofs === null) {
    rootOk = raw.length === day.leaf_count && raw.every((p) => p.length === PACKET_LEN) && equalBytes(mth(dayOrder(raw)), root!);
  } else if (rootOk && day.proofs !== null) {
    const proofs = day.proofs;
    rootOk =
      proofs.length === raw.length &&
      proofs.every((pr, k) => {
        const path = Array.isArray(pr?.path) ? pr.path.map(hexOrNull) : [null];
        return (
          Number.isInteger(pr.i) && path.every((x) => x !== null && x.length === 32) &&
          verifyInclusion(pr.i, day.leaf_count, raw[k]!, path as Uint8Array[], root!)
        );
      });
  }
  if (!rootOk) codes.push("E-06");

  // e. timestamp tokens: imprint, then signature and chain
  const parse = opts.parseToken ?? parseTimeStampResp;
  const genTimes: number[] = [];
  if (day.tsa.length === 0) codes.push("W-03");
  for (const token of day.tsa) {
    let info: TimestampInfo;
    let der: Uint8Array;
    try {
      der = base64UrlToBytes(token.tsr);
      info = parse(der);
    } catch {
      codes.push("E-08");
      continue;
    }
    if (info.hashAlgorithm !== OID_SHA256 || root === null || !equalBytes(info.imprint, root)) {
      codes.push("E-07");
      continue;
    }
    const check = await opts.checkTsaSignature({ tsa: String(token.tsa), der }, root);
    if (check === "failed") {
      codes.push("E-08");
      continue;
    }
    if (check === "server") codes.push("W-10");
    genTimes.push(info.genTime);
    result.tsaNames.push(String(token.tsa));
  }

  // f. no record after the timestamp; a late timestamp is a warning
  if (genTimes.length > 0) {
    const genTime = Math.min(...genTimes);
    result.genTime = genTime;
    const maxTime = Math.max(...valid.map((p) => view(p).getUint32(14, true)));
    if (valid.length > 0 && maxTime > genTime + 120) codes.push("E-10");
    if (genTime - day.t_end > 172800) codes.push("W-12");
  }

  // g. quality (A-05), and the A-09 summary for the card
  const facts: DayFacts = { day, validPackets: valid, certs };
  codes.push(...(opts.quality ?? dayQuality)(facts));
  result.summary = summarizeDay(facts);
  result.validCount = valid.length;
  const firstTime = new Map<string, number>();
  for (const p of valid) {
    const id = bytesToHex(p.slice(2, 10));
    const t = view(p).getUint32(14, true);
    firstTime.set(id, Math.min(t, firstTime.get(id) ?? t));
  }
  result.devices = [...firstTime.keys()].sort().map((id) => {
    const c = parseCert(certs.get(id)!);
    return { deviceId: id, type: c.deviceType, siteCode: c.siteCode, demo: c.demo, uncalibrated: c.uncalibrated, firstTime: firstTime.get(id)! };
  });

  // i. status
  const sorted = sortCodes(codes);
  return { ...result, status: statusOf(sorted), codes: sorted };
}
