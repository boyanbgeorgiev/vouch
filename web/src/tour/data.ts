// SPDX-License-Identifier: AGPL-3.0-or-later
// The shift of the walk-through (D-14): Ivan at Бургас-1, and the nine working days before today. The badge and
// the station are simulated from the deck's control panel: the noise level and the heat are what the presenter
// sets, and the shift runs on a fast clock, so the jury sees the readings change. Every number goes through the
// app's own formulas (A-04 heat, A-08 noise). Nothing here is signed or sent: it stands in for the network, the
// relay and the phone's database, and only for a page opened with ?tour (mode.ts).
import type { SiteInfoDto, SiteStatusDto, TeamStatusDto } from "../api";
import type { BundleResult, DayResult } from "../core/bundle";
import { exposure, noiseBand } from "../core/noise";
import type { DaySummary } from "../core/summary";
import { teamStatus, type Workload } from "../core/wbgt";
import type { TodayModel } from "../apps/wallet/logic";
import type { DayRow, ShareRow } from "../apps/wallet/store";

/**
 * The beats, in the order of the slide: 0 the shift runs, 1 the hammer drill, 2 the foreman's board in the heat,
 * 3 the shift ends and the day is sealed, 4 the company is gone, 5 Ivan shares his days, 6 the doctor's page.
 */
export const BEATS = 7;
export const END_BEAT = 3;
export const BANKRUPT_BEAT = 4;
export const SHARE_BEAT = 5;

/** modelled seconds per real second while the shift runs: one second on the screen is five minutes of work */
export const SPEED = 300;
/** the timestamp comes back this long after the day closes, as from the TSA */
export const SEAL_MS = 1600;

/** the control panel's noise levels, dB(A) */
export const NOISE_LEVELS: [number, string][] = [[70, "Тихо"], [83, "Строеж"], [94, "Къртач"], [100, "Флекс"]];
/** the control panel's heat, WBGT °C; 30,9 is the board of slide 5 */
export const HEAT_LEVELS = [24, 26.5, 28.6, 30.9, 33];

/** the station and the badge of spec/vectors.json, the same ids as the record on slide 8 */
export const STATION = "862c8b12ca89eda3";
export const BADGE = "ab7576fc3cbd3688";
const SITE = "BURGAS01";
const SITE_NAME = "Бургас-1";
export const HOLDER = { name: "ИВАН ПЕТРОВ ИВАНОВ", issuer: "SYND" };
const DECL = { workload: "heavy", clothing: "work", acclimatized: true } as const;
const HOUR = 3600;

const TEAMS: [string, string, Workload, boolean][] = [
  ["a", "Екип А", "light", true],
  ["b", "Екип Б", "heavy", true],
  ["n", "Нови", "heavy", false],
];

/** Everything the screens show, kept by the deck and sent to every page of the walk-through. */
export interface TourState {
  beat: number;
  /** unix seconds when the walk-through opened; the shift started four and a half hours before */
  t0: number;
  /** the badge's reading now, dB(A) */
  laeq: number;
  /** the station's reading now, WBGT °C */
  wbgt: number;
  /** the shift's noise so far: [LAeq, modelled seconds], in order */
  noise: [number, number][];
  /** the shift's heat so far, in modelled seconds: total, Σ WBGT·s, the highest, and Ivan's time in RED and BLACK */
  heat: { s: number; sum: number; max: number; red: number; black: number };
  /** real ms when the shift ended; null while it runs */
  endedAt: number | null;
}

/**
 * A-04 at a fixed twelve minutes past the hour: Ivan is in the working part of his hour while he drills, and on
 * the board his team is in its long rest, whatever the clock says when the slide is shown.
 */
function heat(w5: number, workload: Workload, acclimatized: boolean, now: number) {
  const twelvePast = Math.floor(now / HOUR) * HOUR + 12 * 60;
  return teamStatus({ w5, workload, clothing: "work", acclimatized, demoOffsetC: 0, now: twelvePast, timeScale: 1, fresh: true });
}

const ivan = (w5: number, now: number) => heat(w5, DECL.workload, DECL.acclimatized, now);

/** the shift started four and a half hours before the walk-through opened, on a quarter hour */
export const shiftStart = (t0: number): number => Math.floor((t0 - 4.5 * HOUR) / 900) * 900;

/**
 * The story at a beat, for a page that opens on its own (the QR code of beat 5) and for the deck's first frame:
 * three hours at 83 dB(A) and 28,6 °C, then from beat 1 an hour and a half of the 94 dB(A) hammer drill.
 */
export function defaultState(beat: number, t0: number): TourState {
  const noise: [number, number][] = beat >= 1 ? [[83, 3 * HOUR], [94, 1.5 * HOUR]] : [[83, 3 * HOUR]];
  const s = noise.reduce((n, [, t]) => n + t, 0);
  const wbgt = beat >= 2 ? 30.9 : 28.6;
  return {
    beat,
    t0,
    laeq: beat >= 1 ? 94 : 83,
    wbgt,
    noise,
    heat: { s, sum: 28.4 * s, max: wbgt, red: s - HOUR, black: 0 },
    endedAt: beat >= END_BEAT ? t0 * 1000 - SEAL_MS : null,
  };
}

/** The fast clock: while the shift runs, `ms` of real time adds modelled time at the levels set now. */
export function advance(state: TourState, ms: number): TourState {
  if (state.endedAt !== null || ms <= 0) return state;
  const dt = (ms / 1000) * SPEED;
  const last = state.noise[state.noise.length - 1];
  const noise: [number, number][] = last && last[0] === state.laeq
    ? [...state.noise.slice(0, -1), [last[0], last[1] + dt]]
    : [...state.noise, [state.laeq, dt]];
  const st = ivan(state.wbgt, state.t0).state;
  const h = state.heat;
  return {
    ...state,
    noise,
    heat: { s: h.s + dt, sum: h.sum + state.wbgt * dt, max: Math.max(h.max, state.wbgt), red: h.red + (st === "RED" ? dt : 0), black: h.black + (st === "BLACK" ? dt : 0) },
  };
}

/** Moving to a beat: the hammer starts at beat 1, the shift ends at beat 3 and runs again if the deck goes back. */
export function goTo(state: TourState, beat: number, nowMs: number): TourState {
  const next = { ...state, beat };
  if (beat === 1 && state.beat === 0) next.laeq = 94;
  if (beat >= END_BEAT && state.endedAt === null) next.endedAt = nowMs;
  if (beat < END_BEAT) next.endedAt = null;
  return next;
}

const exposureOf = (state: TourState) => exposure(state.noise.map(([laeq, s]) => ({ laeq, validS: s, timeScale: 1 })));

/** "Today" (F-17) at the readings set now. */
export function tourToday(state: TourState, now: number): TodayModel {
  const e = exposureOf(state);
  const running = state.endedAt === null;
  return {
    paired: true,
    badgeId: BADGE,
    demo: false,
    shift: running ? { stationId: STATION, siteCode: SITE, tStart: shiftStart(state.t0), decl: DECL } : null,
    dosePercent: e.dosePercent,
    lex8h: e.lex8h,
    band: e.lex8h === null ? null : noiseBand(e.lex8h),
    laeqNow: state.laeq,
    laeqBand: noiseBand(state.laeq),
    heat: { wbgt: state.wbgt, status: ivan(state.wbgt, now) },
    lastBadgeTime: now - 4,
    lastStationTime: now - 9,
    soundless: false,
    uncalibrated: false,
    levelDbfs: null,
    estimated: false,
  };
}

/** the nine working days before today, newest first: dose %, WBGT max and mean, minutes in RED and at ≥ 85 dB(A), LAFmax */
const PAST: [number, number, number, number, number, number][] = [
  [142, 30.2, 27.9, 190, 75, 103.8],
  [96, 29.1, 27.0, 120, 48, 99.6],
  [158, 31.4, 28.6, 240, 84, 104.2],
  [64, 26.8, 25.1, 0, 30, 97.1],
  [117, 28.4, 26.7, 95, 60, 101.0],
  [88, 27.6, 26.0, 40, 42, 98.4],
  [131, 29.8, 27.4, 160, 70, 102.6],
  [73, 25.9, 24.2, 0, 34, 96.8],
  [109, 28.9, 26.9, 110, 55, 100.3],
];

interface Day {
  id: string;
  tStart: number;
  tEnd: number;
  leaves: number;
  summary: DaySummary;
}

const label = (t: number) => new Intl.DateTimeFormat("bg-BG", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(t * 1000));
const minutes = (s: number) => Math.round(s / 60);

function summary(dose: number, maxWbgt: number, meanWbgt: number, red: number, loud: number, lafmax: number, badgeCoverage: number): DaySummary {
  return {
    dosePercent: dose,
    lex8h: 85 + 10 * Math.log10(dose / 100),
    minutesAtOrAbove85: loud,
    maxLafmax: lafmax,
    maxWbgt,
    meanWbgt,
    minutesRed: red,
    minutesBlack: 0,
    coverage: { [STATION]: 100, [BADGE]: badgeCoverage },
    demo: false,
  };
}

/** today's day once the shift has ended, from what the panel set during it, and the nine days before */
function allDays(state: TourState): Day[] {
  const start = shiftStart(state.t0);
  const out: Day[] = [];
  if (state.endedAt !== null) {
    const end = Math.max(start + 60, Math.floor(state.endedAt / 60000) * 60);
    const e = exposureOf(state);
    const h = state.heat;
    out.push({
      id: `d-${start}-7a3e`,
      tStart: start,
      tEnd: end,
      leaves: 2 * Math.round((end - start) / 60) - 6,
      summary: {
        ...summary(e.dosePercent ?? 0.01, Math.round(h.max * 10) / 10, Math.round((h.sum / h.s) * 10) / 10, minutes(h.red), e.minutesAtOrAbove85, Math.max(...state.noise.map(([l]) => l)) + 7.5, 99),
        lex8h: e.lex8h,
        dosePercent: e.dosePercent,
        minutesBlack: minutes(h.black),
      },
    });
  }
  const d = new Date(start * 1000);
  for (const [i, row] of PAST.entries()) {
    do d.setDate(d.getDate() - 1);
    while (d.getDay() === 0 || d.getDay() === 6);
    d.setHours(7, 0, 0, 0);
    const tStart = Math.floor(d.getTime() / 1000);
    const coverage = 100 - (i % 3);
    out.push({ id: `d-${tStart}-${(0x1c4f + i * 0x2b9).toString(16)}`, tStart, tEnd: tStart + 8.5 * HOUR, leaves: 510 + Math.round(5.1 * coverage), summary: summary(...row, coverage) });
  }
  return out;
}

/** the passport (newest first): today closes when the shift ends and is sealed SEAL_MS later */
export function tourDays(state: TourState, nowMs: number): DayRow[] {
  const closing = state.endedAt !== null && nowMs < state.endedAt + SEAL_MS;
  return allDays(state).map((d, i) => {
    const open = closing && i === 0;
    return {
      day_id: d.id,
      label: label(d.tStart),
      t_start: d.tStart,
      t_end: d.tEnd,
      decl: { ...DECL, site_code: SITE },
      station_id: STATION,
      badge_id: BADGE,
      leaf_count: d.leaves,
      root: open ? "" : d.id.padEnd(64, "0"),
      tsa: open ? [] : [{ tsa: "btrust", tsr: "", gen_time: d.tEnd + 4 }],
      status: open ? "closing" : "sealed",
      summary: d.summary,
      leaves: [],
    };
  });
}

/** the share of beat 5: its QR code opens this walk-through's doctor's page, so a juror who scans it sees beat 6 */
export function tourShare(state: TourState): ShareRow | null {
  if (state.beat < SHARE_BEAT) return null;
  return {
    share_id: "tour",
    url: `${typeof location === "undefined" ? "" : location.origin}/v?tour=6`,
    day_ids: allDays(state).map((d) => d.id),
    created: state.t0,
    expires_at: state.t0 + 7 * 86400,
    delete_token: "",
  };
}

export function tourSiteInfo(state: TourState, now: number): SiteInfoDto {
  return {
    site_code: SITE,
    name: SITE_NAME,
    stations: state.beat >= BANKRUPT_BEAT ? [] : [{ station_id: STATION, label: SITE_NAME, packets: 1284, last_time: now - 4 }],
    demo_offset_c: 0,
  };
}

/** the site's status at the heat set now; nothing after the bankruptcy */
export function tourSiteStatus(state: TourState, now: number): SiteStatusDto {
  if (state.beat >= BANKRUPT_BEAT) return { updated_at: now, station: null, dust: [], wbgt5: null, demo_offset_c: 0, time_scale: 1, demo: false, teams: [] };
  const teams = TEAMS.map(([id, name, workload, acclimatized]): TeamStatusDto => {
    const s = heat(state.wbgt, workload, acclimatized, now);
    return {
      team_id: id, name, workload, clothing: "work", acclimatized, w_eff: s.wEff, state: s.state,
      work_min: s.workMin, rest_min: s.restMin, phase: s.phase, phase_left_min: s.phaseLeftMin, message_key: s.messageKey,
    };
  });
  return {
    updated_at: now,
    station: { id: STATION, label: SITE_NAME, last_time: now - 4, fresh: true },
    dust: [{ station_id: STATION, label: SITE_NAME, measured_at: now - 3, received_at: now - 2, vo_mv: 1400, estimate_ug_m3: 100, over_range: false, fresh: true }],
    wbgt5: state.wbgt,
    demo_offset_c: 0,
    time_scale: 1,
    demo: false,
    teams,
  };
}

/** the doctor's page after the check: every shared day, green, with the holder's name matched */
export function tourBundle(state: TourState): BundleResult {
  const days = allDays(state).map((d): DayResult => ({
    dayId: d.id,
    label: label(d.tStart),
    tStart: d.tStart,
    tEnd: d.tEnd,
    status: "green",
    codes: ["I-01"],
    packetErrors: [],
    packetCount: d.leaves,
    leafCount: d.leaves,
    partial: false,
    genTime: d.tEnd + 4,
    tsaNames: ["btrust"],
    declared: { ...DECL, site_code: SITE },
    summary: d.summary,
    devices: [
      { deviceId: STATION, type: 1, siteCode: SITE, demo: false, uncalibrated: false, firstTime: d.tStart },
      { deviceId: BADGE, type: 2, siteCode: SITE, demo: false, uncalibrated: false, firstTime: d.tStart + 60 },
    ],
    validCount: d.leaves,
    holders: [{ deviceId: BADGE, state: "confirmed", issuer: HOLDER.issuer, issuedAt: state.t0 - 61 * 86400 }],
  }));
  return { codes: [], demo: false, created: state.t0, note: "", days, holders: [] };
}

/** what a device id is called in the registry: the real site's names, no SIM label */
export const tourLabel = (deviceId: string): string => (deviceId === BADGE ? "Значка 07" : SITE_NAME);
