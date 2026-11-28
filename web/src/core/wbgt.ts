// SPDX-License-Identifier: AGPL-3.0-or-later
// A-01 WBGT, A-02 limits and clothing, A-03 work fraction, A-04 status (SPEC §6.1-6.4).
// The same formulas as server/pasport_server/core/wbgt.py. Not medical advice (N-08).

export const WORKLOAD_M = { rest: 115, light: 180, moderate: 300, heavy: 415, very_heavy: 520 } as const;
export const CLOTHING_CAV = { work: 0, coveralls: 0, sms: 0.5, polyolefin: 1, double: 3, vapor: 11 } as const;
export type Workload = keyof typeof WORKLOAD_M;
export type Clothing = keyof typeof CLOTHING_CAV;

export const REST_M = 115;
const ACCLIMATIZED = [56.7, 11.5] as const; // OEL: NIOSH REL, ACGIH TLV
const UNACCLIMATIZED = [59.9, 14.1] as const; // OAL: NIOSH RAL, ACGIH AL
export const YELLOW_BAND_C = 1.0; // our choice, not a standard
export const HYSTERESIS_C = 0.3;

export type HeatState = "GREY" | "GREEN" | "YELLOW" | "RED" | "BLACK";
const SEVERITY: Record<Exclude<HeatState, "GREY">, number> = { GREEN: 0, YELLOW: 1, RED: 2, BLACK: 3 };

/** A-01 from v0 = Tg, v1 = Tnwb, v2 = Ta. NaN in, NaN out. */
export function wbgt(tg: number, tnwb: number, ta: number, outdoor: boolean): number {
  return outdoor ? 0.7 * tnwb + 0.2 * tg + 0.1 * ta : 0.7 * tnwb + 0.3 * tg;
}

/** W₅: mean of the last five valid values (A-01). NaN if there are none. */
export function w5(values: ReadonlyArray<number>): number {
  const valid = values.filter((v) => !Number.isNaN(v)).slice(-5);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : Number.NaN;
}

function ab(acclimatized: boolean): readonly [number, number] {
  return acclimatized ? ACCLIMATIZED : UNACCLIMATIZED;
}

/** A-02: L = a − b·log10(M). */
export function limit(m: number, acclimatized: boolean): number {
  const [a, b] = ab(acclimatized);
  return a - b * Math.log10(m);
}

/** A-03: f = (10^((a − W_eff)/b) − 115) / (M − 115). */
export function workFraction(wEff: number, m: number, acclimatized: boolean): number {
  const [a, b] = ab(acclimatized);
  return (10 ** ((a - wEff) / b) - REST_M) / (m - REST_M);
}

/** A-03: clamp(floor(60·f/5)·5, 0, 60). */
export function workMinutes(f: number): number {
  if (f >= 1) return 60;
  return Math.max(0, Math.min(60, Math.floor((60 * f) / 5) * 5));
}

/** A-04 steps 3-7 without hysteresis. */
export function classify(wEff: number, m: number, acclimatized: boolean): [Exclude<HeatState, "GREY">, number] {
  const work = workMinutes(workFraction(wEff, m, acclimatized));
  if (wEff >= limit(REST_M, acclimatized) || work < 5) return ["BLACK", 0];
  if (wEff > limit(m, acclimatized)) return ["RED", work];
  if (wEff > limit(m, acclimatized) - YELLOW_BAND_C) return ["YELLOW", 60];
  return ["GREEN", 60];
}

export interface TeamStatus {
  state: HeatState;
  wEff: number | null;
  workMin: number | null;
  restMin: number | null;
  phase: "WORK" | "REST" | null;
  phaseLeftMin: number | null;
  /** i18n key, e.g. status.red */
  messageKey: string;
}

export const GREY: TeamStatus = { state: "GREY", wEff: null, workMin: null, restMin: null, phase: null, phaseLeftMin: null, messageKey: "status.grey" };

export interface StatusInput {
  w5: number | null;
  workload: Workload;
  clothing: Clothing;
  acclimatized: boolean;
  /** demo add-on (Q-02), shown with a banner */
  demoOffsetC: number;
  /** unix seconds */
  now: number;
  timeScale: number;
  /** a valid packet within the last 3 · interval_s real seconds */
  fresh: boolean;
  /** the last state, for the 0.3 °C hysteresis */
  previous?: HeatState | null;
}

/** A-04. No fresh valid data is GREY, never GREEN (T-18). */
export function teamStatus(s: StatusInput): TeamStatus {
  if (!s.fresh || s.w5 === null || Number.isNaN(s.w5)) return GREY;
  const m = WORKLOAD_M[s.workload];
  const wEff = s.w5 + CLOTHING_CAV[s.clothing] + s.demoOffsetC;
  let [state, work] = classify(wEff, m, s.acclimatized);
  const prev = s.previous;
  if (prev && prev !== "GREY" && SEVERITY[state] < SEVERITY[prev]) {
    // towards a lighter status only when W_eff is at least 0.3 °C under the threshold
    [state, work] = classify(wEff + HYSTERESIS_C, m, s.acclimatized);
    // D-07 (accepted): while RED is held by the hysteresis, work_min is taken at W_eff + 0.3 °C (as in Python)
  }
  let workMin: number | null = null;
  let restMin: number | null = null;
  let phase: TeamStatus["phase"] = null;
  let phaseLeftMin: number | null = null;
  if (state === "RED") {
    workMin = work;
    restMin = 60 - work;
    const minute = Math.floor(((s.now * s.timeScale) % 3600) / 60);
    [phase, phaseLeftMin] = minute < work ? ["WORK", work - minute] : ["REST", 60 - minute];
  } else if (state === "BLACK") {
    workMin = 0;
    restMin = 60;
  }
  return { state, wEff: Math.round(wEff * 100) / 100, workMin, restMin, phase, phaseLeftMin, messageKey: `status.${state.toLowerCase()}` };
}
