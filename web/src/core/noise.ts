// SPDX-License-Identifier: AGPL-3.0-or-later
// A-08 dose and LEX,8h (SPEC §6.8). Without hearing protectors; not a certified measurement (N-08).

export interface NoiseInterval {
  /** LAeq of the interval, dB(A), already calibrated (v0 of a badge packet) */
  laeq: number;
  /** seconds with valid audio (v2) */
  validS: number;
  /** time_scale of the badge certificate: 60 in demo */
  timeScale: number;
}

export interface Exposure {
  /** null without any valid interval: show "no data", never a green value */
  lex8h: number | null;
  dosePercent: number | null;
  /** modelled seconds that went into the sum */
  seconds: number;
  /** A-09: modelled minutes with LAeq ≥ 85 dB(A) */
  minutesAtOrAbove85: number;
}

const EIGHT_HOURS = 28800;

/** tᵢ = valid_sᵢ · time_scale; LEX,8h = 10·log10(Σ tᵢ·10^(Lᵢ/10) / 28800); dose % = 100 · Σ tᵢ·10^((Lᵢ−85)/10) / 28800 */
export function exposure(intervals: Iterable<NoiseInterval>): Exposure {
  let energy = 0;
  let dose = 0;
  let seconds = 0;
  let loud = 0;
  for (const { laeq, validS, timeScale } of intervals) {
    if (!(validS > 0) || Number.isNaN(laeq)) continue;
    const t = validS * timeScale;
    energy += t * 10 ** (laeq / 10);
    dose += t * 10 ** ((laeq - 85) / 10);
    seconds += t;
    if (laeq >= 85) loud += t;
  }
  if (seconds === 0) return { lex8h: null, dosePercent: null, seconds: 0, minutesAtOrAbove85: 0 };
  return {
    lex8h: 10 * Math.log10(energy / EIGHT_HOURS),
    dosePercent: (100 * dose) / EIGHT_HOURS,
    seconds,
    minutesAtOrAbove85: loud / 60,
  };
}

/**
 * A-06 without a reference calibration: an UNCALIBRATED badge signs A-weighted dBFS, and this turns it into an
 * approximate dB(A) by the demo badge's comparison with a phone, (−42 dBFS, ~35 dB), (−18, ~60), (−7, ~80),
 * straight on beyond them, up to full scale. Every number made from it is shown with "≈".
 */
export function estimateDbA(dbfs: number): number {
  const x = Math.min(0, dbfs);
  if (x <= -18) return 35 + ((x + 42) * 25) / 24;
  return 60 + ((x + 18) * 20) / 11;
}

export type NoiseBand = "green" | "yellow" | "orange" | "red";

/** Directive 2003/10/EC action values: < 80 green, 80-85 yellow, 85-87 orange, ≥ 87 red. */
export function noiseBand(levelDbA: number): NoiseBand {
  if (levelDbA < 80) return "green";
  if (levelDbA < 85) return "yellow";
  if (levelDbA < 87) return "orange";
  return "red";
}
