// SPDX-License-Identifier: AGPL-3.0-or-later
// A-09 summary of a day (SPEC §6.9) for the passport list and the doctor's page. In demo the minutes are
// modelled ("demo hours"); timestamp dates are always real.
import type { DayFacts } from "./bundle";
import { bytesToHex } from "./bytes";
import { parseCert } from "./cert";
import { estimateDbA, exposure } from "./noise";
import { parsePacket, TYPE_BADGE, TYPE_STATION } from "./packet";
import { coverage } from "./quality";
import { CLOTHING_CAV, type Clothing, type HeatState, teamStatus, w5, wbgt, WORKLOAD_M, type Workload } from "./wbgt";

export interface DaySummary {
  dosePercent: number | null;
  lex8h: number | null;
  minutesAtOrAbove85: number;
  /** shown with ≈: an approximation of the F weighting */
  maxLafmax: number | null;
  maxWbgt: number | null;
  meanWbgt: number | null;
  /** null without a usable declaration (workload, clothing, acclimatized) */
  minutesRed: number | null;
  minutesBlack: number | null;
  /** percent per device_id hex */
  coverage: Record<string, number>;
  demo: boolean;
  /** A-06: the noise numbers are estimates from an UNCALIBRATED badge's dBFS, shown with "≈" */
  estimated?: boolean;
}

export function summarizeDay(facts: DayFacts): DaySummary {
  const rows = facts.validPackets.map((raw) => {
    const cert = parseCert(facts.certs.get(bytesToHex(raw.slice(2, 10)))!);
    return { cert, p: parsePacket(raw) };
  });
  const badge = rows.filter((r) => r.p.type === TYPE_BADGE);
  const station = rows.filter((r) => r.p.type === TYPE_STATION).sort((a, b) => a.p.time - b.p.time);

  // A-06: an UNCALIBRATED badge (firmware ≥ 0.3.5) signs dBFS; its levels become estimates (estimateDbA, "≈")
  const level = (cert: { uncalibrated: boolean }, x: number) => (cert.uncalibrated && !Number.isNaN(x) ? estimateDbA(x) : x);
  const noise = exposure(badge.map(({ p, cert }) => ({ laeq: level(cert, p.values[0]), validS: p.values[2], timeScale: cert.timeScale })));
  const lafmax = badge.filter(({ p }) => p.values[2] > 0 && !Number.isNaN(p.values[1])).map(({ p, cert }) => level(cert, p.values[1]));
  const estimated = badge.some(({ cert }) => cert.uncalibrated);

  const series = station.map(({ p, cert }) => ({ p, cert, w: wbgt(p.values[0], p.values[1], p.values[2], cert.outdoor) }));
  const valid = series.map((s) => s.w).filter((w) => !Number.isNaN(w));

  let minutesRed: number | null = null;
  let minutesBlack: number | null = null;
  const decl = facts.day.decl;
  if (decl && decl.workload! in WORKLOAD_M && decl.clothing! in CLOTHING_CAV && typeof decl.acclimatized === "boolean") {
    minutesRed = 0;
    minutesBlack = 0;
    const recent: number[] = [];
    let previous: HeatState | null = null;
    for (const { p, cert, w } of series) {
      recent.push(w);
      const s = teamStatus({
        w5: w5(recent), workload: decl.workload as Workload, clothing: decl.clothing as Clothing,
        acclimatized: decl.acclimatized, demoOffsetC: 0, now: p.time, timeScale: cert.timeScale, fresh: true, previous,
      });
      previous = s.state;
      const minutes = (cert.intervalS * cert.timeScale) / 60;
      if (s.state === "RED") minutesRed += minutes;
      if (s.state === "BLACK") minutesBlack += minutes;
    }
  }

  return {
    dosePercent: noise.dosePercent,
    lex8h: noise.lex8h,
    minutesAtOrAbove85: noise.minutesAtOrAbove85,
    maxLafmax: lafmax.length ? Math.max(...lafmax) : null,
    maxWbgt: valid.length ? Math.max(...valid) : null,
    meanWbgt: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null,
    minutesRed,
    minutesBlack,
    coverage: coverage(facts),
    demo: rows.some(({ cert }) => cert.demo),
    estimated,
  };
}
