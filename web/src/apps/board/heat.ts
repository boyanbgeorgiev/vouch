// SPDX-License-Identifier: AGPL-3.0-or-later
// The presenter's heat on the live board: Z adds 6 °C to the shown WBGT, step by step, X takes it back to what the
// station measures. Like demo_offset_c (Q-02) it lives only in the display, with the banner: the packets, the
// history and the wallets keep the measured values. The teams are worked out again with the same A-04 as the server.
import type { SiteStatusDto, TeamStatusDto } from "../../api";
import { teamStatus, type Clothing, type HeatState, type Workload } from "../../core/wbgt";

export const STEP_C = 6;
export const MAX_C = 18;
/** 0.5 °C a second: one Z takes 12 s, long enough to see each team change */
export const RATE_C_PER_S = 0.5;
export const TICK_MS = 100;

/** one tick of the ramp from `from` towards `goal` */
export function rampStep(from: number, goal: number): number {
  const d = (RATE_C_PER_S * TICK_MS) / 1000;
  const next = goal > from ? Math.min(goal, from + d) : Math.max(goal, from - d);
  return Math.round(next * 100) / 100;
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
