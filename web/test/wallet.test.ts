// SPDX-License-Identifier: AGPL-3.0-or-later
// S3.1: the wallet logic against an in-memory store and a fake backend that holds the KAT devices.
// The KAT day (P1, P2, B1) has the root of the real FreeTSA fixture, so closing a day is checked with a real token.
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import TSA from "./fixtures/freetsa_mth_P1_P2_B1.json";
import { ApiError, type Api } from "../src/api";
import { addHolderCard, buildBundle, createShare, endShift, normalizeClaim, pairBadge, parseBadgeSticker, parseStationSticker, retryTimestamp, startShift, stopShare, syncOnce, todayModel, WalletError, type Deps } from "../src/apps/wallet/logic";
import { memoryStore } from "../src/apps/wallet/store";
import { verifyBundle } from "../src/core/bundle";
import { bytesToHex, hexToBytes } from "../src/core/bytes";
import { certBody, signCert } from "../src/core/cert";
import { sealPacket, walletPublicKey } from "../src/core/seal";
import { phoneEstimate } from "../src/apps/wallet/soundPreview";
import { publicKey } from "../src/core/ed25519";
import { estimateDbA } from "../src/core/noise";
import { packetBody, signPacket } from "../src/core/packet";
import { openShare, parseShareFragment } from "../src/core/share";
import { verifyTokenSignature } from "../src/core/tsa";

const h = hexToBytes;
const T0 = V.times.t0;
const ROOT = h(V.keys.root_pub);
const STATION = V.keys.station_pub.slice(0, 16);
const BADGE = V.keys.badge_pub.slice(0, 16);
const CLAIM = "ABCDEFGHJKMN";
const DECL = { workload: "heavy", clothing: "work", acclimatized: true } as const;

function backend() {
  const state = {
    certs: new Map<string, string>([[STATION, V.certs.station.hex], [BADGE, V.certs.badge.hex]]),
    stationPackets: [V.packets.P1.hex, V.packets.P2.hex],
    inbox: [] as { seq: number; data: string; sealed: boolean }[],
    sound: undefined as string | undefined,
    acked: 0,
    recipient: "",
    shares: new Map<string, { blob: Uint8Array; token: string; ttl: number; views?: number }>(),
    tsaUp: true,
    offline: false,
  };
  const guard = () => {
    if (state.offline) throw new TypeError("network down");
  };
  const api = {
    cert: async (id: string) => {
      guard();
      const c = state.certs.get(id);
      if (!c) throw new ApiError(404, "NOT_FOUND");
      return h(c);
    },
    stationLatest: async () => {
      guard();
      throw new ApiError(404, "NOT_FOUND");
    },
    stationPackets: async (_id: string, after: number) => {
      guard();
      const rows = state.stationPackets.map((p) => ({ p, c: new DataView(h(p).buffer).getUint32(10, true) })).filter((r) => r.c > after);
      return { packets: rows.map((r) => r.p), next_after: rows.length ? rows[rows.length - 1]!.c : after };
    },
    pair: async (id: string, code: string, pub?: Uint8Array) => {
      guard();
      if (id !== BADGE || code !== CLAIM) throw new ApiError(403, "FORBIDDEN");
      state.recipient = pub ? bytesToHex(pub) : "";
      return { inbox_id: "inbox-1", inbox_token: "token-1" };
    },
    inbox: async (_id: string, token: string, after: number) => {
      guard();
      if (token !== "token-1") throw new ApiError(403, "FORBIDDEN");
      const items = state.inbox.filter((i) => i.seq > after);
      return { items, sound: state.sound, next_after: items.length ? items[items.length - 1]!.seq : after };
    },
    ack: async (_id: string, _t: string, upTo: number) => {
      state.acked = upTo;
      return { deleted: 0 };
    },
    unpair: async () => undefined,
    tsa: async (digest: string) => {
      guard();
      if (!state.tsaUp || digest !== TSA.hash) throw new ApiError(502, "UPSTREAM");
      return { tokens: [{ tsa: "freetsa", tsr: TSA.tsr, gen_time: TSA.gen_time }], errors: [] };
    },
    createShare: async (blob: Uint8Array, ttl: number, views?: number) => {
      guard();
      state.shares.set("AAAAAAAAAAAAAAAAAAAAAA", { blob, token: "del-1", ttl, views });
      return { share_id: "AAAAAAAAAAAAAAAAAAAAAA", expires_at: T0 + ttl * 86400, delete_token: "del-1" };
    },
    deleteShare: async (id: string, token: string) => {
      if (state.shares.get(id)?.token !== token) throw new ApiError(403, "FORBIDDEN");
      state.shares.delete(id);
    },
  };
  return { state, api: api as unknown as Api };
}

function setup() {
  const b = backend();
  let now = T0 + 1;
  const walletSk = h(V.d06.wallet_sk.seed);
  const deps: Deps = { store: memoryStore(), api: b.api, rootPub: ROOT, now: () => now, random: (n) => (n === 32 ? walletSk : new Uint8Array(n).fill(0xab)) };
  return { ...b, deps, at: (t: number) => (now = t) };
}

describe("stickers (D-07)", () => {
  it("reads badge and station stickers and tolerates how people type a code", () => {
    expect(parseBadgeSticker(`PSPB1.${BADGE}.${CLAIM}`)).toEqual({ deviceId: BADGE, claimCode: CLAIM });
    expect(parseBadgeSticker(`PSPB1.${BADGE.toUpperCase()}.abcd-efgh-jkmn`)).toEqual({ deviceId: BADGE, claimCode: CLAIM });
    expect(parseBadgeSticker(`PSPS1.${STATION}.BURGAS01`)).toBeNull();
    expect(parseStationSticker(`PSPS1.${STATION}.BURGAS01`)).toEqual({ stationId: STATION, siteCode: "BURGAS01" });
    expect(parseStationSticker("https://example.org")).toBeNull();
    expect(normalizeClaim("o1il-0000 abcd")).toBe("01110000ABCD");
  });
});

describe("pairing (F-16)", () => {
  it("pairs with the sticker code and offers its X25519 key to the badge", async () => {
    const { deps, state } = setup();
    await pairBadge(deps, BADGE, "abcd-efgh-jkmn");
    const p = await deps.store.getPairing();
    expect(p?.inbox_id).toBe("inbox-1");
    expect(state.recipient).toBe(V.d06.wallet_pub);
  });

  it("explains a wrong code, an unknown device and a device from another root", async () => {
    const { deps, state } = setup();
    await expect(pairBadge(deps, BADGE, "ZZZZ-ZZZZ-ZZZZ")).rejects.toMatchObject({ reason: "wrong_code" });
    await expect(pairBadge(deps, "00".repeat(8), CLAIM)).rejects.toMatchObject({ reason: "unknown_device" });
    await expect(pairBadge(deps, STATION, CLAIM)).rejects.toMatchObject({ reason: "not_a_badge" });
    const other = V.verify_packet.cases.find((c) => c.name === "certificate from another root")!;
    state.certs.set(BADGE, other.cert!);
    await expect(pairBadge(deps, BADGE, CLAIM)).rejects.toBeInstanceOf(WalletError);
    expect(await deps.store.getPairing()).toBeUndefined();
  });
});

describe("a shift from start to a sealed day (F-17…F-21)", () => {
  it("syncs, shows today, closes the day with a real token, shares it and stops sharing", async () => {
    const { deps, state, at } = setup();
    await pairBadge(deps, BADGE, CLAIM);
    await startShift(deps, STATION, DECL);
    expect((await deps.store.getShift())?.t_start).toBe(T0);

    const tampered = V.packets.B1_tampered.hex;
    state.inbox.push({ seq: 1, data: V.d06.envelope, sealed: true }, { seq: 2, data: tampered, sealed: false }, { seq: 3, data: V.packets.B1.hex, sealed: false });
    at(T0 + 25);
    const first = await syncOnce(deps);
    expect(first).toMatchObject({ accepted: 4, invalid: 1, online: true }); // sealed B1 + plain B1 (same hash) + P1 + P2
    expect(state.acked).toBe(3);
    expect((await deps.store.packetsOf(BADGE)).length).toBe(1);
    expect((await deps.store.packetsOf(STATION)).length).toBe(2);

    const today = await todayModel(deps);
    expect(today.dosePercent!).toBeCloseTo(16.55, 1);
    expect(today.lex8h!).toBeCloseTo(77.19, 1);
    expect(today.laeqNow).toBe(94);
    expect(today.heat?.status.state).toBe("RED");
    expect(today.heat?.wbgt!).toBeCloseTo((30.9 + 31.225) / 2, 2);
    expect(today.demo).toBe(true);

    at(T0 + 61);
    const closing = await endShift(deps, "28.11.2026");
    expect([closing.t_start, closing.t_end, closing.status]).toEqual([T0, T0 + 60, "closing"]);
    expect(await deps.store.getShift()).toBeUndefined();

    at(T0 + 70);
    expect((await syncOnce(deps)).closed).toEqual([]); // waits for t_end + 2 · interval_s
    at(T0 + 81);
    expect((await syncOnce(deps)).closed).toEqual([closing.day_id]);
    const day = (await deps.store.days())[0]!;
    expect(day.status).toBe("sealed");
    expect(day.root).toBe(V.merkle.mth_P1_P2_B1); // T-17: the same root as Python
    expect(day.leaf_count).toBe(3);
    expect(day.tsa[0]?.gen_time).toBe(TSA.gen_time);
    expect(day.summary?.dosePercent!).toBeCloseTo(16.55, 1);

    // a record that arrives after the day is closed never enters it
    const seed = h(V.seeds.station.seed);
    const late = signPacket(packetBody({ type: 1, deviceId: publicKey(seed).slice(0, 8), counter: 3, time: T0 + 20, values: [41, 27.5, 33, 60] }), seed);
    state.stationPackets.push(bytesToHex(late));
    await startShift(deps, STATION, DECL);
    await deps.store.setSetting(`cursor:${STATION}`, 2);
    await syncOnce(deps);
    expect((await deps.store.packetsOf(STATION)).length).toBe(3);
    expect((await deps.store.days())[0]!.leaves.length).toBe(3);

    // the whole day verifies: signatures, root and a real token. The KAT times are after the token, hence E-10.
    const check = async ({ der }: { der: Uint8Array }) => ((await verifyTokenSignature(der)) ? ("browser" as const) : ("failed" as const));
    const whole = await verifyBundle(await buildBundle(deps, [day.day_id]), { rootPub: ROOT, checkTsaSignature: check });
    expect(whole.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-10"]);
    expect(whole.days[0]!.validCount).toBe(3);
    expect(whole.days[0]!.codes).not.toContain("W-10");

    // only the noise stream, with inclusion proofs (F-22)
    const noise = await verifyBundle(await buildBundle(deps, [day.day_id], "noise"), { rootPub: ROOT, checkTsaSignature: check });
    expect(noise.days[0]!.packetCount).toBe(1);
    expect(noise.days[0]!.partial).toBe(true);
    expect(noise.days[0]!.codes).not.toContain("E-06");

    // holder card (SPEC v1.1): only for the paired badge; the bundle carries the attestation and the salt, never the name
    expect(JSON.parse(await buildBundle(deps, [day.day_id])).holders).toBeUndefined();
    await expect(addHolderCard(deps, `PSPB1.${BADGE}.${CLAIM}`)).rejects.toMatchObject({ reason: "not_holder_card" });
    const holderRow = await addHolderCard(deps, V.d09.card);
    expect([holderRow.name, holderRow.issuer, holderRow.issued_at]).toEqual(["ИВАН ПЕТРОВ", "SYNDDEMO", V.d09.issued_at]);
    const withHolder = await buildBundle(deps, [day.day_id]);
    expect(JSON.parse(withHolder).holders).toEqual([{ att: V.d09.att, salt: V.d09.salt.first_16_of_sha256 }]);
    expect(withHolder).not.toContain("ИВАН");
    expect(JSON.parse(await buildBundle(deps, [day.day_id], "heat")).holders).toBeUndefined(); // no badge records

    // share: the relay only ever holds ciphertext; the key is after "#"
    const share = await createShare(deps, [day.day_id], "both", 7, 5, "https://passport.stampr.eu");
    const stored = state.shares.get(share.share_id)!;
    expect([stored.ttl, stored.views]).toEqual([7, 5]);
    expect(new TextDecoder().decode(stored.blob)).not.toContain("pasport.bundle");
    const frag = parseShareFragment(new URL(share.url).hash)!;
    expect(JSON.parse(await openShare(stored.blob, frag.key)).days[0].root).toBe(day.root);
    await stopShare(deps, share.share_id);
    expect(state.shares.size).toBe(0);
    expect(await deps.store.shares()).toEqual([]);
  });

  it("without a TSA the day is sealed_no_tsa and can be stamped later with the same root", async () => {
    const { deps, state, at } = setup();
    await pairBadge(deps, BADGE, CLAIM);
    await startShift(deps, STATION, DECL);
    state.inbox.push({ seq: 1, data: V.packets.B1.hex, sealed: false });
    state.tsaUp = false;
    at(T0 + 61);
    await endShift(deps, "d");
    at(T0 + 90);
    await syncOnce(deps);
    const day = (await deps.store.days())[0]!;
    expect([day.status, day.root, day.tsa.length]).toEqual(["sealed_no_tsa", V.merkle.mth_P1_P2_B1, 0]);
    state.tsaUp = true;
    const stamped = await retryTimestamp(deps, day.day_id);
    expect([stamped?.status, stamped?.root]).toEqual(["sealed", day.root]);
  });

  it("offline: nothing is lost, nothing is acknowledged and no day is closed", async () => {
    const { deps, state, at } = setup();
    await pairBadge(deps, BADGE, CLAIM);
    await startShift(deps, STATION, DECL);
    state.inbox.push({ seq: 1, data: V.packets.B1.hex, sealed: false });
    at(T0 + 61);
    await endShift(deps, "d");
    state.offline = true;
    at(T0 + 200);
    const r = await syncOnce(deps);
    expect(r).toMatchObject({ online: false, closed: [] });
    expect(state.acked).toBe(0);
    expect((await deps.store.days())[0]!.status).toBe("closing");
    state.offline = false;
    expect((await syncOnce(deps)).closed.length).toBe(1);
  });

  it("B-02: a fresh badge record without a sound level gives no dose and says why", async () => {
    const { deps, state, at } = setup();
    await pairBadge(deps, BADGE, CLAIM);
    await startShift(deps, STATION, DECL);
    const seed = h(V.seeds.badge.seed);
    // what an uncalibrated DFR0034 badge sends: LAeq and LAFmax NaN, valid_s 0
    const silent = signPacket(packetBody({ type: 2, deviceId: publicKey(seed).slice(0, 8), counter: 7, time: T0 + 10, values: [Number.NaN, Number.NaN, 0, 0] }), seed);
    state.inbox.push({ seq: 1, data: bytesToHex(silent), sealed: false });
    at(T0 + 15);
    await syncOnce(deps);
    const today = await todayModel(deps);
    expect([today.dosePercent, today.lex8h, today.laeqNow, today.band]).toEqual([null, null, null, null]);
    expect(today.soundless).toBe(true);
    at(T0 + 10 + 31); // no longer fresh: then it is plain "no data"
    expect((await todayModel(deps)).soundless).toBe(false);
  });

  it("A-06: an UNCALIBRATED badge's signed dBFS becomes approximate dB(A) and an approximate dose, marked as estimates", async () => {
    const { deps, state, at } = setup();
    const seed = h(V.seeds.badge.seed);
    const cert = signCert(certBody({ deviceType: 2, flags: 5, devicePub: publicKey(seed), siteCode: "",
      issuedAt: T0 - 60, intervalS: 10, timeScale: 60, calOffsetCdb: 12000, rootPub: ROOT }), h(V.seeds.root.seed));
    state.certs.set(BADGE, bytesToHex(cert));
    await pairBadge(deps, BADGE, CLAIM);
    await startShift(deps, STATION, DECL);
    // firmware ≥ 0.3.5 under UNCALIBRATED: A-weighted dBFS with the real valid_s
    const relative = signPacket(packetBody({ type: 2, deviceId: publicKey(seed).slice(0, 8), counter: 7, time: T0 + 10, values: [-35.9, -28.5, 10, 0] }), seed);
    state.inbox.push({ seq: 1, data: bytesToHex(relative), sealed: false });
    at(T0 + 15);
    await syncOnce(deps);
    const today = await todayModel(deps);
    expect(today.uncalibrated).toBe(true);
    expect(today.estimated).toBe(true);
    expect(today.levelDbfs).toBeCloseTo(-35.9, 4);
    // the phone comparison: −42 dBFS ≈ 35 dB, −18 ≈ 60, so −35.9 ≈ 41.35 dB(A)
    expect(today.laeqNow!).toBeCloseTo(estimateDbA(-35.9), 4);
    expect(today.laeqNow!).toBeCloseTo(41.35, 1);
    expect(today.laeqBand).toBe("green");
    expect(today.dosePercent!).toBeGreaterThan(0);
    expect(today.band).toBe("green");
    expect(today.soundless).toBe(false);
    at(T0 + 61);
    await endShift(deps, "test");
    at(T0 + 90);
    await syncOnce(deps);
    const [day] = await deps.store.days();
    expect(day!.summary).toMatchObject({ estimated: true, minutesAtOrAbove85: 0 });
    expect(day!.summary!.dosePercent!).toBeCloseTo(today.dosePercent!, 9);
    expect(day!.summary!.maxLafmax!).toBeCloseTo(estimateDbA(-28.5), 4);
  });

  it("T-18: without fresh data the heat status is GREY and the dose has no value", async () => {
    const { deps, at } = setup();
    await pairBadge(deps, BADGE, CLAIM);
    await startShift(deps, STATION, DECL);
    const empty = await todayModel(deps);
    expect(empty.heat?.status.state).toBe("GREY");
    expect([empty.dosePercent, empty.laeqNow]).toEqual([null, null]);
    await syncOnce(deps);
    at(T0 + 10 + 31); // newest station packet is 31 s old at interval 10
    const stale = await todayModel(deps);
    expect(stale.heat?.status.state).toBe("GREY");
    expect(stale.heat?.wbgt).toBeNull();
  });
});


describe("private real-time sound", () => {
  it("reads a signed preview without a shift or exposure items, and ignores stale or unauthenticated frames", async () => {
    const { deps, state, at } = setup();
    const seed = h(V.seeds.badge.seed);
    const cert = signCert(certBody({ deviceType: 2, flags: 5, devicePub: publicKey(seed), siteCode: "",
      issuedAt: T0 - 60, intervalS: 10, timeScale: 60, calOffsetCdb: 12000, rootPub: ROOT }), h(V.seeds.root.seed));
    state.certs.set(BADGE, bytesToHex(cert));
    await pairBadge(deps, BADGE, CLAIM);
    const walletSk = h(V.d06.wallet_sk.seed);
    const envelope = (type: number, signingSeed = seed, receiver = walletPublicKey(walletSk), raw = -18) => {
      const frame = signPacket(packetBody({ type, deviceId: h(BADGE), counter: 0, time: T0, values: [raw, 1, 0, null] }), signingSeed);
      return bytesToHex(sealPacket(frame, receiver, new Uint8Array(32).fill(3), new Uint8Array(24).fill(4)));
    };
    state.sound = envelope(0x82);
    expect((await syncOnce(deps)).sound).toEqual({ badgeId: BADGE, time: T0, dbfs: -18, profile: 1, clipped: false });
    expect(await deps.store.packetsOf(BADGE)).toEqual([]);
    expect(await todayModel(deps)).toMatchObject({ uncalibrated: true, dosePercent: null, laeqNow: null });
    expect(state.acked).toBe(0);
    at(T0 + 16);
    expect((await syncOnce(deps)).sound).toBeUndefined();
    at(T0 - 4);
    expect((await syncOnce(deps)).sound).toBeUndefined();
    at(T0 + 2);
    for (const unusable of [envelope(2), envelope(0x82, h(V.seeds.station.seed)),
      envelope(0x82, seed, walletPublicKey(new Uint8Array(32).fill(9))), envelope(0x82, seed, undefined, NaN), "zz"]) {
      state.sound = unusable;
      expect(await syncOnce(deps)).toMatchObject({ online: true, invalid: 0, accepted: 0 });
      expect((await syncOnce(deps)).sound).toBeUndefined();
    }
  });

  it("interpolates the three phone comparisons and goes on the same lines beyond them", () => {
    const t = (k: string) => k;
    expect([-42, -30, -18, -12.5, -7].map((v) => phoneEstimate(v, t))).toEqual(["≈ 35 dB", "≈ 48 dB", "≈ 60 dB", "≈ 70 dB", "≈ 80 dB"]);
    // beyond the comparisons the same lines go on, up to full scale (A-06: a number, marked as an estimate)
    expect([phoneEstimate(-49, t), phoneEstimate(-6, t), phoneEstimate(0, t), phoneEstimate(3, t)]).toEqual(["≈ 28 dB", "≈ 82 dB", "≈ 93 dB", "≈ 93 dB"]);
  });
});
