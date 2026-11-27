// SPDX-License-Identifier: AGPL-3.0-or-later
// T-16 (SPEC §12.3): K-06 on D-04 bundles. Tokens are faked here so that genTime can be chosen;
// the real FreeTSA token is covered at the end and in tsa.test.ts.
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import TSA from "./fixtures/freetsa_mth_P1_P2_B1.json";
import { bytesToBase64Url, bytesToHex, hexToBytes, utf8ToBytes } from "../src/core/bytes";
import { BUNDLE_FMT, type Bundle, type BundleDay, type TsaSignatureCheck, verifyBundle } from "../src/core/bundle";
import { publicKey } from "../src/core/ed25519";
import { dayOrder, mth, path } from "../src/core/merkle";
import { packetBody, packetHash, signPacket } from "../src/core/packet";
import { OID_SHA256, type TimestampInfo } from "../src/core/tsa";
import { sha256 } from "@noble/hashes/sha256";

const h = hexToBytes;
const ROOT = h(V.keys.root_pub);
const ST = h(V.seeds.station.seed);
const BG = h(V.seeds.badge.seed);
const T0 = V.times.t0; // aligned to 60 s

/** A fake token: the "DER" is JSON with the imprint and genTime, read by fakeParse. */
function fakeToken(imprintHex: string, genTime: number) {
  return { tsa: "freetsa", tsr: bytesToBase64Url(utf8ToBytes(JSON.stringify({ imprintHex, genTime }))) };
}
function fakeParse(der: Uint8Array): TimestampInfo {
  const { imprintHex, genTime } = JSON.parse(new TextDecoder().decode(der));
  return { hashAlgorithm: OID_SHA256, imprint: h(imprintHex), genTime, serial: "01" };
}

function packet(seed: Uint8Array, type: number, counter: number, time: number, values: number[], linked?: Uint8Array) {
  const body = packetBody({ type, deviceId: publicKey(seed).slice(0, 8), counter, time, values, linkedHash: linked });
  return signPacket(body, seed);
}

/** A day of `n` intervals from tStart: station and badge packets, badge linked to the station packet.
 * Counters start at 101: counter 1 is a fresh start and would rightly add W-09 (globe stabilising, A-05). */
function dayPackets(tStart: number, n: number, firstCounter = 101): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let k = 0; k < n; k++) {
    const st = packet(ST, 1, firstCounter + k, tStart + 10 * k, [40 + k, 27, 33, 60]);
    out.push(st, packet(BG, 2, firstCounter + k, tStart + 10 * k, [94 - k, 101.5, 10, 0], packetHash(st)));
  }
  return out;
}

function day(id: string, tStart: number, packets: Uint8Array[], tokens = (root: string) => [fakeToken(root, tStart + 600)]): BundleDay {
  const ordered = dayOrder(packets);
  const root = bytesToHex(mth(ordered));
  return {
    day_id: id, label: id, t_start: tStart, t_end: tStart + 60,
    decl: { workload: "heavy", clothing: "work", acclimatized: true, site_code: "BURGAS01" },
    leaf_count: ordered.length, root, tsa: tokens(root), packets: ordered.map(bytesToHex), proofs: null,
  };
}

function bundle(days: BundleDay[], rootPub = V.keys.root_pub): string {
  const b: Bundle = { fmt: BUNDLE_FMT, created: T0 + 86400, root_pub: rootPub, certs: [V.certs.station.hex, V.certs.badge.hex], days, note: "" };
  return JSON.stringify(b);
}

const check = (r: TsaSignatureCheck) => async () => r;
const opts = { rootPub: ROOT, checkTsaSignature: check("browser"), parseToken: fakeParse };

describe("K-06 bundle verification (T-16)", () => {
  it("a whole day is green; DEMO gives W-01 without turning it yellow", async () => {
    const r = await verifyBundle(bundle([day("d1", T0, dayPackets(T0, 6))]), opts);
    expect(r.codes).toEqual([]);
    expect(r.demo).toBe(true);
    expect(r.days[0]!.status).toBe("green");
    expect(r.days[0]!.codes).toEqual(["W-01", "I-01", "I-02"]);
    expect(r.days[0]!.genTime).toBe(T0 + 600);
    expect(r.days[0]!.declared?.workload).toBe("heavy");
  });

  it("one changed byte gives E-05 and E-06 only for that day", async () => {
    const d1 = day("d1", T0, dayPackets(T0, 6));
    const d2 = day("d2", T0 + 86400, dayPackets(T0 + 86400, 6, 107));
    const p = h(d2.packets[3]!);
    p[18] = p[18]! ^ 0x01; // LAeq or Tg, the demo panel's change
    d2.packets[3] = bytesToHex(p);
    const r = await verifyBundle(bundle([d1, d2]), opts);
    expect(r.days[0]!.status).toBe("green");
    expect(r.days[1]!.status).toBe("red");
    expect(r.days[1]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-05", "E-06"]);
    expect(r.days[1]!.packetErrors).toEqual([{ index: 3, code: "E-05" }]);
  });

  it("a missing packet gives E-06", async () => {
    const d = day("d1", T0, dayPackets(T0, 6));
    d.packets.splice(2, 1);
    const r = await verifyBundle(bundle([d]), opts);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-06"]);
  });

  it("two different packets with one counter give E-09", async () => {
    const ps = dayPackets(T0, 3);
    ps.push(packet(ST, 1, 102, T0 + 10, [39, 27, 33, 60])); // counter 102 again, other values, validly signed
    const r = await verifyBundle(bundle([day("d1", T0, ps)]), opts);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-09"]);
  });

  it("a token for another hash gives E-07", async () => {
    const other = bytesToHex(sha256(utf8ToBytes("another day")));
    const r = await verifyBundle(bundle([day("d1", T0, dayPackets(T0, 6), () => [fakeToken(other, T0 + 600)])]), opts);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-07"]);
    expect(r.days[0]!.genTime).toBeNull();
  });

  it("a record more than 120 s after genTime gives E-10", async () => {
    const r = await verifyBundle(bundle([day("d1", T0, dayPackets(T0, 6), (root) => [fakeToken(root, T0 - 1000)])]), opts);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-10"]);
  });

  it("another root_pub gives E-03 for everything", async () => {
    const r = await verifyBundle(bundle([day("d1", T0, dayPackets(T0, 6))], V.verify_packet.other_root.pub), opts);
    expect(r.codes).toEqual(["E-03"]);
    expect(r.days.map((d) => d.status)).toEqual(["red"]);
  });
});

describe("K-06 other branches", () => {
  it("no token gives W-03 (yellow); a late token gives W-12", async () => {
    const r1 = await verifyBundle(bundle([day("d1", T0, dayPackets(T0, 6), () => [])]), opts);
    expect(r1.days[0]!.status).toBe("yellow");
    expect(r1.days[0]!.codes).toContain("W-03");
    const r2 = await verifyBundle(bundle([day("d1", T0, dayPackets(T0, 6), (root) => [fakeToken(root, T0 + 60 + 172801)])]), opts);
    expect(r2.days[0]!.codes).toContain("W-12");
  });

  it("a signature checked only by the relay gives W-10; a failed one gives E-08", async () => {
    const b = bundle([day("d1", T0, dayPackets(T0, 6))]);
    const server = await verifyBundle(b, { ...opts, checkTsaSignature: check("server") });
    expect(server.days[0]!.status).toBe("yellow");
    expect(server.days[0]!.codes).toContain("W-10");
    const failed = await verifyBundle(b, { ...opts, checkTsaSignature: check("failed") });
    expect(failed.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-08"]);
  });

  it("a packet outside [t_start, t_end) gives E-13", async () => {
    const ps = dayPackets(T0, 6);
    ps.push(packet(ST, 1, 107, T0 + 60, [40, 27, 33, 60]));
    const r = await verifyBundle(bundle([day("d1", T0, ps)]), opts);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-13"]);
  });

  it("only the heat part of a day, with inclusion proofs, is green; a wrong proof gives E-06 (F-22)", async () => {
    const full = day("d1", T0, dayPackets(T0, 6));
    const ordered = full.packets.map(h);
    const stationIdx = ordered.map((p, i) => (p[1] === 1 ? i : -1)).filter((i) => i >= 0); // the day order puts type 1 first
    const part = { ...full, packets: stationIdx.map((i) => full.packets[i]!), proofs: stationIdx.map((i) => ({ i, path: path(i, ordered).map(bytesToHex) })) };
    const ok = await verifyBundle(bundle([part]), opts);
    expect(ok.days[0]!.status).toBe("green");
    expect(ok.days[0]!.partial).toBe(true);
    const bad = { ...part, proofs: [part.proofs[0]!, { ...part.proofs[1]!, i: 5 }] };
    const r = await verifyBundle(bundle([bad]), opts);
    expect(r.days[0]!.codes).toContain("E-06");
  });

  it("broken JSON or another format gives E-11", async () => {
    expect((await verifyBundle("{not json", opts)).codes).toEqual(["E-11"]);
    expect((await verifyBundle(JSON.stringify({ fmt: "other" }), opts)).codes).toEqual(["E-11"]);
  });

  it("a packet of a device without a certificate gives E-02", async () => {
    const b = JSON.parse(bundle([day("d1", T0, dayPackets(T0, 2))])) as Bundle;
    b.certs = [V.certs.station.hex];
    const r = await verifyBundle(JSON.stringify(b), opts);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-02"]);
  });
});

describe("K-06 with the real FreeTSA token", () => {
  it("the token matches the KAT day root; the KAT records are dated after it, so E-10", async () => {
    // Real token over mth(P1, P2, B1), obtained before the KAT time t0: imprint ok, E-10 by design.
    const packets = [V.packets.P1.hex, V.packets.P2.hex, V.packets.B1.hex];
    expect(bytesToHex(mth(dayOrder(packets.map(h))))).toBe(TSA.hash);
    const d: BundleDay = {
      day_id: "kat", label: "KAT", t_start: T0, t_end: T0 + 60, decl: null, leaf_count: 3,
      root: TSA.hash, tsa: [{ tsa: "freetsa", tsr: TSA.tsr }], packets, proofs: null,
    };
    const r = await verifyBundle(bundle([d]), { rootPub: ROOT, checkTsaSignature: check("server") });
    expect(r.days[0]!.genTime).toBe(TSA.gen_time);
    expect(r.days[0]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-10"]);
    expect(r.days[0]!.codes).toContain("W-10");
  });
});
