// SPDX-License-Identifier: AGPL-3.0-or-later
// The presenter's heat on the board (Z / X): a display-only add-on, ramped, with the teams worked out by A-04.
import { describe, expect, it } from "vitest";
import type { SiteStatusDto, TeamStatusDto } from "../src/api";
import { nextDelay, nextStep, withExtraHeat } from "../src/apps/board/heat";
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

describe("board heat steps", () => {
  it("steps 0.5 to 1.5 °C towards the goal, every 2 to 3 s, and stops on it", () => {
    expect(nextStep(0, 6, () => 0)).toBe(0.5);
    expect(nextStep(0, 6, () => 0.999)).toBe(1.5);
    expect(nextStep(5.8, 6, () => 0.5)).toBe(6);
    expect(nextStep(6, 0, () => 0)).toBe(5.5);
    expect(nextStep(0.3, 0, () => 0.5)).toBe(0);
    expect(nextDelay(() => 0)).toBe(2000);
    expect(nextDelay(() => 0.9999)).toBe(2999);
    for (const goal of [6, 0]) {
      let x = goal === 6 ? 0 : 6;
      let steps = 0;
      while (x !== goal && steps < 100) {
        x = nextStep(x, goal);
        steps++;
      }
      expect(x).toBe(goal);
      expect(steps).toBeGreaterThanOrEqual(4);
      expect(steps).toBeLessThanOrEqual(12);
    }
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
