// SPDX-License-Identifier: AGPL-3.0-or-later
// D-14: the prepared shift of slide 7 tells one consistent story, through the app's own formulas.
import { describe, expect, it } from "vitest";
import { BADGE, BEATS, STATION, tourBundle, tourDays, tourSiteInfo, tourSiteStatus, tourToday } from "../src/tour/data";
import { TOUR } from "../src/tour/mode";

const T0 = 1795860050;

describe("walk-through", () => {
  it("is off unless the address asks for it", () => {
    expect(TOUR).toBe(false);
    expect(BEATS).toBe(7);
  });

  it("the hammer drill takes the dose over the limit value", () => {
    const before = tourToday(0, T0, T0, 0);
    const after = tourToday(1, T0, T0, 1);
    expect(before.dosePercent!).toBeCloseTo(23.7, 1);
    expect(before.band).toBe("green");
    expect(after.dosePercent!).toBeCloseTo(172.6, 1);
    expect(after.lex8h!).toBeGreaterThanOrEqual(87);
    expect(after.band).toBe("red");
    expect(after.laeqNow).toBe(94);
    // Ivan drills in the working part of his hour
    expect(after.heat?.status.phase).toBe("WORK");
    expect(tourToday(3, T0, T0, 1).shift).toBeNull();
  });

  it("the board gives each team its own regime at 30,9 °C, and nothing after the bankruptcy", () => {
    const noon = tourSiteStatus(2, T0);
    expect(noon.wbgt5).toBe(30.9);
    expect(noon.teams.map((t) => [t.state, t.work_min, t.rest_min])).toEqual([["RED", 55, 5], ["RED", 10, 50], ["BLACK", 0, 60]]);
    const gone = tourSiteStatus(4, T0);
    expect(gone.station).toBeNull();
    expect(gone.teams).toEqual([]);
    expect(tourSiteInfo(4, T0).stations).toEqual([]);
  });

  it("today closes at beat 3 and is sealed a moment later; the history is ten days", () => {
    expect(tourDays(2, T0, false)).toHaveLength(9);
    const closing = tourDays(3, T0, false);
    expect(closing).toHaveLength(10);
    expect(closing[0]!.status).toBe("closing");
    expect(closing[0]!.tsa).toEqual([]);
    const sealed = tourDays(3, T0, true);
    expect(sealed.every((d) => d.status === "sealed" && d.tsa[0]?.tsa === "btrust")).toBe(true);
    // newest first, all on working days
    const starts = sealed.map((d) => d.t_start);
    expect([...starts].sort((a, b) => b - a)).toEqual(starts);
    expect(sealed.slice(1).every((d) => ![0, 6].includes(new Date(d.t_start * 1000).getDay()))).toBe(true);
  });

  it("the doctor's page sees the same days, green, with the holder matched", () => {
    const r = tourBundle(T0);
    const days = tourDays(5, T0, true);
    expect(r.days.map((d) => d.dayId)).toEqual(days.map((d) => d.day_id));
    expect(r.days.every((d) => d.status === "green" && d.holders[0]?.state === "confirmed")).toBe(true);
    expect(r.days[0]!.summary?.dosePercent).toBe(days[0]!.summary?.dosePercent);
    expect(r.days[0]!.devices.map((d) => d.deviceId)).toEqual([STATION, BADGE]);
  });
});
