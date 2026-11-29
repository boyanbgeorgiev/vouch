// SPDX-License-Identifier: AGPL-3.0-or-later
// The presenter's heat on the board (Z / X): a display-only add-on, ramped, with the teams worked out by A-04.
import { describe, expect, it } from "vitest";
import type { SiteStatusDto, TeamStatusDto } from "../src/api";
import { rampStep, withExtraHeat } from "../src/apps/board/heat";
import type { HeatState } from "../src/core/wbgt";

const NOW = 1795940520;
const team = (team_id: string, workload: string, acclimatized: boolean): TeamStatusDto => ({
  team_id, name: team_id, workload, clothing: "work", acclimatized, state: "GREEN", w_eff: 24.9, work_min: null,
  rest_min: null, phase: null, phase_left_min: null, message_key: "status.green",
});
const status = (o: Partial<SiteStatusDto> = {}): SiteStatusDto => ({
  updated_at: NOW, station: { id: "s", label: "s", last_time: NOW - 5, fresh: true }, dust: [], wbgt5: 24.9,
  demo_offset_c: 0, time_scale: 60, demo: true,
  teams: [team("a", "light", true), team("b", "heavy", true), team("c", "heavy", false)], ...o,
});

describe("board heat ramp", () => {
  it("moves 0.05 °C a tick towards the goal and stops on it", () => {
    expect(rampStep(0, 6)).toBe(0.05);
    expect(rampStep(5.98, 6)).toBe(6);
    expect(rampStep(6, 0)).toBe(5.95);
    expect(rampStep(0.02, 0)).toBe(0);
    let x = 0;
    for (let i = 0; i < 1000 && x !== 6; i++) x = rampStep(x, 6);
    expect(x).toBe(6);
  });

  it("24.9 °C measured + 6 °C gives the deck's 55/5, 10/50 and STOP", () => {
    const teams = withExtraHeat(status(), 6, NOW, new Map());
    expect(teams.map((t) => [t.state, t.work_min, t.rest_min])).toEqual([["RED", 55, 5], ["RED", 10, 50], ["BLACK", 0, 60]]);
    expect(teams[0]!.w_eff).toBe(30.9);
  });

  it("with no extra the server's teams are shown as they are, and the hysteresis memory is emptied", () => {
    const s = status();
    const previous = new Map<string, HeatState>([["a", "RED"]]);
    expect(withExtraHeat(s, 0, NOW, previous)).toBe(s.teams);
    expect(previous.size).toBe(0);
  });

  it("no fresh reading stays the server's GREY: the extra is never a reading", () => {
    const s = status({ wbgt5: null, station: { id: "s", label: "s", last_time: NOW - 600, fresh: false } });
    expect(withExtraHeat(s, 6, NOW, new Map())).toBe(s.teams);
  });

  it("adds to the server's own demo offset", () => {
    expect(withExtraHeat(status({ demo_offset_c: 2 }), 4, NOW, new Map())[0]!.w_eff).toBe(30.9);
  });
});
