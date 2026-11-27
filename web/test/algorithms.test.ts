// SPDX-License-Identifier: AGPL-3.0-or-later
// §12.2 numeric vectors in TypeScript: A-01…A-04 (the same table as server/tests/test_wbgt.py), A-05,
// A-08 (T-10) and an A-09 day; T-18: no data is never GREEN.
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import { hexToBytes } from "../src/core/bytes";
import type { BundleDay } from "../src/core/bundle";
import { publicKey } from "../src/core/ed25519";
import { exposure, noiseBand } from "../src/core/noise";
import { packetBody, packetHash, signPacket } from "../src/core/packet";
import { badgeWarnings, dayQuality, isRestart, seriesWarnings, stationWarnings, stull } from "../src/core/quality";
import { parseCert } from "../src/core/cert";
import { parsePacket } from "../src/core/packet";
import { summarizeDay } from "../src/core/summary";
import { classify, limit, teamStatus, w5, wbgt, workFraction, workMinutes, WORKLOAD_M, type Clothing, type HeatState, type Workload } from "../src/core/wbgt";

const T0 = V.times.t0;

describe("A-01…A-04", () => {
  it("A-01 on P1", () => {
    expect(wbgt(40, 27, 33, false)).toBeCloseTo(30.9, 2);
    expect(wbgt(40, 27, 33, true)).toBeCloseTo(30.2, 2);
    expect(wbgt(Number.NaN, 27, 33, false)).toBeNaN();
    expect(w5([20, Number.NaN, 30, 31, 32, 33, 34])).toBeCloseTo(32, 6);
    expect(w5([Number.NaN])).toBeNaN();
  });

  it.each([
    ["rest", 30.84, 33.0], ["light", 28.1, 30.76], ["moderate", 24.97, 28.21], ["heavy", 22.99, 26.59], ["very_heavy", 21.6, 25.47],
  ] as const)("A-02 %s", (workload, oal, oel) => {
    expect(Math.abs(limit(WORKLOAD_M[workload], false) - oal)).toBeLessThan(0.01);
    expect(Math.abs(limit(WORKLOAD_M[workload], true) - oel)).toBeLessThan(0.01);
  });

  const COLUMNS: [Workload, boolean][] = [["light", false], ["light", true], ["moderate", false], ["moderate", true], ["heavy", false], ["heavy", true]];
  type Cell = [number | "<0" | null, number | "STOP"];
  const A03: Record<string, Cell[]> = {
    "28.0": [[1.046, 60], [3.047, 60], [0.367, 20], [1.071, 60], [0.227, 10], [0.66, 35]],
    "29.0": [[0.622, 35], [2.173, 60], [0.218, 10], [0.764, 45], [0.135, 5], [0.471, 25]],
    "30.0": [[0.262, 15], [1.458, 60], [0.092, 5], [0.512, 30], [0.057, "STOP"], [0.316, 15]],
    "30.9": [["<0", "STOP"], [0.926, 55], ["<0", "STOP"], [0.325, 15], ["<0", "STOP"], [0.201, 10]],
    "33.0": [[null, "STOP"], [0.001, "STOP"], [null, "STOP"], [0, "STOP"], [null, "STOP"], [0, "STOP"]],
  };
  it.each(Object.keys(A03))("A-03 row W_eff %s", (row) => {
    const wEff = Number(row);
    A03[row]!.forEach(([fExpected, minutes], i) => {
      const [workload, acc] = COLUMNS[i]!;
      const m = WORKLOAD_M[workload];
      const f = workFraction(wEff, m, acc);
      if (fExpected === "<0") expect(f).toBeLessThan(0);
      else if (fExpected !== null) expect(Math.abs(f - fExpected)).toBeLessThan(0.001);
      const [state] = classify(wEff, m, acc);
      if (minutes === "STOP") expect(state).toBe("BLACK");
      else {
        expect(workMinutes(f)).toBe(minutes);
        expect(state).not.toBe("BLACK");
      }
    });
  });

  const status = (w: number | null, workload: Workload, acc = true, clothing: Clothing = "work", previous: HeatState | null = null, fresh = true) =>
    teamStatus({ w5: w, workload, clothing, acclimatized: acc, demoOffsetC: 0, now: T0, timeScale: 60, fresh, previous });

  it("A-04 rows", () => {
    const heavy = status(30.9, "heavy");
    expect([heavy.state, heavy.workMin, heavy.restMin]).toEqual(["RED", 10, 50]);
    const light = status(30.9, "light");
    expect([light.state, light.workMin, light.restMin]).toEqual(["RED", 55, 5]);
    expect(status(30.9, "heavy", false).state).toBe("BLACK");
    expect(status(30.9, "heavy", true, "vapor").state).toBe("BLACK");
    for (const [w, acc] of [["light", true], ["heavy", true], ["heavy", false]] as const) expect(status(16.2, w, acc).state).toBe("GREEN");
  });

  it("A-04 / T-18: no data is GREY, never GREEN", () => {
    expect(status(16.2, "light", true, "work", null, false).state).toBe("GREY");
    expect(status(null, "light").state).toBe("GREY");
    expect(status(Number.NaN, "light").state).toBe("GREY");
  });

  it("A-04 hysteresis and RED phase", () => {
    const first = status(26.4, "heavy", true, "work", "RED");
    expect(first.state).toBe("RED");
    expect(status(26.2, "heavy", true, "work", first.state).state).toBe("YELLOW");
    expect(status(26.4, "heavy").state).toBe("YELLOW");
    const s = status(30.9, "heavy");
    const minute = Math.floor(((T0 * 60) % 3600) / 60);
    expect([s.phase, s.phaseLeftMin]).toEqual(minute < 10 ? ["WORK", 10 - minute] : ["REST", 60 - minute]);
  });
});

describe("A-05 quality", () => {
  it("Stull and the dry wick", () => {
    expect(stull(20, 50)).toBeCloseTo(13.7, 1);
    expect(Math.abs(stull(33, 60) - 26.69)).toBeLessThan(0.01);
    expect(Math.abs(stull(21, 45) - 13.86)).toBeLessThan(0.01);
    expect(stationWarnings([40, 32.5, 33, 60])).toContain("W-07");
    expect(stationWarnings([40, 27, 33, 60])).toEqual([]);
  });

  it("ranges, saturation and audio coverage", () => {
    expect(stationWarnings([40, Number.NaN, 33, 60])).toContain("W-06");
    expect(stationWarnings([40, 35, 33, 60])).toContain("W-06"); // Tnwb > Ta + 1
    expect(badgeWarnings([94, 101.5, 10, 0], 10)).toEqual([]);
    expect(badgeWarnings([140, 141, 10, 0], 10)).toContain("W-06");
    expect(badgeWarnings([94, 101.5, 10, 0.002], 10)).toContain("W-05");
    expect(badgeWarnings([94, 101.5, 8.5, 0], 10)).toContain("W-08");
  });

  it("restarts are counter 1 or a new 64-block; other jumps are W-02; W-09 for 20 real minutes", () => {
    expect(isRestart(undefined, 1)).toBe(true);
    expect(isRestart(64, 65)).toBe(false);
    expect(isRestart(70, 129)).toBe(true);
    expect(isRestart(70, 75)).toBe(false);
    expect(isRestart(undefined, 129)).toBe(false); // first packet of a day: the predecessor is unknown
    const cert = parseCert(hexToBytes(V.certs.station.hex));
    const pkt = (counter: number, time: number) => parsePacket(signPacket(packetBody({ type: 1, deviceId: cert.deviceId, counter, time, values: [40, 27, 33, 60] }), hexToBytes(V.seeds.station.seed)));
    expect(seriesWarnings({ cert, packets: [pkt(101, T0), pkt(102, T0 + 10), pkt(103, T0 + 20)] })).toEqual([]);
    expect(seriesWarnings({ cert, packets: [pkt(101, T0), pkt(103, T0 + 20)] })).toEqual(["W-02"]);
    expect(seriesWarnings({ cert, packets: [pkt(101, T0), pkt(102, T0 + 30)] })).toEqual(["W-02"]);
    expect(seriesWarnings({ cert, packets: [pkt(101, T0), pkt(129, T0 + 600), pkt(130, T0 + 610)] })).toEqual(["W-09"]);
    expect(seriesWarnings({ cert, packets: [pkt(1, T0), pkt(2, T0 + 10)] })).toEqual(["W-09"]); // counter 1 = first start
    expect(seriesWarnings({ cert, packets: [pkt(1, T0), pkt(2, T0 + 1200)] }).sort()).toEqual(["W-02", "W-09"]); // and a time jump
  });
});

describe("A-08 dose and LEX,8h (T-10)", () => {
  const at = (laeq: number, hours: number) => ({ laeq, validS: hours * 3600, timeScale: 1 });
  it.each([
    ["8 h at 85", [at(85, 8)], 85.0, 100.0],
    ["4 h at 88", [at(88, 4)], 84.99, 99.8],
    ["1 h at 94", [at(94, 1)], 84.97, 99.3],
    ["2 h at 90 + 6 h at 75", [at(90, 2), at(75, 6)], 84.37, 86.6],
    ["B1 (valid_s 10, time_scale 60)", [{ laeq: 94, validS: 10, timeScale: 60 }], 77.19, 16.55],
    ["6 packets at 95, 10 s, scale 60", Array(6).fill({ laeq: 95, validS: 10, timeScale: 60 }), 85.97, 125.0],
  ] as const)("%s", (_, intervals, lex, dose) => {
    const e = exposure(intervals);
    expect(Math.abs(e.lex8h! - lex)).toBeLessThan(0.01);
    expect(Math.abs(e.dosePercent! - dose)).toBeLessThan(dose < 20 ? 0.01 : 0.1);
  });

  it("8 h at 80 and at 87; no data has no value; the colour bands", () => {
    expect(exposure([at(80, 8)]).dosePercent).toBeCloseTo(31.6, 1);
    expect(exposure([at(87, 8)]).dosePercent).toBeCloseTo(158.5, 1);
    expect(exposure([])).toEqual({ lex8h: null, dosePercent: null, seconds: 0, minutesAtOrAbove85: 0 });
    expect(exposure([{ laeq: Number.NaN, validS: 0, timeScale: 60 }]).lex8h).toBeNull();
    expect([79.9, 80, 84.9, 85, 86.9, 87].map(noiseBand)).toEqual(["green", "yellow", "yellow", "orange", "orange", "red"]);
  });
});

describe("A-09 summary and A-05 on a whole day", () => {
  const ST = hexToBytes(V.seeds.station.seed);
  const BG = hexToBytes(V.seeds.badge.seed);
  const certs = new Map([
    [V.keys.station_pub.slice(0, 16), hexToBytes(V.certs.station.hex)],
    [V.keys.badge_pub.slice(0, 16), hexToBytes(V.certs.badge.hex)],
  ]);
  const packets: Uint8Array[] = [];
  for (let k = 0; k < 6; k++) {
    const st = signPacket(packetBody({ type: 1, deviceId: publicKey(ST).slice(0, 8), counter: 101 + k, time: T0 + 10 * k, values: [40, 27, 33, 60] }), ST);
    packets.push(st, signPacket(packetBody({ type: 2, deviceId: publicKey(BG).slice(0, 8), counter: 101 + k, time: T0 + 10 * k, values: [95, 101.5, 10, 0], linkedHash: packetHash(st) }), BG));
  }
  const day = (decl: BundleDay["decl"]): BundleDay => ({ day_id: "d", label: "d", t_start: T0, t_end: T0 + 60, decl, leaf_count: 12, root: "", tsa: [], packets: [], proofs: null });

  it("dose, WBGT, minutes in RED by the declaration, coverage", () => {
    const s = summarizeDay({ day: day({ workload: "heavy", clothing: "work", acclimatized: true }), validPackets: packets, certs });
    expect(s.lex8h!).toBeCloseTo(85.97, 2);
    expect(s.dosePercent!).toBeCloseTo(125.0, 1);
    expect(s.minutesAtOrAbove85).toBe(60);
    expect(s.maxLafmax).toBe(101.5);
    expect(s.maxWbgt!).toBeCloseTo(30.9, 2);
    expect(s.meanWbgt!).toBeCloseTo(30.9, 2);
    expect([s.minutesRed, s.minutesBlack]).toEqual([60, 0]); // 6 packets · 10 s · 60 / 60 = 60 demo minutes, heavy acclimatized at 30.9 is RED
    expect(Object.values(s.coverage)).toEqual([100, 100]);
    expect(s.demo).toBe(true);
    expect(summarizeDay({ day: day(null), validPackets: packets, certs }).minutesRed).toBeNull();
  });

  it("a clean day has no quality warnings; unlinked badge packets give W-04", () => {
    expect(dayQuality({ day: day(null), validPackets: packets, certs })).toEqual([]);
    const badgeOnly = packets.filter((p) => p[1] === 2);
    expect(dayQuality({ day: day(null), validPackets: badgeOnly, certs })).toEqual(["W-04"]);
  });
});
