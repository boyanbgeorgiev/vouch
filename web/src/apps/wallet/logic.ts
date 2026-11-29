// SPDX-License-Identifier: AGPL-3.0-or-later
// Wallet logic without any UI (SPEC §2.4, §9.3): pairing, sync, shifts, closing a day (K-03, K-04),
// sharing (D-04, D-05) and the numbers of the "Today" screen. Storage and network are passed in.
import type { Api } from "../../api";
import { ApiError } from "../../api";
import { BUNDLE_FMT, type Bundle, type BundleDay, type DayFacts } from "../../core/bundle";
import { base64UrlToBytes, bytesToHex, equalBytes, hexToBytes } from "../../core/bytes";
import { parseCert, verifyCert } from "../../core/cert";
import { type BundleHolder, checkHolderCard, parseAtt, parseHolderCard } from "../../core/holder";
import { dayOrder, mth, path } from "../../core/merkle";
import { estimateDbA, exposure, type NoiseBand, noiseBand } from "../../core/noise";
import { packetHash, parsePacket, TYPE_BADGE, TYPE_STATION } from "../../core/packet";
import { openSealed, walletPublicKey } from "../../core/seal";
import { newShareKey, sealShare, shareUrl } from "../../core/share";
import { summarizeDay } from "../../core/summary";
import { parseTimeStampResp } from "../../core/tsa";
import { verifyPacket } from "../../core/verify";
import { type HeatState, teamStatus, type TeamStatus, w5, wbgt } from "../../core/wbgt";
import { openSoundPreview, type SoundPreview } from "./soundPreview";
import type { CertRow, DayRow, Decl, PacketRow, ShareRow, Store } from "./store";

export interface Deps {
  store: Store;
  api: Api;
  /** the embedded root (root_pub.ts) */
  rootPub: Uint8Array;
  /** unix seconds */
  now: () => number;
  random?: (n: number) => Uint8Array;
}

/** A failure the screen explains with the i18n key `wallet.error.<reason>`. */
export class WalletError extends Error {
  constructor(public reason: string) {
    super(reason);
  }
}

const HEX16 = /^[0-9a-f]{16}$/;
const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{12}$/;

/** Crockford Base32 as typed by a person: no dashes or spaces, upper case, O→0, I and L→1. */
export function normalizeClaim(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** D-07 badge sticker: PSPB1.<device_id hex16>.<claim_code>. */
export function parseBadgeSticker(text: string): { deviceId: string; claimCode: string } | null {
  const m = /^PSPB1\.([0-9a-fA-F]{16})\.([0-9A-Za-z-]{12,14})$/.exec(text.trim());
  if (!m) return null;
  const claimCode = normalizeClaim(m[2]!);
  return CROCKFORD.test(claimCode) ? { deviceId: m[1]!.toLowerCase(), claimCode } : null;
}

/** D-07 station sticker: PSPS1.<device_id hex16>.<site_code>. */
export function parseStationSticker(text: string): { stationId: string; siteCode: string } | null {
  const m = /^PSPS1\.([0-9a-fA-F]{16})\.([\x21-\x7e]{0,8})$/.exec(text.trim());
  return m ? { stationId: m[1]!.toLowerCase(), siteCode: m[2]! } : null;
}

function random(deps: Deps, n: number): Uint8Array {
  if (deps.random) return deps.random(n);
  return crypto.getRandomValues(new Uint8Array(n));
}

/** The device's certificate, checked against the embedded root, from the cache or the registry. */
export async function ensureCert(deps: Deps, deviceId: string, type: number, refresh = false): Promise<CertRow> {
  if (!HEX16.test(deviceId)) throw new WalletError("bad_device");
  if (!refresh) {
    const cached = await deps.store.getCert(deviceId);
    if (cached && cached.type === type) return cached;
  }
  let raw: Uint8Array;
  try {
    raw = await deps.api.cert(deviceId);
  } catch (e) {
    const cached = await deps.store.getCert(deviceId);
    if (cached && cached.type === type && !(e instanceof ApiError && e.status === 404)) return cached; // offline
    throw new WalletError(e instanceof ApiError && e.status === 404 ? "unknown_device" : "network");
  }
  if (verifyCert(raw, deps.rootPub) !== null) throw new WalletError("untrusted_device");
  const c = parseCert(raw);
  if (bytesToHex(c.deviceId) !== deviceId) throw new WalletError("untrusted_device");
  if (c.deviceType !== type) throw new WalletError(type === TYPE_BADGE ? "not_a_badge" : "not_a_station");
  const row: CertRow = { device_id: deviceId, raw, type: c.deviceType, site_code: c.siteCode, demo: c.demo, interval_s: c.intervalS, time_scale: c.timeScale };
  await deps.store.putCert(row);
  return row;
}

/** F-16: pair with the badge on the sticker. The X25519 key lets the badge seal packets for this phone (F-09). */
export async function pairBadge(deps: Deps, deviceId: string, claimCode: string): Promise<void> {
  const code = normalizeClaim(claimCode);
  if (!CROCKFORD.test(code)) throw new WalletError("bad_code");
  await ensureCert(deps, deviceId, TYPE_BADGE, true);
  const sk = random(deps, 32);
  const pub = walletPublicKey(sk);
  let res: { inbox_id: string; inbox_token: string };
  try {
    res = await deps.api.pair(deviceId, code, pub);
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) throw new WalletError("wrong_code");
    if (e instanceof ApiError && e.status === 429) throw new WalletError("too_many");
    throw new WalletError("network");
  }
  await deps.store.setPairing({ device_id: deviceId, inbox_id: res.inbox_id, inbox_token: res.inbox_token, after_seq: 0, x25519_sk: sk, x25519_pub: pub });
}

export async function unpair(deps: Deps): Promise<void> {
  const p = await deps.store.getPairing();
  if (!p) return;
  try {
    await deps.api.unpair(p.inbox_id, p.inbox_token);
  } catch {
    /* the inbox expires on its own after 72 h */
  }
  await deps.store.setPairing(null);
}

/** A holder card (D-09) as kept in the `settings` store under "holders", by badge id. The name stays on the phone. */
export interface HolderRow {
  att: string;
  salt: string;
  name: string;
  issuer: string;
  issued_at: number;
}

const HOLDERS = "holders";

export async function holders(deps: Deps): Promise<Record<string, HolderRow>> {
  return (await deps.store.getSetting<Record<string, HolderRow>>(HOLDERS)) ?? {};
}

/** The paired badge's holder card, scanned or pasted: signed by the root, for this badge, name fits (H-F-04). */
export async function addHolderCard(deps: Deps, text: string): Promise<HolderRow> {
  const card = parseHolderCard(text);
  if (!card) throw new WalletError("not_holder_card");
  const pairing = await deps.store.getPairing();
  if (!pairing) throw new WalletError("not_ready");
  const problem = checkHolderCard(card, deps.rootPub, pairing.device_id);
  if (problem) throw new WalletError(`holder_${problem}`);
  const att = parseAtt(card.att);
  const cert = await ensureCert(deps, pairing.device_id, TYPE_BADGE);
  if (cert.demo !== att.demo) throw new WalletError("holder_bad_card");
  const row: HolderRow = { att: bytesToHex(card.att), salt: bytesToHex(card.salt), name: card.name, issuer: att.issuer, issued_at: att.issuedAt };
  await deps.store.setSetting(HOLDERS, { ...(await holders(deps)), [pairing.device_id]: row });
  return row;
}

const cursorKey = (stationId: string) => `cursor:${stationId}`;

/** F-18: the shift starts at the station on the sticker. The declaration is the worker's own and is not signed. */
export async function startShift(deps: Deps, stationId: string, decl: Decl): Promise<void> {
  const cert = await ensureCert(deps, stationId, TYPE_STATION, true);
  const tStart = Math.floor(deps.now() / 60) * 60;
  let after = 0;
  try {
    const latest = await deps.api.stationLatest(stationId);
    // a little before the newest packet, so that the records of the current minute are included
    after = Math.max(0, parsePacket(hexToBytes(latest.packet)).counter - Math.ceil(120 / cert.interval_s) - 1);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw new WalletError("network");
  }
  await deps.store.setSetting(cursorKey(stationId), after);
  await deps.store.setShift({ station_id: stationId, site_code: cert.site_code, t_start: tStart, decl, after_counter: after });
}

/** F-18: ends the shift. The day is "closing" until t_end + 2 · interval_s has passed and one more sync ran (K-03). */
export async function endShift(deps: Deps, label: string): Promise<DayRow> {
  const shift = await deps.store.getShift();
  const pairing = await deps.store.getPairing();
  if (!shift) throw new WalletError("no_shift");
  // D-07 (accepted): K-03 aligns t_end DOWN to the minute, so the last partial minute of a shift is outside the day.
  let tEnd = Math.floor(deps.now() / 60) * 60;
  if (tEnd <= shift.t_start) tEnd = shift.t_start + 60;
  const day: DayRow = {
    day_id: `d-${shift.t_start}-${bytesToHex(random(deps, 2))}`,
    label,
    t_start: shift.t_start,
    t_end: tEnd,
    decl: { ...shift.decl, site_code: shift.site_code },
    station_id: shift.station_id,
    badge_id: pairing?.device_id ?? "",
    leaf_count: 0,
    root: "",
    tsa: [],
    status: "closing",
    summary: null,
    leaves: [],
  };
  await deps.store.putDay(day);
  await deps.store.setShift(null);
  return day;
}

export interface SyncReport {
  sound?: SoundPreview;
  accepted: number;
  /** items that failed K-02 or were not from the paired devices; only counted, never stored */
  invalid: number;
  closed: string[];
  online: boolean;
}

function row(p: Uint8Array, src: "relay" | "site", now: number): PacketRow {
  const f = parsePacket(p);
  return { hash: bytesToHex(packetHash(p)), raw: p, device_id: bytesToHex(f.deviceId), type: f.type, counter: f.counter, time: f.time, src, received_at: now };
}

async function pullInbox(deps: Deps, report: SyncReport): Promise<void> {
  const pairing = await deps.store.getPairing();
  if (!pairing) return;
  const cert = await ensureCert(deps, pairing.device_id, TYPE_BADGE);
  const res = await deps.api.inbox(pairing.inbox_id, pairing.inbox_token, pairing.after_seq);
  if (res.sound && pairing.x25519_sk) {
    report.sound = openSoundPreview(res.sound, pairing.x25519_sk, cert.raw, pairing.device_id, deps.now());
  }
  if (res.items.length === 0) return;
  const rows: PacketRow[] = [];
  for (const item of res.items) {
    let p: Uint8Array;
    try {
      p = hexToBytes(item.data);
      if (item.sealed) {
        if (!pairing.x25519_sk) throw new Error("no key");
        p = openSealed(p, pairing.x25519_sk);
      }
    } catch {
      report.invalid++;
      continue;
    }
    const ok = verifyPacket(p, (id) => (bytesToHex(id) === pairing.device_id ? cert.raw : null), deps.rootPub) === null && p[1] === TYPE_BADGE;
    if (ok) rows.push(row(p, "relay", deps.now()));
    else report.invalid++;
  }
  await deps.store.putPackets(rows);
  await deps.store.setPairing({ ...pairing, after_seq: res.next_after });
  report.accepted += rows.length;
  // only after the local transaction is done (§9.3): the relay deletes what is acknowledged
  await deps.api.ack(pairing.inbox_id, pairing.inbox_token, res.next_after);
}

async function pullStation(deps: Deps, stationId: string, report: SyncReport): Promise<void> {
  const cert = await ensureCert(deps, stationId, TYPE_STATION);
  let after = (await deps.store.getSetting<number>(cursorKey(stationId))) ?? 0;
  for (let page = 0; page < 20; page++) {
    const res = await deps.api.stationPackets(stationId, after);
    const rows: PacketRow[] = [];
    for (const hex of res.packets) {
      let p: Uint8Array;
      try {
        p = hexToBytes(hex);
      } catch {
        report.invalid++;
        continue;
      }
      const ok = verifyPacket(p, (id) => (bytesToHex(id) === stationId ? cert.raw : null), deps.rootPub) === null && p[1] === TYPE_STATION;
      if (ok) rows.push(row(p, "site", deps.now()));
      else report.invalid++;
    }
    await deps.store.putPackets(rows);
    report.accepted += rows.length;
    after = res.next_after;
    await deps.store.setSetting(cursorKey(stationId), after);
    if (res.packets.length < 500) break;
  }
  const shift = await deps.store.getShift();
  if (shift && shift.station_id === stationId) await deps.store.setShift({ ...shift, after_counter: after });
}

/** One round of §9.3: inbox, ack, the station's public feed, then any day that is ready to close. */
export async function syncOnce(deps: Deps): Promise<SyncReport> {
  const report: SyncReport = { accepted: 0, invalid: 0, closed: [], online: true };
  const days = await deps.store.days();
  const closing = days.filter((d) => d.status === "closing");
  const shift = await deps.store.getShift();
  const stations = new Set<string>([...(shift ? [shift.station_id] : []), ...closing.map((d) => d.station_id)]);
  try {
    await pullInbox(deps, report);
    for (const id of stations) {
      try {
        await pullStation(deps, id, report);
      } catch (e) {
        // after a bankruptcy the site no longer knows the station (R-07); what is stored stays
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 503))) throw e;
      }
    }
  } catch (e) {
    if (e instanceof WalletError && e.reason !== "network") throw e;
    report.online = false;
    return report; // a day is never closed without the last pull
  }
  for (const day of closing) {
    const interval = Math.max((await deps.store.getCert(day.station_id))?.interval_s ?? 60, (await deps.store.getCert(day.badge_id))?.interval_s ?? 0);
    if (deps.now() >= day.t_end + 2 * interval) {
      await finalizeDay(deps, day);
      report.closed.push(day.day_id);
    }
  }
  return report;
}

async function dayPackets(deps: Deps, day: DayRow): Promise<PacketRow[]> {
  const inDay = (p: PacketRow) => p.time >= day.t_start && p.time < day.t_end;
  const badge = day.badge_id ? (await deps.store.packetsOf(day.badge_id)).filter(inDay) : [];
  const station = (await deps.store.packetsOf(day.station_id)).filter(inDay);
  return [...station, ...badge];
}

async function certMap(deps: Deps, rows: PacketRow[]): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const id of new Set(rows.map((r) => r.device_id))) {
    const c = await deps.store.getCert(id);
    if (c) out.set(id, c.raw);
  }
  return out;
}

function asBundleDay(day: DayRow, packets: string[], proofs: BundleDay["proofs"] = null): BundleDay {
  return {
    day_id: day.day_id,
    label: day.label,
    t_start: day.t_start,
    t_end: day.t_end,
    decl: day.decl,
    leaf_count: day.leaf_count,
    root: day.root,
    tsa: day.tsa.map(({ tsa, tsr }) => ({ tsa, tsr })),
    packets,
    proofs,
  };
}

async function stamp(deps: Deps, rootHex: string): Promise<DayRow["tsa"]> {
  try {
    const res = await deps.api.tsa(rootHex);
    const root = hexToBytes(rootHex);
    // keep only tokens that really are for this root; the full check is K-06 at verification
    return res.tokens.filter((t) => {
      try {
        return equalBytes(parseTimeStampResp(base64UrlToBytes(t.tsr)).imprint, root);
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

/** F-19: freezes the leaves, computes the Merkle root (RFC 6962) and asks for an RFC 3161 timestamp of it. */
export async function finalizeDay(deps: Deps, day: DayRow): Promise<DayRow> {
  const rows = await dayPackets(deps, day);
  const ordered = dayOrder(rows.map((r) => r.raw));
  const sealed: DayRow = { ...day, leaves: ordered.map((p) => bytesToHex(packetHash(p))), leaf_count: ordered.length, root: bytesToHex(mth(ordered)) };
  const facts: DayFacts = { day: asBundleDay(sealed, []), validPackets: ordered, certs: await certMap(deps, rows) };
  sealed.summary = summarizeDay(facts);
  sealed.tsa = ordered.length > 0 ? await stamp(deps, sealed.root) : [];
  sealed.status = sealed.tsa.length > 0 ? "sealed" : "sealed_no_tsa";
  await deps.store.putDay(sealed);
  return sealed;
}

/** The "Try again" button of a day without a timestamp (K-04 step 6). The root does not change. */
export async function retryTimestamp(deps: Deps, dayId: string): Promise<DayRow | undefined> {
  const day = (await deps.store.days()).find((d) => d.day_id === dayId);
  if (!day || day.status !== "sealed_no_tsa" || day.leaf_count === 0) return day;
  const tsa = await stamp(deps, day.root);
  if (tsa.length === 0) return day;
  const sealed: DayRow = { ...day, tsa, status: "sealed" };
  await deps.store.putDay(sealed);
  return sealed;
}

export type Streams = "both" | "noise" | "heat";

/** D-04 for the chosen days. One stream only (F-22) carries an inclusion proof for every packet. */
export async function buildBundle(deps: Deps, dayIds: string[], streams: Streams = "both"): Promise<string> {
  const all = await deps.store.days();
  const days: BundleDay[] = [];
  const certs = new Map<string, Uint8Array>();
  const badges = new Set<string>();
  for (const id of dayIds) {
    const day = all.find((d) => d.day_id === id);
    if (!day || day.status === "closing") throw new WalletError("day_not_closed");
    const rows = await deps.store.packetsByHash(day.leaves);
    if (rows.length !== day.leaves.length) throw new WalletError("day_incomplete");
    const leaves = rows.map((r) => r.raw);
    let chosen = rows.map((_, i) => i);
    if (streams !== "both") chosen = chosen.filter((i) => rows[i]!.type === (streams === "noise" ? TYPE_BADGE : TYPE_STATION));
    const shared = chosen.map((i) => rows[i]!);
    for (const [k, v] of await certMap(deps, shared)) certs.set(k, v);
    for (const r of shared) if (r.type === TYPE_BADGE) badges.add(r.device_id);
    days.push(
      asBundleDay(
        day,
        shared.map((r) => bytesToHex(r.raw)),
        streams === "both" ? null : chosen.map((i) => ({ i, path: path(i, leaves).map(bytesToHex) })),
      ),
    );
  }
  const bundle: Bundle = { fmt: BUNDLE_FMT, created: deps.now(), root_pub: bytesToHex(deps.rootPub), certs: [...certs.values()].map(bytesToHex), days, note: "" };
  // the attestation and the salt only: the doctor types the name from the identity card (SPEC v1.1)
  const held = await holders(deps);
  const list: BundleHolder[] = [...badges].sort().flatMap((id) => (held[id] ? [{ att: held[id].att, salt: held[id].salt }] : []));
  if (list.length > 0) bundle.holders = list;
  return JSON.stringify(bundle);
}

/** F-21: encrypts the bundle (D-05), uploads the ciphertext and keeps the link. The key stays after "#". */
export async function createShare(deps: Deps, dayIds: string[], streams: Streams, ttlDays: number, maxViews: number | undefined, origin: string): Promise<ShareRow> {
  const json = await buildBundle(deps, dayIds, streams);
  const key = deps.random ? deps.random(32) : newShareKey();
  const envelope = await sealShare(json, key);
  let res: { share_id: string; expires_at: number; delete_token: string };
  try {
    res = await deps.api.createShare(envelope, ttlDays, maxViews);
  } catch (e) {
    throw new WalletError(e instanceof ApiError && e.status === 413 ? "share_too_large" : "network");
  }
  const share: ShareRow = { share_id: res.share_id, url: shareUrl(origin, res.share_id, key), day_ids: dayIds, created: deps.now(), expires_at: res.expires_at, delete_token: res.delete_token };
  await deps.store.putShare(share);
  return share;
}

/** "Stop sharing": the relay deletes the ciphertext. */
export async function stopShare(deps: Deps, shareId: string): Promise<void> {
  const share = (await deps.store.shares()).find((s) => s.share_id === shareId);
  if (!share) return;
  try {
    await deps.api.deleteShare(share.share_id, share.delete_token);
  } catch (e) {
    if (!(e instanceof ApiError && (e.status === 403 || e.status === 404))) throw new WalletError("network");
  }
  await deps.store.deleteShare(shareId);
}

export interface TodayModel {
  paired: boolean;
  badgeId: string | null;
  demo: boolean;
  shift: { stationId: string; siteCode: string; tStart: number; decl: Decl } | null;
  /** null = no data yet: shown as "—", never as a good value */
  dosePercent: number | null;
  lex8h: number | null;
  band: NoiseBand | null;
  laeqNow: number | null;
  laeqBand: NoiseBand | null;
  heat: { wbgt: number | null; status: TeamStatus } | null;
  lastBadgeTime: number | null;
  lastStationTime: number | null;
  /** B-02: the badge's newest record is fresh but carries no sound level (uncalibrated DFR0034, or a broken microphone) */
  soundless: boolean;
  /** the badge's certificate says UNCALIBRATED (W-13) */
  uncalibrated: boolean;
  /** an UNCALIBRATED badge (firmware ≥ 0.3.5) signs A-weighted dBFS: its newest fresh level */
  levelDbfs: number | null;
  /** the levels and the dose are estimates from dBFS (estimateDbA): shown with "≈" */
  estimated: boolean;
}

const previousHeat = new Map<string, HeatState>();

/** F-17: dose since the start of the shift, the newest LAeq, and the heat status of the shift's station. */
export async function todayModel(deps: Deps, demoOffsetC = 0): Promise<TodayModel> {
  const now = deps.now();
  const pairing = await deps.store.getPairing();
  const shift = await deps.store.getShift();
  const m: TodayModel = {
    paired: !!pairing, badgeId: pairing?.device_id ?? null, demo: false,
    shift: shift ? { stationId: shift.station_id, siteCode: shift.site_code, tStart: shift.t_start, decl: shift.decl } : null,
    dosePercent: null, lex8h: null, band: null, laeqNow: null, laeqBand: null, heat: null, lastBadgeTime: null, lastStationTime: null,
    soundless: false, uncalibrated: false, levelDbfs: null, estimated: false,
  };
  if (pairing) {
    const cert = await deps.store.getCert(pairing.device_id);
    const rows = await deps.store.packetsOf(pairing.device_id);
    const last = rows[rows.length - 1];
    if (cert) {
      m.demo = cert.demo;
      m.uncalibrated = parseCert(cert.raw).uncalibrated;
    }
    if (cert && last) {
      m.lastBadgeTime = last.time;
      const v = parsePacket(last.raw).values;
      const fresh = now - last.time <= 3 * cert.interval_s;
      // A-06: without a calibration the badge signs dBFS; the levels and the dose are then estimates (≈)
      const level = (x: number) => (m.uncalibrated && !Number.isNaN(x) ? estimateDbA(x) : x);
      m.estimated = m.uncalibrated;
      if (fresh && v[2] > 0 && !Number.isNaN(v[0])) {
        if (m.uncalibrated) m.levelDbfs = v[0];
        m.laeqNow = level(v[0]);
        m.laeqBand = noiseBand(m.laeqNow);
      }
      // records arrive, signed, but without a level: say why there is no dose instead of a bare "no data"
      m.soundless = fresh && !(v[2] > 0 && !Number.isNaN(v[0]));
      if (shift) {
        const e = exposure(rows.filter((r) => r.time >= shift.t_start).map((r) => {
          const x = parsePacket(r.raw).values;
          return { laeq: level(x[0]), validS: x[2], timeScale: cert.time_scale };
        }));
        m.dosePercent = e.dosePercent;
        m.lex8h = e.lex8h;
        m.band = e.lex8h === null ? null : noiseBand(e.lex8h);
      }
    }
  }
  if (shift) {
    const cert = await deps.store.getCert(shift.station_id);
    const rows = (await deps.store.packetsOf(shift.station_id)).sort((a, b) => a.time - b.time);
    const last = rows[rows.length - 1];
    if (cert) {
      m.demo = m.demo || cert.demo;
      const outdoor = parseCert(cert.raw).outdoor;
      const series = rows.slice(-12).map((r) => {
        const v = parsePacket(r.raw).values;
        return wbgt(v[0], v[1], v[2], outdoor);
      });
      const mean = w5(series);
      const fresh = !!last && now - last.time <= 3 * cert.interval_s;
      const status = teamStatus({
        w5: Number.isNaN(mean) ? null : mean, workload: shift.decl.workload, clothing: shift.decl.clothing, acclimatized: shift.decl.acclimatized,
        demoOffsetC, now, timeScale: cert.time_scale, fresh, previous: previousHeat.get(shift.station_id) ?? null,
      });
      previousHeat.set(shift.station_id, status.state);
      m.heat = { wbgt: fresh && !Number.isNaN(mean) ? mean : null, status };
      m.lastStationTime = last?.time ?? null;
    }
  }
  return m;
}
