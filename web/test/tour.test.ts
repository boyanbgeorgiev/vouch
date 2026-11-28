// SPDX-License-Identifier: AGPL-3.0-or-later
// D-14: the simulated shift of slide 7 follows the control panel, through the app's own formulas.
import { describe, expect, it } from "vitest";
import {
  advance, BADGE, BEATS, defaultState, END_BEAT, goTo, SEAL_MS, SPEED, STATION, tourBundle, tourDays, tourShare, tourSiteInfo, tourSiteStatus, tourToday,
} from "../src/tour/data";
import { TOUR } from "../src/tour/mode";

const T0 = 1795860050;
const MS = T0 * 1000;

describe("walk-through", () => {
  it("is off unless the address asks for it", () => {
    expect(TOUR).toBe(false);
    expect(BEATS).toBe(7);
  });

  it("the dose grows with the level the panel sets, on the fast clock", () => {
    const start = defaultState(0, T0);
    expect(tourToday(start, T0).dosePercent!).toBeCloseTo(23.7, 1);
    expect(tourToday(start, T0).band).toBe("green");
    // ten seconds on the screen are fifty minutes of work
    const quiet = advance({ ...start, laeq: 70 }, 10000);
    const hammer = advance({ ...start, laeq: 94 }, 10000);
    expect(quiet.heat.s - start.heat.s).toBe(10 * SPEED);
    const gain = (s: typeof start) => tourToday(s, T0).dosePercent! - tourToday(start, T0).dosePercent!;
    expect(gain(hammer)).toBeCloseTo((100 * 10 * SPEED * 10 ** 0.9) / 28800, 6);
    expect(gain(quiet)).toBeLessThan(gain(hammer) / 100);
    expect(tourToday(hammer, T0).laeqNow).toBe(94);
    expect(tourToday(hammer, T0).laeqBand).toBe("red");
    // the hammer starts with the second beat, and the panel can change it
    expect(goTo(start, 1, MS).laeq).toBe(94);
  });

  it("the board and the phone show the heat the panel sets", () => {
    const s = { ...defaultState(2, T0), wbgt: 30.9 };
    expect(tourSiteStatus(s, T0).teams.map((t) => [t.state, t.work_min, t.rest_min])).toEqual([["RED", 55, 5], ["RED", 10, 50], ["BLACK", 0, 60]]);
    const cool = { ...s, wbgt: 24 };
    expect(tourSiteStatus(cool, T0).wbgt5).toBe(24);
    expect(tourSiteStatus(cool, T0).teams.some((t) => t.state === "BLACK")).toBe(false);
    expect(tourToday(cool, T0).heat?.wbgt).toBe(24);
    const gone = goTo(goTo(s, END_BEAT, MS), 4, MS);
    expect(tourSiteStatus(gone, T0).station).toBeNull();
    expect(tourSiteInfo(gone, T0).stations).toEqual([]);
  });

  it("the shift stops at beat 3; the day closes, is sealed a moment later, and keeps what the panel set", () => {
    const running = advance({ ...defaultState(2, T0), laeq: 100, wbgt: 33 }, 4000);
    expect(tourDays(running, MS)).toHaveLength(9);
    const ended = goTo(running, END_BEAT, MS);
    expect(advance(ended, 60000)).toBe(ended);
    expect(tourToday(ended, T0).shift).toBeNull();
    const closing = tourDays(ended, MS + 10);
    expect(closing).toHaveLength(10);
    expect(closing[0]!.status).toBe("closing");
    const sealed = tourDays(ended, MS + SEAL_MS);
    expect(sealed.every((d) => d.status === "sealed" && d.tsa[0]?.tsa === "btrust")).toBe(true);
    expect(sealed[0]!.summary?.dosePercent).toBeCloseTo(tourToday(running, T0).dosePercent!, 6);
    expect(sealed[0]!.summary?.maxWbgt).toBe(33);
    expect(sealed[0]!.summary?.maxLafmax).toBe(107.5);
    // going back runs the shift again
    expect(goTo(ended, 2, MS).endedAt).toBeNull();
    // newest first, the past ones on working days
    const starts = sealed.map((d) => d.t_start);
    expect([...starts].sort((a, b) => b - a)).toEqual(starts);
    expect(sealed.slice(1).every((d) => ![0, 6].includes(new Date(d.t_start * 1000).getDay()))).toBe(true);
  });

  it("the share and the doctor's page carry the same days, green, with the holder matched", () => {
    expect(tourShare(defaultState(4, T0))).toBeNull();
    const s = defaultState(6, T0);
    const share = tourShare(s)!;
    const days = tourDays(s, MS);
    expect(share.day_ids).toEqual(days.map((d) => d.day_id));
    const r = tourBundle(s);
    expect(r.days.map((d) => d.dayId)).toEqual(share.day_ids);
    expect(r.days.every((d) => d.status === "green" && d.holders[0]?.state === "confirmed")).toBe(true);
    expect(r.days[0]!.summary?.dosePercent).toBe(days[0]!.summary?.dosePercent);
    expect(r.days[0]!.devices.map((d) => d.deviceId)).toEqual([STATION, BADGE]);
  });
});
