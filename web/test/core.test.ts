// SPDX-License-Identifier: AGPL-3.0-or-later
// T-04 (SPEC §12.3): the TypeScript core reproduces every KAT of spec/vectors.json (SPEC §12.1)
// and K-02 returns the expected code for every case. Merkle vectors cover T-17 (same root as Python).
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import { bytesToHex, hexToBytes } from "../src/core/bytes";
import { certBody, parseCert, rootKeyId, signCert, verifyCert } from "../src/core/cert";
import { publicKey, verifySignature } from "../src/core/ed25519";
import { dayOrder, leafHash, mth, path, verifyInclusion } from "../src/core/merkle";
import { NAN_F32, packetBody, packetHash, parsePacket, signPacket } from "../src/core/packet";
import { verifyPacket } from "../src/core/verify";

const h = hexToBytes;
const seeds = { root: h(V.seeds.root.seed), station: h(V.seeds.station.seed), badge: h(V.seeds.badge.seed) };
const rootPub = h(V.keys.root_pub);
const P1 = h(V.packets.P1.hex);
const P2 = h(V.packets.P2.hex);
const B1 = h(V.packets.B1.hex);

describe("keys", () => {
  it("public keys and root_key_id come from the KAT seeds", () => {
    expect(bytesToHex(publicKey(seeds.root))).toBe(V.keys.root_pub);
    expect(bytesToHex(publicKey(seeds.station))).toBe(V.keys.station_pub);
    expect(bytesToHex(publicKey(seeds.badge))).toBe(V.keys.badge_pub);
    expect(bytesToHex(rootKeyId(rootPub))).toBe(V.keys.root_key_id);
  });

  it("verification is strict RFC 8032, not ZIP-215 (zip215: false)", () => {
    // identity point with non-canonical y = p + 1 as the key, identity R, S = 0:
    // ZIP-215 accepts this for any message, RFC 8032 / OpenSSL / Monocypher do not.
    const pub = h("ee" + "ff".repeat(30) + "7f");
    const sig = new Uint8Array(64);
    sig[0] = 1;
    expect(verifySignature(pub, new TextEncoder().encode("any message"), sig)).toBe(false);
  });
});

describe("D-02 certificates", () => {
  for (const [name, dev] of [["station", seeds.station], ["badge", seeds.badge]] as const) {
    it(`${name} certificate is assembled and signed byte for byte`, () => {
      const f = V.certs[name].fields;
      const body = certBody({
        deviceType: f.device_type,
        flags: f.flags,
        devicePub: publicKey(dev),
        siteCode: f.site_code,
        issuedAt: f.issued_at,
        intervalS: f.interval_s,
        timeScale: f.time_scale,
        calOffsetCdb: f.cal_offset_cdb,
        rootPub,
      });
      const c = signCert(body, seeds.root);
      expect(bytesToHex(c)).toBe(V.certs[name].hex);
      expect(verifyCert(c, rootPub)).toBeNull();
      const parsed = parseCert(c);
      expect(parsed.deviceType).toBe(f.device_type);
      expect(parsed.siteCode).toBe(f.site_code);
      expect(parsed.intervalS).toBe(f.interval_s);
      expect(parsed.calOffsetCdb).toBe(f.cal_offset_cdb);
      expect(parsed.demo).toBe(true);
    });
  }
});

describe("D-01 packets", () => {
  const cases = [
    ["P1", seeds.station, new Uint8Array(32)],
    ["P2", seeds.station, new Uint8Array(32)],
    ["B1", seeds.badge, packetHash(P1)],
  ] as const;
  for (const [name, seed, linked] of cases) {
    it(`${name} is assembled, signed and hashed byte for byte`, () => {
      const f = V.packets[name].fields;
      const body = packetBody({
        type: f.type,
        deviceId: publicKey(seed).slice(0, 8),
        counter: f.counter,
        time: f.time,
        values: f.values,
        linkedHash: linked,
      });
      const p = signPacket(body, seed);
      expect(bytesToHex(p)).toBe(V.packets[name].hex);
      expect(bytesToHex(packetHash(p))).toBe(V.packets[name].sha256);
      const parsed = parsePacket(p);
      expect(parsed.counter).toBe(f.counter);
      expect(parsed.time).toBe(f.time);
      expect(Array.from(parsed.values)).toEqual(f.values);
    });
  }

  it("a missing value is written as NaN 0x7fc00000", () => {
    const body = packetBody({ type: 1, deviceId: new Uint8Array(8), counter: 1, time: 0, values: [1, null, Number.NaN, 2] });
    expect(bytesToHex(body.slice(22, 26))).toBe(bytesToHex(NAN_F32));
    expect(bytesToHex(body.slice(26, 30))).toBe(bytesToHex(NAN_F32));
    expect(parsePacket(signPacket(body, seeds.station)).values[1]).toBeNaN();
  });

  it("the tampered B1 changes bytes 18..21 only and fails with E-05", () => {
    const t = h(V.packets.B1_tampered.hex);
    expect(bytesToHex(t.slice(18, 22))).toBe(V.packets.B1_tampered.fields.bytes_18_21);
    expect(parsePacket(t).values[0]).toBe(V.packets.B1_tampered.fields.v0);
    const certs = new Map([[bytesToHex(B1.slice(2, 10)), h(V.certs.badge.hex)]]);
    expect(verifyPacket(t, (id) => certs.get(bytesToHex(id)) ?? null, rootPub)).toBe(V.packets.B1_tampered.expect);
  });
});

describe("K-02 verify_packet", () => {
  for (const c of V.verify_packet.cases) {
    it(`${c.name} -> ${c.expect ?? "OK"}`, () => {
      const cert = c.cert ? h(c.cert) : null;
      expect(verifyPacket(h(c.packet), () => cert, rootPub)).toBe(c.expect);
    });
  }
});

describe("K-03 Merkle tree (RFC 6962)", () => {
  const day = [P1, P2, B1];

  it("reproduces every root of §12.1", () => {
    expect(bytesToHex(mth([]))).toBe(V.merkle.mth_empty);
    expect(bytesToHex(mth([new Uint8Array(0)]))).toBe(V.merkle.mth_one_empty_leaf);
    expect(bytesToHex(leafHash(B1))).toBe(V.merkle.leaf_B1);
    expect(bytesToHex(mth([P1, B1]))).toBe(V.merkle.mth_P1_B1);
    expect(bytesToHex(mth(day))).toBe(V.merkle.mth_P1_P2_B1);
  });

  it("reproduces the audit paths and verifies inclusion (RFC 9162 §2.1.3.2)", () => {
    expect(path(2, day).map(bytesToHex)).toEqual(V.merkle.path_2_P1_P2_B1);
    expect(path(0, day).map(bytesToHex)).toEqual(V.merkle.path_0_P1_P2_B1);
    const root = mth(day);
    day.forEach((p, i) => expect(verifyInclusion(i, day.length, p, path(i, day), root)).toBe(true));
    expect(verifyInclusion(0, 3, h(V.packets.B1_tampered.hex), path(0, day), root)).toBe(false);
    expect(verifyInclusion(1, 3, P1, path(0, day), root)).toBe(false);
    expect(verifyInclusion(3, 3, P1, path(0, day), root)).toBe(false);
  });

  it("day order sorts by (type, device_id, counter) and counts identical packets once", () => {
    expect(dayOrder([B1, P2, P1, P2]).map(bytesToHex)).toEqual(day.map(bytesToHex));
    expect(bytesToHex(mth(dayOrder([B1, P1, P2, B1])))).toBe(V.merkle.mth_P1_P2_B1);
  });
});

describe("T-05: inclusion proofs for every tree size 1…64", () => {
  // (A wrong tree size alone may still verify when the path has the same shape: RFC 9162 binds the leaf to the
  // root, and K-06 checks the leaf count of a whole day separately.)
  it("every proof is valid, and fails for another leaf, another index or another root", () => {
    for (let n = 1; n <= 64; n++) {
      const leaves = Array.from({ length: n }, (_, i) => Uint8Array.of(i, n, 0xa5));
      const root = mth(leaves);
      for (let m = 0; m < n; m++) {
        const proof = path(m, leaves);
        expect(verifyInclusion(m, n, leaves[m]!, proof, root), `n=${n} m=${m}`).toBe(true);
        expect(verifyInclusion(m, n, Uint8Array.of(m, n, 0x5a), proof, root)).toBe(false);
        if (n > 1) expect(verifyInclusion((m + 1) % n, n, leaves[m]!, proof, root)).toBe(false);
      }
      expect(verifyInclusion(0, n, leaves[0]!, path(0, leaves), mth([...leaves, Uint8Array.of(0xff)]))).toBe(false);
    }
  });
});
