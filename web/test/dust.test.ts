// SPDX-License-Identifier: AGPL-3.0-or-later
// B-08: the station's dust signal on "Днес" is shown only when it is fresh and valid, for the shift's own station.
import { describe, expect, it } from "vitest";
import type { SiteStatusDto } from "../src/api";
import { dustFor } from "../src/apps/wallet/dust";

const NOW = 1795860050;
const ID = "862c8b12ca89eda3";
const row = (o: Partial<NonNullable<SiteStatusDto["dust"]>[number]> = {}) => ({
  station_id: ID, label: "Бургас-1", measured_at: NOW - 5, received_at: NOW - 4,
  vo_mv: 1400 as number | null, estimate_ug_m3: 100 as number | null, over_range: false, fresh: true, ...o,
});
const status = (...dust: ReturnType<typeof row>[]) => ({ updated_at: NOW, station: null, wbgt5: null, demo_offset_c: 0, time_scale: 60, demo: true, teams: [], dust }) as SiteStatusDto;

describe("B-08 dust context", () => {
  it("shows a fresh valid reading of the shift's station, with the estimate", () => {
    expect(dustFor(status(row()), ID, NOW, false)).toMatchObject({ kind: "reading", voMv: 1400, estimate: 100 });
  });

  it("never shows another station's reading", () => {
    expect(dustFor(status(row({ station_id: "ffffffffffffffff" })), ID, NOW, false)).toEqual({ kind: "none" });
    expect(dustFor(status(row()), null, NOW, false)).toEqual({ kind: "none" });
    expect(dustFor(null, ID, NOW, false)).toEqual({ kind: "none" });
  });

  it("an old, marked-stale, future or offline reading is not a number on the screen", () => {
    for (const v of [
      dustFor(status(row({ measured_at: NOW - 31 })), ID, NOW, false),
      dustFor(status(row({ fresh: false })), ID, NOW, false),
      dustFor(status(row({ measured_at: NOW + 10 })), ID, NOW, false),
      dustFor(status(row()), ID, NOW, true),
    ]) expect(v.kind).toBe("stale");
  });

  it("an invalid sample says so; out of range or without a baseline has no estimate", () => {
    expect(dustFor(status(row({ vo_mv: null, estimate_ug_m3: null })), ID, NOW, false).kind).toBe("invalid");
    expect(dustFor(status(row({ over_range: true, estimate_ug_m3: null })), ID, NOW, false)).toMatchObject({ kind: "reading", estimate: null, overRange: true });
    expect(dustFor(status(row({ estimate_ug_m3: null })), ID, NOW, false)).toMatchObject({ kind: "reading", estimate: null });
  });
});
