// SPDX-License-Identifier: AGPL-3.0-or-later
// T-24..T-26 (docs/spec-addendum-holder.md §8): D-09 holder attestation, the card, and K-06 step j.
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import { bytesToBase64Url, bytesToHex, hexToBytes, utf8ToBytes } from "../src/core/bytes";
import { BUNDLE_FMT, type BundleResult, type DayResult, verifyBundle } from "../src/core/bundle";
import { publicKey } from "../src/core/ed25519";
import {
  applyHolders, ATT_FLAG_DEMO, attBody, checkHolderCard, holderCommit, nameBytes, normalizeName, parseAtt,
  parseHolderCard, signAtt, verifyAtt,
} from "../src/core/holder";
import { dayOrder, mth } from "../src/core/merkle";
import { packetBody, signPacket } from "../src/core/packet";
import { OID_SHA256, type TimestampInfo } from "../src/core/tsa";

const h = hexToBytes;
const D = V.d09;
const ROOT = h(V.keys.root_pub);
const ROOT_SEED = h(V.seeds.root.seed);
const BADGE = V.keys.badge_pub.slice(0, 16);
const STATION = V.keys.station_pub.slice(0, 16);
const SALT = h(D.salt.first_16_of_sha256);

function att(issuedAt = D.issued_at, flags = ATT_FLAG_DEMO, name = D.name): Uint8Array {
  return signAtt(attBody({ flags, badgeId: h(BADGE), commit: holderCommit(SALT, name), issuer: "SYNDDEMO", issuedAt, rootPub: ROOT }), ROOT_SEED);
}

describe("D-09 attestation and holder_commit (T-24)", () => {
  it("reproduces the Python KAT byte for byte", () => {
    expect(normalizeName(D.name)).toBe(D.name_normalized);
    expect(bytesToHex(nameBytes(D.name))).toBe(D.name_utf8);
    expect(bytesToHex(holderCommit(SALT, D.name))).toBe(D.holder_commit);
    expect(bytesToHex(att())).toBe(D.att);
    expect(verifyAtt(h(D.att), ROOT)).toBeNull();
    const a = parseAtt(h(D.att));
    expect([bytesToHex(a.badgeId), a.issuer, a.issuedAt, a.demo]).toEqual([BADGE, "SYNDDEMO", D.issued_at, true]);
    expect(bytesToHex(holderCommit(SALT, D.wrong_name))).toBe(D.wrong_name_commit);
  });

  it("normalises exactly like Python", () => {
    for (const [raw, expected] of D.normalize) expect(normalizeName(raw!)).toBe(expected);
    expect(bytesToHex(holderCommit(SALT, "  иван   ПЕТРОВ "))).toBe(D.holder_commit);
    expect(() => nameBytes("   ")).toThrow();
    expect(() => nameBytes("А".repeat(61))).toThrow();
  });

  it("reads the card and checks it belongs to the paired badge", () => {
    const card = parseHolderCard(D.card)!;
    expect(bytesToHex(card.att)).toBe(D.att);
    expect(bytesToHex(card.salt)).toBe(D.salt.first_16_of_sha256);
    expect(card.name).toBe("ИВАН ПЕТРОВ");
    expect(checkHolderCard(card, ROOT, BADGE)).toBeNull();
    expect(checkHolderCard(card, ROOT, STATION)).toBe("other_badge");
    expect(checkHolderCard({ ...card, name: "ПЕТЪР ИВАНОВ" }, ROOT, BADGE)).toBe("bad_card");
    expect(checkHolderCard(card, publicKey(new Uint8Array(32)), BADGE)).toBe("bad_card");
    expect(parseHolderCard("PSPB1.ab7576fc3cbd3688.ABCD-EFGH-JKMN")).toBeNull();
    expect(parseHolderCard(D.card.slice(0, -3))).toBeNull();
  });
});

describe("E-14 (T-25)", () => {
  const a = h(D.att);
  const withByte = (i: number, v: number) => {
    const c = a.slice();
    c[i] = v;
    return c;
  };
  it("rejects everything but the issuer's signed bytes", () => {
    expect(verifyAtt(h(D.att_other_root), ROOT)).toBe("E-14");
    expect(verifyAtt(a, publicKey(new Uint8Array(32)))).toBe("E-14");
    expect(verifyAtt(a.slice(0, 129), ROOT)).toBe("E-14");
    expect(verifyAtt(withByte(0, 2), ROOT)).toBe("E-14");
    expect(verifyAtt(withByte(1, 2), ROOT)).toBe("E-14");
    expect(verifyAtt(withByte(64, 1), ROOT)).toBe("E-14");
    expect(verifyAtt(withByte(4, a[4]! ^ 1), ROOT)).toBe("E-14");
    expect(verifyAtt(withByte(12, a[12]! ^ 1), ROOT)).toBe("E-14");
  });
});

function day(id: string, badgeFirst = V.times.t0, demo = true): DayResult {
  return {
    dayId: id, label: id, tStart: V.times.t0, tEnd: V.times.t0 + 60, status: "green", codes: ["W-01", "I-01", "I-02"],
    packetErrors: [], packetCount: 2, leafCount: 2, partial: false, genTime: V.times.t0 + 600, tsaNames: ["freetsa"],
    declared: null, summary: null, validCount: 2, holders: [],
    devices: [
      { deviceId: BADGE, type: 2, siteCode: "", demo, uncalibrated: false, firstTime: badgeFirst },
      { deviceId: STATION, type: 1, siteCode: "BURGAS01", demo, uncalibrated: false, firstTime: badgeFirst },
    ],
  };
}

function result(days: DayResult[], holders: { att: string; salt: string }[]): BundleResult {
  return { codes: [], demo: true, created: null, note: "", days, holders };
}

const entry = (a = h(D.att)) => ({ att: bytesToHex(a), salt: D.salt.first_16_of_sha256 });

describe("K-06 step j (T-26)", () => {
  it("without an attestation the day is yellow with W-15, never green", () => {
    const r = applyHolders(result([day("d1")], []), ROOT, "Иван Петров");
    expect(r.days[0]!.status).toBe("yellow");
    expect(r.days[0]!.codes).toContain("W-15");
    expect(r.days[0]!.holders[0]!.state).toBe("missing");
  });

  it("stays yellow with W-16 until the doctor types the name; the right name makes it green with I-03", () => {
    const r0 = applyHolders(result([day("d1")], [entry()]), ROOT, null);
    expect([r0.days[0]!.status, r0.days[0]!.holders[0]!.state]).toEqual(["yellow", "unconfirmed"]);
    expect(r0.days[0]!.codes).toContain("W-16");
    const r1 = applyHolders(result([day("d1")], [entry()]), ROOT, "иван  петров");
    expect(r1.days[0]!.status).toBe("green");
    expect(r1.days[0]!.codes).toEqual(["W-01", "I-01", "I-02", "I-03"]);
    expect(r1.days[0]!.holders[0]).toEqual({ deviceId: BADGE, state: "confirmed", issuer: "SYNDDEMO", issuedAt: D.issued_at });
  });

  it("a colleague's name does not fit: W-16 and mismatch, not red (it may be a typo)", () => {
    const r = applyHolders(result([day("d1")], [entry()]), ROOT, D.wrong_name);
    expect([r.days[0]!.status, r.days[0]!.holders[0]!.state]).toEqual(["yellow", "mismatch"]);
  });

  it("a forged attestation is E-14 and red", () => {
    const r = applyHolders(result([day("d1")], [entry(h(D.att_other_root))]), ROOT, D.name);
    expect(r.days[0]!.status).toBe("red");
    expect(r.days[0]!.codes).toContain("E-14");
  });

  it("DEMO must match the badge's certificate, a second different attestation for the badge is E-14", () => {
    expect(applyHolders(result([day("d1", V.times.t0, false)], [entry()]), ROOT, D.name).days[0]!.codes).toContain("E-14");
    const two = [entry(), entry(att(D.issued_at + 1))];
    expect(applyHolders(result([day("d1")], two), ROOT, D.name).days[0]!.codes).toContain("E-14");
    expect(applyHolders(result([day("d1")], [entry(), entry()]), ROOT, D.name).days[0]!.status).toBe("green");
  });

  it("badge records from before the attestation give W-14: old data cannot be moved to a new holder", () => {
    const later = att(V.times.t0 + 1000);
    const r = applyHolders(result([day("d1")], [entry(later)]), ROOT, D.name);
    expect(r.days[0]!.codes).toEqual(expect.arrayContaining(["W-14", "I-03"]));
    expect(r.days[0]!.status).toBe("yellow");
    // within the 300 s slack: fine
    const near = applyHolders(result([day("d1")], [entry(att(V.times.t0 + 300))]), ROOT, D.name);
    expect(near.days[0]!.codes).not.toContain("W-14");
  });

  it("days without a badge are not touched; a red bundle is left as it is", () => {
    const heat = { ...day("d1"), devices: [day("d1").devices[1]!] };
    expect(applyHolders(result([heat], []), ROOT, null).days[0]).toBe(heat);
    const bad: BundleResult = { ...result([day("d1")], []), codes: ["E-03"] };
    expect(applyHolders(bad, ROOT, null)).toBe(bad);
  });
});

// The holders field goes through verifyBundle untouched, and the devices carry their first record time.
function fakeToken(imprintHex: string, genTime: number) {
  return { tsa: "freetsa", tsr: bytesToBase64Url(utf8ToBytes(JSON.stringify({ imprintHex, genTime }))) };
}
function fakeParse(der: Uint8Array): TimestampInfo {
  const { imprintHex, genTime } = JSON.parse(new TextDecoder().decode(der));
  return { hashAlgorithm: OID_SHA256, imprint: h(imprintHex), genTime, serial: "01" };
}

describe("D-04 holders through verifyBundle", () => {
  it("passes the entries on and sets firstTime", async () => {
    const T0 = V.times.t0;
    const seed = h(V.seeds.badge.seed);
    const packets = [0, 1].map((k) => signPacket(packetBody({ type: 2, deviceId: publicKey(seed).slice(0, 8), counter: 101 + k, time: T0 + 10 * k, values: [94, 101.5, 10, 0] }), seed));
    const ordered = dayOrder(packets);
    const root = bytesToHex(mth(ordered));
    const json = JSON.stringify({
      fmt: BUNDLE_FMT, created: T0 + 86400, root_pub: V.keys.root_pub, certs: [V.certs.badge.hex], note: "", holders: [entry(), { att: 7 }],
      days: [{ day_id: "d1", label: "d1", t_start: T0, t_end: T0 + 60, decl: null, leaf_count: 2, root, tsa: [fakeToken(root, T0 + 600)], packets: ordered.map(bytesToHex), proofs: null }],
    });
    const r = await verifyBundle(json, { rootPub: ROOT, checkTsaSignature: async () => "browser", parseToken: fakeParse, quality: () => [] });
    expect(r.holders).toEqual([entry()]);
    expect(r.days[0]!.devices[0]!.firstTime).toBe(T0);
    expect(r.days[0]!.holders).toEqual([]);
    expect(applyHolders(r, ROOT, D.name).days[0]!.status).toBe("green");
  });
});
