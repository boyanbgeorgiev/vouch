// SPDX-License-Identifier: AGPL-3.0-or-later
// The presenter's heat on the live board: Z adds 6 °C to the shown WBGT in uneven steps, X takes 3 °C off the same
// way, never below what the station measures. It lives only in this screen and has no banner, so the presenter says it aloud:
// the packets, the history and the wallets keep the measured values. The teams are worked out again with the same
// A-04 as the server.
import type { SiteStatusDto, TeamStatusDto } from "../../api";
import { teamStatus, type Clothing, type HeatState, type Workload } from "../../core/wbgt";

export const STEP_C = 6;
/** what X takes off, down to no extra at all */
export const DOWN_C = 3;
export const MAX_C = 18;

/** the wait before the next step: 2 to 3 s, like a station that reports when it has something new */
export function nextDelay(rand: () => number = Math.random): number {
  return 2000 + Math.floor(rand() * 1000);
}

/** one step from `from` towards `goal`: 0.5 to 1.5 °C, never past the goal, to a tenth of a degree */
export function nextStep(from: number, goal: number, rand: () => number = Math.random): number {
  const d = Math.round((0.5 + rand()) * 10) / 10;
  const next = goal > from ? Math.min(goal, from + d) : Math.max(goal, from - d);
  return Math.round(next * 10) / 10;
}

/** the teams as the server would give them with `extra` °C more; `previous` keeps each team's last state for the
 * 0.3 °C hysteresis and is emptied when the extra is gone, so the server's answer takes over again */
export function withExtraHeat(status: SiteStatusDto, extra: number, now: number, previous: Map<string, HeatState>): TeamStatusDto[] {
  if (extra === 0 || status.wbgt5 === null || !status.station?.fresh) {
    previous.clear();
    return status.teams;
  }
  return status.teams.map((team) => {
    const s = teamStatus({
      w5: status.wbgt5, workload: team.workload as Workload, clothing: team.clothing as Clothing, acclimatized: team.acclimatized,
      demoOffsetC: status.demo_offset_c + extra, now, timeScale: status.time_scale, fresh: true,
      previous: previous.get(team.team_id) ?? (team.state as HeatState),
    });
    previous.set(team.team_id, s.state);
    return { ...team, state: s.state, w_eff: s.wEff, work_min: s.workMin, rest_min: s.restMin, phase: s.phase,
      phase_left_min: s.phaseLeftMin, message_key: s.messageKey };
  });
}
