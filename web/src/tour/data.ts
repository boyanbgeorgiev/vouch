// SPDX-License-Identifier: AGPL-3.0-or-later
// The prepared shift of the walk-through (D-14): Ivan, a hammer drill and a hot day at Бургас-1, and the nine
// working days before it. The numbers go through the app's own formulas (A-04 heat, A-08 noise), so each screen
// shows what it would show for these readings. Nothing here is signed or sent: it stands in for the network,
// the relay and the phone's database, and only for a page opened with ?tour (mode.ts).
import type { SiteInfoDto, SiteStatusDto, TeamStatusDto } from "../api";
import type { BundleResult, DayResult } from "../core/bundle";
import { exposure, noiseBand } from "../core/noise";
import type { DaySummary } from "../core/summary";
import { teamStatus, type Workload } from "../core/wbgt";
import type { TodayModel } from "../apps/wallet/logic";
import type { DayRow, ShareRow } from "../apps/wallet/store";

/**
 * The beats, in the order of the slide: 0 the shift runs, 1 the hammer drill, 2 the foreman's board in the heat,
 * 3 the day is sealed, 4 the company is gone, 5 Ivan shares his days, 6 the doctor's page.
 */
export const BEATS = 7;

/** the station and the badge of spec/vectors.json, the same ids as the record on slide 8 */
export const STATION = "862c8b12ca89eda3";
export const BADGE = "ab7576fc3cbd3688";
const SITE = "BURGAS01";
const SITE_NAME = "Бургас-1";
export const HOLDER = { name: "ИВАН ПЕТРОВ ИВАНОВ", issuer: "SYND" };
const DECL = { workload: "heavy", clothing: "work", acclimatized: true } as const;

const HOUR = 3600;
/** before the hammer: three hours at 83 dB(A) */
const QUIET: [number, number] = [83, 3];
/** the hammer drill of slide 2: 94 dB(A), one and a half hours */
const HAMMER: [number, number] = [94, 1.5];
const MORNING_WBGT = 28.6;
const NOON_WBGT = 30.9;

const TEAMS: [string, string, Workload, boolean][] = [
  ["a", "Екип А", "light", true],
  ["b", "Екип Б", "heavy", true],
  ["n", "Нови", "heavy", false],
];

function noise(parts: [number, number][]) {
  return exposure(parts.filter(([, h]) => h > 0).map(([laeq, h]) => ({ laeq, validS: h * HOUR, timeScale: 1 })));
}

/**
 * A-04 at a fixed twelve minutes past the hour: Ivan is in the working part of his hour while he drills, and on
 * the board his team is in its long rest, whatever the clock says when the slide is shown.
 */
function heat(w5: number, workload: Workload, acclimatized: boolean, now: number) {
  const twelvePast = Math.floor(now / HOUR) * HOUR + 12 * 60;
  return teamStatus({ w5, workload, clothing: "work", acclimatized, demoOffsetC: 0, now: twelvePast, timeScale: 1, fresh: true });
}

/** the shift started four and a half hours before the page opened, on a quarter hour */
export const shiftStart = (t0: number): number => Math.floor((t0 - 4.5 * HOUR) / 900) * 900;

/** "Today" (F-17): `hammer` is how much of the hammer drill has passed, 0…1, so the dose can grow on the screen. */
export function tourToday(beat: number, t0: number, now: number, hammer: number): TodayModel {
  const e = noise(beat === 0 ? [QUIET] : [QUIET, [HAMMER[0], HAMMER[1] * hammer]]);
  const laeqNow = beat === 0 ? 83.4 : 94.0;
  return {
    paired: true,
    badgeId: BADGE,
    demo: false,
    shift: beat < 3 ? { stationId: STATION, siteCode: SITE, tStart: shiftStart(t0), decl: DECL } : null,
    dosePercent: e.dosePercent,
    lex8h: e.lex8h,
    band: e.lex8h === null ? null : noiseBand(e.lex8h),
    laeqNow,
    laeqBand: noiseBand(laeqNow),
    heat: { wbgt: MORNING_WBGT, status: heat(MORNING_WBGT, "heavy", true, now) },
    lastBadgeTime: now - 4,
    lastStationTime: now - 9,
    soundless: false,
    uncalibrated: false,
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

/** today's day, once the shift has ended, and the nine before it */
function allDays(t0: number): Day[] {
  const start = shiftStart(t0);
  const end = Math.floor(t0 / 60) * 60;
  const e = noise([QUIET, HAMMER]);
  const today: Day = {
    id: `d-${start}-7a3e`,
    tStart: start,
    tEnd: end,
    leaves: 2 * Math.round((end - start) / 60) - 6,
    summary: { ...summary(e.dosePercent!, NOON_WBGT, 29.2, 240, e.minutesAtOrAbove85, 101.5, 99), lex8h: e.lex8h },
  };
  const out = [today];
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

/** the passport (newest first); before beat 3 there is no today yet, at beat 3 today closes and then is sealed */
export function tourDays(beat: number, t0: number, sealed: boolean): DayRow[] {
  const days = allDays(t0).slice(beat < 3 ? 1 : 0);
  return days.map((d, i) => {
    const closing = beat >= 3 && i === 0 && !sealed;
    return {
      day_id: d.id,
      label: label(d.tStart),
      t_start: d.tStart,
      t_end: d.tEnd,
      decl: { ...DECL, site_code: SITE },
      station_id: STATION,
      badge_id: BADGE,
      leaf_count: d.leaves,
      root: closing ? "" : d.id.padEnd(64, "0"),
      tsa: closing ? [] : [{ tsa: "btrust", tsr: "", gen_time: d.tEnd + 4 }],
      status: closing ? "closing" : "sealed",
      summary: d.summary,
      leaves: [],
    };
  });
}

/** the share of beat 5: its QR code opens this walk-through's doctor's page, so a juror who scans it sees beat 6 */
export function tourShare(t0: number): ShareRow {
  return {
    share_id: "tour",
    url: `${location.origin}/v?tour=6`,
    day_ids: allDays(t0).map((d) => d.id),
    created: t0,
    expires_at: t0 + 7 * 86400,
    delete_token: "",
  };
}

export function tourSiteInfo(beat: number, now: number): SiteInfoDto {
  return {
    site_code: SITE,
    name: SITE_NAME,
    stations: beat >= 4 ? [] : [{ station_id: STATION, label: SITE_NAME, packets: 1284, last_time: now - 4 }],
    demo_offset_c: 0,
  };
}

/** the site's status: the morning heat on the phone, the noon heat on the board, nothing after the bankruptcy */
export function tourSiteStatus(beat: number, now: number): SiteStatusDto {
  if (beat >= 4) return { updated_at: now, station: null, dust: [], wbgt5: null, demo_offset_c: 0, time_scale: 1, demo: false, teams: [] };
  const w5 = beat >= 2 ? NOON_WBGT : MORNING_WBGT;
  const teams = TEAMS.map(([id, name, workload, acclimatized]): TeamStatusDto => {
    const s = heat(w5, workload, acclimatized, now);
    return {
      team_id: id, name, workload, clothing: "work", acclimatized, w_eff: s.wEff, state: s.state,
      work_min: s.workMin, rest_min: s.restMin, phase: s.phase, phase_left_min: s.phaseLeftMin, message_key: s.messageKey,
    };
  });
  return {
    updated_at: now,
    station: { id: STATION, label: SITE_NAME, last_time: now - 4, fresh: true },
    dust: [{ station_id: STATION, label: SITE_NAME, measured_at: now - 3, received_at: now - 2, vo_mv: 1400, estimate_ug_m3: 100, over_range: false, fresh: true }],
    wbgt5: w5,
    demo_offset_c: 0,
    time_scale: 1,
    demo: false,
    teams,
  };
}

/** the doctor's page after the check: every shared day, green, with the holder's name matched */
export function tourBundle(t0: number): BundleResult {
  const days = allDays(t0).map((d): DayResult => ({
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
    holders: [{ deviceId: BADGE, state: "confirmed", issuer: HOLDER.issuer, issuedAt: t0 - 61 * 86400 }],
  }));
  return { codes: [], demo: false, created: t0, note: "", days, holders: [] };
}

/** what a device id is called in the registry: the real site's names, no SIM label */
export const tourLabel = (deviceId: string): string => (deviceId === BADGE ? "Значка 07" : SITE_NAME);
