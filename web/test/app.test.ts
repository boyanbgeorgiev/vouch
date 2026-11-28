// SPDX-License-Identifier: AGPL-3.0-or-later
// AC-08: bg and en are complete and every key the code uses exists. F-29: the demo tamper turns only its day red.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import { tamperBundle, listPackets } from "../src/apps/verify/tamper";
import { BUNDLE_FMT, type Bundle, type BundleDay, verifyBundle } from "../src/core/bundle";
import { bytesToHex, hexToBytes } from "../src/core/bytes";
import { ERROR_CODES, INFO_CODES, WARNING_CODES } from "../src/core/codes";
import { publicKey } from "../src/core/ed25519";
import { dayOrder, mth } from "../src/core/merkle";
import { packetBody, packetHash, signPacket } from "../src/core/packet";
import { CLOTHING_CAV, WORKLOAD_M } from "../src/core/wbgt";
import baseBg from "../src/i18n/bg.json";
import baseEn from "../src/i18n/en.json";
import stageBg from "../src/i18n/stage.bg.json";
import stageEn from "../src/i18n/stage.en.json";
import { translate } from "../src/i18n";

// the stage's texts (D-11) are in their own files and are merged in i18n/index.tsx
const bg: Record<string, string> = { ...baseBg, ...stageBg };
const en: Record<string, string> = { ...baseEn, ...stageEn };

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
}

describe("i18n (AC-08)", () => {
  it("bg and en have exactly the same keys and no empty text", () => {
    expect(Object.keys(bg).sort()).toEqual(Object.keys(en).sort());
    for (const dict of [bg, en]) for (const [k, v] of Object.entries(dict)) expect(v.trim(), k).not.toBe("");
  });

  it("every literal key in the code, and every generated key, has a translation", () => {
    const used = new Set<string>();
    for (const file of sources(join(__dirname, "../src"))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\bt\(\s*["'`]([a-zA-Z0-9_.,-]+)["'`]/g)) used.add(m[1]!);
      for (const m of text.matchAll(/["'`]((?:board|status|decl|device|wallet\.error|verify\.problem)\.[a-z_.]+)["'`]/g)) used.add(m[1]!);
    }
    for (const c of [...ERROR_CODES, ...WARNING_CODES, ...INFO_CODES]) used.add(`code.${c}`);
    for (const w of Object.keys(WORKLOAD_M)) used.add(`workload.${w}`);
    for (const c of Object.keys(CLOTHING_CAV)) used.add(`clothing.${c}`);
    for (const s of ["green", "yellow", "red", "black", "grey"]) used.add(`status.${s}`);
    for (const s of ["green", "yellow", "red"]) used.add(`verify.status.${s}`);
    for (const s of ["green", "yellow", "orange", "red"]) used.add(`noise.band.${s}`);
    for (const r of ["bad_device", "unknown_device", "untrusted_device", "not_a_badge", "not_a_station", "bad_code", "wrong_code", "too_many", "network", "no_shift", "day_not_closed", "day_incomplete", "share_too_large", "not_ready", "unexpected", "storage", "not_badge_sticker", "not_station_sticker"]) used.add(`wallet.error.${r}`);
    for (const p of ["no_link", "not_found", "expired", "unreadable", "network"]) used.add(`verify.problem.${p}`);
    for (const x of ["today", "passport", "share", "settings"]) used.add(`wallet.tab.${x}`);
    for (const x of ["both", "noise", "heat"]) used.add(`share.streams.${x}`);
    for (const x of ["wallet", "board", "site"]) used.add(`home.${x}`), used.add(`home.${x}.text`);
    for (const x of ["yours", "public", "choice"]) used.add(`onb.${x}.title`), used.add(`onb.${x}.text`);
    for (const x of ["freetsa", "digicert", "btrust"]) used.add(`tsa.${x}`);
    for (const x of ["sim", "laptop"]) used.add(`verify.sim.${x}`);
    for (let n = 1; n <= 8; n++) used.add(`stage.s${n}.title`), used.add(`stage.s${n}.todo`);
    for (const n of [1, 2, 3, 5, 6, 7, 8]) used.add(`stage.s${n}.done`);
    for (const x of ["devices", "site", "relay", "phone", "tsa", "doctor"]) used.add(`stage.party.${x}`);
    for (const x of ["hardware", "sim"]) used.add(`stage.mode.${x}`);
    for (const x of ["on", "off", "hw", "sim"]) used.add(`stage.party.devices.${x}`);
    for (const x of ["quiet", "site", "hammer"]) used.add(`stage.world.noise.${x}`);
    for (const x of ["room", "hot", "extreme"]) used.add(`stage.world.heat.${x}`);
    for (const x of ["root", "station_key", "station_cert", "badge_key", "badge_cert"]) used.add(`stage.s1.missing.${x}`);
    const missing = [...used].filter((k) => !(k in bg) || !(k in en)).sort();
    expect(missing).toEqual([]);
    expect(used.size).toBeGreaterThan(200);
  });

  it("fills parameters and falls back to the key", () => {
    expect(translate("bg", "board.regime", { work: 10, rest: 50 })).toBe("10 мин работа / 50 мин почивка на час");
    expect(translate("en", "no.such.key")).toBe("no.such.key");
  });
});

describe("simulators are named (§5.2)", () => {
  it("SIM and laptop labels from the registry mark a device as simulated", async () => {
    const { simKind } = await import("../src/apps/verify/labels");
    expect([simKind("SIM"), simKind("SIM Бургас-1"), simKind("laptop"), simKind("Laptop"), simKind("Бургас-1"), simKind(null)]).toEqual(["sim", "sim", "laptop", "laptop", null, null]);
  });
});

describe("F-29 demo tamper", () => {
  const T0 = V.times.t0;
  const ST = hexToBytes(V.seeds.station.seed);
  const BG = hexToBytes(V.seeds.badge.seed);
  const mkDay = (id: string, t0: number, c0: number): BundleDay => {
    const packets: Uint8Array[] = [];
    for (let k = 0; k < 6; k++) {
      const st = signPacket(packetBody({ type: 1, deviceId: publicKey(ST).slice(0, 8), counter: c0 + k, time: t0 + 10 * k, values: [40, 27, 33, 60] }), ST);
      packets.push(st, signPacket(packetBody({ type: 2, deviceId: publicKey(BG).slice(0, 8), counter: c0 + k, time: t0 + 10 * k, values: [94, 101.5, 10, 0], linkedHash: packetHash(st) }), BG));
    }
    const ordered = dayOrder(packets);
    return { day_id: id, label: id, t_start: t0, t_end: t0 + 60, decl: null, leaf_count: ordered.length, root: bytesToHex(mth(ordered)), tsa: [], packets: ordered.map(bytesToHex), proofs: null };
  };
  const bundle: Bundle = { fmt: BUNDLE_FMT, created: T0, root_pub: V.keys.root_pub, certs: [V.certs.station.hex, V.certs.badge.hex], days: [mkDay("d1", T0, 101), mkDay("d2", T0 + 3600, 201), mkDay("d3", T0 + 7200, 301)], note: "" };
  const json = JSON.stringify(bundle);
  const opts = { rootPub: hexToBytes(V.keys.root_pub), checkTsaSignature: async () => "browser" as const };

  it("LAeq 94.0 → 84.0 in one record turns only that day red, with E-05 and E-06", async () => {
    const badge = listPackets(json, 1).filter((p) => p.type === 2);
    expect(badge[0]!.v0).toBe(94);
    const tampered = tamperBundle(json, 1, badge[2]!.index, -10);
    expect(listPackets(tampered, 1)[badge[2]!.index]!.v0).toBe(84);
    const before = await verifyBundle(json, opts);
    expect(before.days.map((d) => d.status)).toEqual(["yellow", "yellow", "yellow"]); // W-03: no token in this test
    const after = await verifyBundle(tampered, opts);
    expect(after.days.map((d) => d.status)).toEqual(["yellow", "red", "yellow"]);
    expect(after.days[1]!.codes.filter((c) => c.startsWith("E"))).toEqual(["E-05", "E-06"]);
  });
});
