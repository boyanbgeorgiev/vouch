// SPDX-License-Identifier: AGPL-3.0-or-later
// /board — the foreman's screen (SPEC §9.5, F-25). Teams, never people. No data is GREY, never GREEN.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type SiteInfoDto, type SiteStatusDto, type TeamStatusDto } from "../../api";
import type { HeatState } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { onTour, TOUR } from "../../tour/mode";
import { Banner, heatTone, LangSwitch, Live, Mark, PhaseBar, RoleTabs, Status, useTween } from "../../ui/ui";
import { DOWN_C, MAX_C, nextDelay, nextStep, STEP_C, withExtraHeat } from "./heat";

const WORKLOAD_ICON: Record<string, string> = { rest: "○", light: "◔", moderate: "◑", heavy: "◕", very_heavy: "●" };

export default function Board() {
  const { t, num, time } = useI18n();
  const [status, setStatus] = useState<SiteStatusDto | null>(null);
  const [info, setInfo] = useState<SiteInfoDto | null>(null);
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let alive = true;
    // status and info together, so that "no stations" after a bankruptcy shows in the same refresh
    const pull = async () => {
      try {
        const [s, i] = await Promise.all([api.siteStatus(), api.siteInfo()]);
        if (!alive) return;
        setStatus(s);
        setInfo(i);
        setOffline(false);
      } catch {
        if (alive) setOffline(true);
      }
    };
    pull();
    const a = setInterval(pull, 2000);
    const c = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    const off = onTour(pull); // D-14: the walk-through's readings changed: show them now, not in 2 s
    return () => {
      alive = false;
      off();
      clearInterval(a);
      clearInterval(c);
    };
  }, []);

  // Z / X: the presenter's heat (heat.ts). Not in the walk-through, which has its own panel.
  const [goal, setGoal] = useState(0);
  const [extra, setExtra] = useState(0);
  const previous = useRef(new Map<string, HeatState>());
  useEffect(() => {
    if (TOUR) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable)) return;
      // by position, so that a Bulgarian layout works too
      if (e.code === "KeyZ") setGoal((g) => Math.min(MAX_C, g + STEP_C));
      else if (e.code === "KeyX") setGoal((g) => Math.max(0, g - DOWN_C));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (extra === goal) return;
    const id = setTimeout(() => setExtra((x) => nextStep(x, goal)), nextDelay());
    return () => clearTimeout(id);
  }, [extra, goal]);
  const teams = useMemo(() => (status ? withExtraHeat(status, extra, now, previous.current) : []), [status, extra, now]);

  const fresh = !offline && !!status?.station?.fresh && status.wbgt5 !== null;
  const noStations = !!info && info.stations.length === 0;
  const age = status?.station ? Math.max(0, now - status.station.last_time) : null;
  const offset = (status?.demo_offset_c ?? 0) + extra;
  const wbgt = fresh ? status!.wbgt5! + offset : null;
  const wbgtShown = useTween(wbgt, 600);
  // the dust of the station that gives the heat first, then any other station's
  const dust = [...(status?.dust ?? [])].sort((a, b) => Number(b.station_id === status?.station?.id) - Number(a.station_id === status?.station?.id));

  return (
    <div className={`board ${fresh ? "" : "board-grey"}`}>
      <RoleTabs />
      <header className="board-top">
        <h1><Mark light />{info?.name ?? t("board.title")}</h1>
        <div className="board-clock" aria-label={t("board.clock")}>{time(now)}</div>
        <LangSwitch />
      </header>
      {status?.demo ? <Banner tone="demo">{t("code.W-01")}</Banner> : null}
      {status && status.demo_offset_c !== 0 ? <Banner tone="warn">{t("board.offset", { c: num(status.demo_offset_c) })}</Banner> : null}

      {!fresh ? (
        <main className="board-nodata" aria-live="polite">
          <Status tone="grey" big>{noStations ? t("board.nodata.bankrupt") : t("status.grey")}</Status>
          {offline ? <p>{t("board.offline")}</p> : null}
          {age !== null && !noStations ? <p>{t("board.last", { s: age })}</p> : null}
          {dust.length > 0 ? <DustNow rows={dust} offline={offline} now={now} /> : null}
        </main>
      ) : (
        <main className="board-main">
          <section className="board-wbgt" aria-live="polite">
            <p className="board-label">{t("today.heat")} · WBGT</p>
            <div className="wbgt-value"><span aria-hidden="true">{num(wbgtShown)}</span><span className="sr-only">{num(wbgt)}</span><small> °C</small></div>
            <p className="board-station"><Live /> {status!.station!.label} · {t("board.last", { s: age ?? 0 })}</p>
            <DustNow rows={dust} offline={offline} now={now} />
          </section>
          <section className="board-teams" aria-live="polite">
            {teams.length === 0 ? <p className="muted">{t("board.noteams")}</p> : null}
            {teams.map((team) => <TeamRow key={team.team_id} team={team} />)}
          </section>
        </main>
      )}
      <footer className="board-foot">
        <p className="board-note">{t("board.foot")} · {t("common.disclaimer")}</p>
      </footer>
    </div>
  );
}

type DustRow = NonNullable<SiteStatusDto["dust"]>[number];

/** B-08: the station's dust under the heat, a second and smaller number. An optical signal, not PM2.5; a reading
 * older than 30 s is not shown as a number. */
function DustNow({ rows, offline, now }: { rows: DustRow[]; offline: boolean; now: number }) {
  const { t, num, time } = useI18n();
  return (
    <section className="board-dust-now" aria-label={t("board.dust.title")}>
      <p className="board-label">{t("board.dust.title")}</p>
      {rows.length === 0 ? <p className="board-station">{t("board.dust.wait")}</p> : null}
      {rows.map((d) => {
        const fresh = !offline && d.fresh && now - d.measured_at <= 30;
        const value = fresh && d.vo_mv !== null ? d.vo_mv : null;
        return (
          <div key={d.station_id} className="board-dust-row">
            <div className="dust-value">{value === null ? "—" : num(value, 0)}<small> mV</small></div>
            <p className="board-station">
              {rows.length > 1 ? <><strong>{d.label}</strong> · </> : null}
              {!fresh ? t("board.dust.stale") : d.vo_mv === null ? t("board.dust.invalid") : (
                <>
                  {d.estimate_ug_m3 !== null ? <>{t("board.dust.estimate", { value: num(d.estimate_ug_m3, 0) })} · </> : null}
                  {d.over_range ? <>{t("board.dust.range")} · </> : null}
                  {t("board.dust.received", { time: time(d.received_at) })}
                </>
              )}
            </p>
          </div>
        );
      })}
    </section>
  );
}

function TeamRow({ team }: { team: TeamStatusDto }) {
  const { t } = useI18n();
  const tone = heatTone(team.state);
  const regime = team.state === "RED" && team.work_min !== null;
  const phaseLen = team.phase === "WORK" ? team.work_min : team.rest_min;
  return (
    <article className={`team tone-bg-${tone}${regime ? " team-timed" : ""}`}>
      <div className="team-name">
        <span className="team-icon" aria-hidden="true">{WORKLOAD_ICON[team.workload] ?? "○"}</span>
        <div>
          <strong>{team.name}</strong>
          <span className="team-sub">
            {t(`workload.${team.workload}`)} · {t(team.acclimatized ? "decl.acclimatized" : "decl.unacclimatized")}
          </span>
        </div>
      </div>
      <div className="team-state">
        <Status tone={tone} big>{t(team.message_key)}</Status>
        {regime ? <p className="team-regime">{t("board.regime", { work: team.work_min!, rest: team.rest_min ?? 0 })}</p> : null}
      </div>
      {regime ? <div className="team-split" aria-hidden="true">{team.work_min} / {team.rest_min ?? 0}</div> : null}
      {regime && team.phase ? (
        <p className="team-phase">
          <strong>{t(team.phase === "WORK" ? "board.phase.work" : "board.phase.rest", { min: team.phase_left_min ?? 0 })}</strong>
          {phaseLen ? <PhaseBar part={1 - (team.phase_left_min ?? 0) / phaseLen} /> : null}
        </p>
      ) : null}
    </article>
  );
}
