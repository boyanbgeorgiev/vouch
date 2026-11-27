// SPDX-License-Identifier: AGPL-3.0-or-later
// "Today" (F-17, F-18): dose, LEX,8h, the newest LAeq, the heat status of the shift's station, sync, shift buttons.
import { useEffect, useState } from "react";
import { api, type SiteInfoDto } from "../../api";
import { CLOTHING_CAV, WORKLOAD_M, type Clothing, type Workload } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { Banner, Card, heatTone, Status, Term, type Tone } from "../../ui/ui";
import { endShift, parseStationSticker, startShift } from "./logic";
import { Scanner } from "./Scanner";
import type { Decl } from "./store";
import { useWallet } from "./useWallet";

const BAND_TONE: Record<string, Tone> = { green: "green", yellow: "yellow", orange: "orange", red: "red" };

export function Today() {
  const { t, num, time, date } = useI18n();
  const { today, run, lastSync, invalid, demoOffsetC, syncNow } = useWallet();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  if (starting) return <StartShift onDone={() => setStarting(false)} />;

  const dose = today.dosePercent;
  const heat = today.heat;
  const st = heat?.status;
  const age = (unix: number | null) => (unix === null ? t("today.sync.never") : t("today.sync.ago", { s: Math.max(0, now - unix) }));

  return (
    <>
      {error ? <Banner tone="error">{t(`wallet.error.${error}`)}</Banner> : null}
      <Card title={t("today.noise")} className="card-dose">
        {today.shift ? (
          <div aria-live="polite">
            <div className="dose-value">{dose === null ? "—" : `${num(dose, 0)} %`}</div>
            <div className="dose-bar" role="img" aria-label={t("today.dose.bar", { pct: dose === null ? 0 : Math.round(dose) })}>
              <div className={`dose-fill tone-bg-${today.band ? BAND_TONE[today.band] : "grey"}`} style={{ width: `${Math.min(100, dose ?? 0)}%` }} />
            </div>
            {today.band ? <Status tone={BAND_TONE[today.band]!}>{t(`noise.band.${today.band}`)}</Status> : <Status tone="grey">{t("today.nodata")}</Status>}
            <dl className="facts">
              <div><dt>LEX,8h</dt><dd>{today.lex8h === null ? "—" : `${num(today.lex8h)} dB(A)`}</dd></div>
              <div><dt>{t("today.laeq")}</dt><dd>{today.laeqNow === null ? "—" : <Status tone={BAND_TONE[today.laeqBand ?? "green"]!}>{`${num(today.laeqNow)} dB(A)`}</Status>}</dd></div>
            </dl>
            <Term label={t("today.dose.what")} help={t("today.dose.help")} />
          </div>
        ) : (
          <p>{t("today.noshift")}</p>
        )}
      </Card>

      {today.shift && st ? (
        <Card title={t("today.heat")}>
          <div aria-live="polite">
            <p className="muted">{t("today.station", { site: today.shift.siteCode, id: today.shift.stationId.slice(0, 6) })}</p>
            <div className="heat-row">
              <div className="heat-wbgt">{heat.wbgt === null ? "—" : `${num(heat.wbgt + demoOffsetC)} °C`}<span> WBGT</span></div>
              <Status tone={heatTone(st.state)} big>{t(st.messageKey)}</Status>
            </div>
            {st.state === "RED" && st.workMin !== null ? (
              <p>
                {t("board.regime", { work: st.workMin, rest: st.restMin ?? 0 })}
                {st.phase ? <strong> · {t(st.phase === "WORK" ? "board.phase.work" : "board.phase.rest", { min: st.phaseLeftMin ?? 0 })}</strong> : null}
              </p>
            ) : null}
            {demoOffsetC !== 0 ? <p className="muted">{t("board.offset", { c: num(demoOffsetC) })}</p> : null}
            <p className="muted">{t("today.decl", { workload: t(`workload.${today.shift.decl.workload}`), clothing: t(`clothing.${today.shift.decl.clothing}`), acc: t(today.shift.decl.acclimatized ? "decl.acclimatized" : "decl.unacclimatized") })} · {t("code.I-02")}</p>
          </div>
        </Card>
      ) : null}

      <Card title={t("today.sync")}>
        <dl className="facts">
          <div><dt>{t("device.badge")}</dt><dd>{age(today.lastBadgeTime)}</dd></div>
          {today.shift ? <div><dt>{t("device.station")}</dt><dd>{age(today.lastStationTime)}</dd></div> : null}
          <div><dt>{t("today.sync.server")}</dt><dd>{lastSync === null ? t("today.sync.never") : time(lastSync)}</dd></div>
        </dl>
        {invalid > 0 ? <p className="muted">{t("today.sync.invalid", { n: invalid })}</p> : null}
        <button type="button" className="btn" onClick={() => void syncNow()}>{t("today.sync.now")}</button>
      </Card>

      {today.shift ? (
        <button type="button" className="btn btn-primary btn-huge" onClick={async () => setError(await run((d) => endShift(d, date(today.shift!.tStart))))}>
          {t("today.end")}
        </button>
      ) : (
        <button type="button" className="btn btn-primary btn-huge" onClick={() => setStarting(true)}>{t("today.start")}</button>
      )}
      {today.shift ? <p className="muted">{t("today.started", { at: time(today.shift.tStart) })}</p> : null}
    </>
  );
}

function StartShift({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { run } = useWallet();
  const [stationId, setStationId] = useState<string | null>(null);
  const [stations, setStations] = useState<SiteInfoDto["stations"]>([]);
  const [decl, setDecl] = useState<Decl>({ workload: "moderate", clothing: "work", acclimatized: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.siteInfo().then((i) => setStations(i.stations)).catch(() => undefined);
  }, []);

  const onScan = (text: string) => {
    const s = parseStationSticker(text);
    if (!s) {
      setError("not_station_sticker");
      return false;
    }
    setError(null);
    setStationId(s.stationId);
    return true;
  };

  return (
    <>
      <div className="row">
        <h2 className="grow">{t("shift.title")}</h2>
        <button type="button" className="btn" onClick={onDone}>{t("common.back")}</button>
      </div>
      {error ? <Banner tone="error">{t(`wallet.error.${error}`)}</Banner> : null}
      {stationId === null ? (
        <>
          <Card title={t("shift.scan")}><Scanner onText={onScan} hint={t("shift.scan.hint")} /></Card>
          {stations.length > 0 ? (
            <Card title={t("shift.pick")}>
              <p className="muted">{t("shift.pick.help")}</p>
              {stations.map((s) => (
                <button key={s.station_id} type="button" className="btn btn-block" onClick={() => setStationId(s.station_id)}>
                  {s.label} <span className="mono muted">{s.station_id.slice(0, 6)}…</span>
                </button>
              ))}
            </Card>
          ) : null}
        </>
      ) : (
        <Card title={t("shift.decl")}>
          <p className="muted">{t("shift.decl.help")}</p>
          <form onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const err = await run((d) => startShift(d, stationId, decl));
            setBusy(false);
            if (err) setError(err);
            else onDone();
          }}>
            <label>{t("decl.workload")}
              <select value={decl.workload} onChange={(e) => setDecl({ ...decl, workload: e.target.value as Workload })}>
                {(Object.keys(WORKLOAD_M) as Workload[]).filter((w) => w !== "rest").map((w) => <option key={w} value={w}>{t(`workload.${w}`)}</option>)}
              </select>
            </label>
            <label>{t("decl.clothing")}
              <select value={decl.clothing} onChange={(e) => setDecl({ ...decl, clothing: e.target.value as Clothing })}>
                {(Object.keys(CLOTHING_CAV) as Clothing[]).map((c) => <option key={c} value={c}>{t(`clothing.${c}`)}</option>)}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={decl.acclimatized} onChange={(e) => setDecl({ ...decl, acclimatized: e.target.checked })} /> {t("decl.acclimatized.ask")}
            </label>
            <button type="submit" className="btn btn-primary btn-huge" disabled={busy}>{busy ? t("common.loading") : t("today.start")}</button>
          </form>
        </Card>
      )}
    </>
  );
}
