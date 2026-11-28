// SPDX-License-Identifier: AGPL-3.0-or-later
// /site — the employer's view (SPEC §9.7, F-26, F-30). The admin token lives only in this page's memory.
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type SiteInfoDto, type SiteStatusDto, type TeamStatusDto } from "../../api";
import { CLOTHING_CAV, WORKLOAD_M } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { Banner, Card, heatTone, LangSwitch, Live, Mark, RoleTabs, Status } from "../../ui/ui";

export default function Site() {
  const { t, num, dateTime } = useI18n();
  const [token, setToken] = useState("");
  const [entered, setEntered] = useState(false);
  const [info, setInfo] = useState<SiteInfoDto | null>(null);
  const [status, setStatus] = useState<SiteStatusDto | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState("");
  const [gone, setGone] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [i, s] = await Promise.all([api.siteInfo(), api.siteStatus()]);
      setInfo(i);
      setStatus(s);
    } catch {
      /* shown as missing data */
    }
  }, []);
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [refresh]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMessage({ tone: "info", text: ok });
      await refresh();
    } catch (e) {
      setMessage({ tone: "error", text: e instanceof ApiError && e.status === 401 ? t("site.error.token") : t("site.error.other") });
    }
  };

  return (
    <div className="page page-site">
      <RoleTabs />
      <header className="top">
        <div>
          <h1><Mark />{t("site.title")}{info ? `: ${info.name}` : ""}</h1>
          <p className="muted">{info?.site_code}</p>
        </div>
        <LangSwitch />
      </header>
      <main>
      {status?.demo ? <Banner tone="demo">{t("code.W-01")}</Banner> : null}
      {message ? <Banner tone={message.tone}>{message.text}</Banner> : null}
      {gone ? <Banner tone="error">{t("site.bankrupt.done")}</Banner> : null}

      <Card title={t("site.token.title")}>
        <form className="row" onSubmit={(e) => { e.preventDefault(); setEntered(token.length > 0); }}>
          <label className="grow">
            <span className="sr-only">{t("site.token.label")}</span>
            <input type="password" autoComplete="off" value={token} placeholder={t("site.token.label")} onChange={(e) => { setToken(e.target.value); setEntered(false); }} />
          </label>
          <button className="btn" type="submit">{t("site.token.use")}</button>
        </form>
        <p className="muted">{entered ? t("site.token.kept") : t("site.token.help")}</p>
      </Card>

      <Card title={t("site.stations")}>
        {info && info.stations.length === 0 ? <p>{t("site.stations.none")}</p> : null}
        <table className="table">
          <thead><tr><th>{t("site.col.station")}</th><th>{t("site.col.packets")}</th><th>{t("site.col.last")}</th><th>WBGT</th></tr></thead>
          <tbody>
            {info?.stations.map((s) => (
              <tr key={s.station_id}>
                <td><strong>{s.label}</strong> {status?.station?.id === s.station_id && status.station.fresh ? <Live /> : null}<br /><span className="mono muted">{s.station_id}</span></td>
                <td>{s.packets ?? "—"}</td>
                <td>{s.last_time ? dateTime(s.last_time) : "—"}</td>
                <td>{status?.station?.id === s.station_id && status.station.fresh && status.wbgt5 !== null ? `${num(status.wbgt5)} °C` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title={t("site.teams")}>
        {status?.teams.length === 0 ? <p className="muted">{t("board.noteams")}</p> : null}
        {status?.teams.map((team) => <TeamEditor key={team.team_id} team={team} disabled={!entered} onSave={(body) => act(() => api.putTeam(token, team.team_id, body), t("site.saved"))} />)}
        <div className="card-foot">
          <button className="btn" type="button" disabled={!entered} onClick={() => act(() => api.resetDemo(token), t("site.reset.done"))}>{t("site.reset")}</button>
          <p className="muted">{t("site.reset.help")}</p>
        </div>
      </Card>

      <Card title={t("site.bankrupt.title")} className="card-danger">
        <p>{t("site.bankrupt.help")}</p>
        <div className="danger-act">
          <label>
            {t("site.bankrupt.type")}
            <input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <button
            className="btn btn-danger btn-huge" type="button" disabled={!entered || confirm !== "FALIT"}
            onClick={() => act(async () => { await api.bankrupt(token); setGone(true); setConfirm(""); }, t("site.bankrupt.done"))}
          >
            {t("site.bankrupt.button")}
          </button>
        </div>
      </Card>
      </main>
    </div>
  );
}

function TeamEditor({ team, disabled, onSave }: { team: TeamStatusDto; disabled: boolean; onSave: (body: { name: string; workload: string; clothing: string; acclimatized: boolean }) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(team.name);
  const [workload, setWorkload] = useState(team.workload);
  const [clothing, setClothing] = useState(team.clothing);
  const [acclimatized, setAcclimatized] = useState(team.acclimatized);
  return (
    <form className="team-edit" onSubmit={(e) => { e.preventDefault(); onSave({ name, workload, clothing, acclimatized }); }}>
      <p className="team-edit-head">
        <strong>{team.name}</strong>
        <Status tone={heatTone(team.state)}>{t(team.message_key)}</Status>
        {team.state === "RED" && team.work_min !== null ? <span className="muted">{t("board.regime", { work: team.work_min, rest: team.rest_min ?? 0 })}</span> : null}
      </p>
      <label>{t("site.team.name")}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
      <label>{t("decl.workload")}
        <select value={workload} onChange={(e) => setWorkload(e.target.value)}>{Object.keys(WORKLOAD_M).map((w) => <option key={w} value={w}>{t(`workload.${w}`)}</option>)}</select>
      </label>
      <label>{t("decl.clothing")}
        <select value={clothing} onChange={(e) => setClothing(e.target.value)}>{Object.keys(CLOTHING_CAV).map((c) => <option key={c} value={c}>{t(`clothing.${c}`)}</option>)}</select>
      </label>
      <label className="check"><input type="checkbox" checked={acclimatized} onChange={(e) => setAcclimatized(e.target.checked)} /> {t("decl.acclimatized")}</label>
      <button className="btn" type="submit" disabled={disabled}>{t("common.save")}</button>
    </form>
  );
}
