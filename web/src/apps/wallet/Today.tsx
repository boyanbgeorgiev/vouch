// SPDX-License-Identifier: AGPL-3.0-or-later
// "Today" (F-17, F-18): dose, LEX,8h, the newest LAeq, the heat status of the shift's station, sync, shift buttons.
import { useEffect, useState } from "react";
import { api, type SiteInfoDto, type SiteStatusDto } from "../../api";
import { CLOTHING_CAV, WORKLOAD_M, type Clothing, type Workload } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { Banner, Card, Gauge, heatTone, Live, PhaseBar, Status, StatusField, Term, type Tone, useTween } from "../../ui/ui";
import { dustFor } from "./dust";
import { endShift, parseStationSticker, startShift } from "./logic";
import { phoneEstimate, soundIsFresh } from "./soundPreview";
import { Scanner } from "./Scanner";
import type { Decl } from "./store";
import { useWallet } from "./useWallet";

const BAND_TONE: Record<string, Tone> = { green: "green", yellow: "yellow", orange: "orange", red: "red" };

export function Today() {
  const { t, num, time, date } = useI18n();
  const { today, sound, run, lastSync, invalid, demoOffsetC, syncNow } = useWallet();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const dose = today.dosePercent;
  const heat = today.heat;
  const st = heat?.status;
  const wbgtNow = heat && heat.wbgt !== null ? heat.wbgt + demoOffsetC : null;
  // the reading moves to a new value; the exact value is what a screen reader hears
  const doseShown = useTween(dose);
  // A-06: an UNCALIBRATED badge's numbers are estimates from its dBFS
  const approx = today.estimated ? "≈ " : "";
  const wbgtShown = useTween(wbgtNow);

  if (starting) return <StartShift onDone={() => setStarting(false)} />;

  const age = (unix: number | null) => (unix === null ? t("today.sync.never") : t("today.sync.ago", { s: Math.max(0, now - unix) }));
  const sending = (unix: number | null) => unix !== null && now - unix <= 90;
  const phaseLen = st?.phase === "WORK" ? st.workMin : st?.restMin;

  return (
    <>
      {error ? <Banner tone="error">{t(`wallet.error.${error}`)}</Banner> : null}
      {today.shift ? (
        <p className="shiftbar"><Live /> <strong>{t("today.running")}</strong> <span>{t("today.since", { at: time(today.shift.tStart) })} · {today.shift.siteCode}</span></p>
      ) : null}
      {today.demo && today.uncalibrated ? (
        <Card title={t("today.sound.live")}>
          {sound && sound.badgeId === today.badgeId && soundIsFresh(sound.time, now) ? (
            <>
              <p className="dust-now"><Live /> <strong>{sound.profile === 1 && !sound.clipped
                ? phoneEstimate(sound.dbfs, t) : `${num(sound.dbfs, 1)} dBFS`}</strong></p>
              {sound.profile === 1 && !sound.clipped
                ? <p className="muted">{t("today.sound.raw", { value: num(sound.dbfs, 1) })}</p> : null}
              {sound.clipped ? <p>{t("today.sound.clip")}</p> : null}
              <p className="muted">{t(sound.profile === 1 && !sound.clipped ? "today.sound.note" : "today.sound.digital")}</p>
            </>
          ) : today.levelDbfs !== null ? (
            // no live preview: the newest signed record's level, the same comparison with a phone
            <>
              <p className="dust-now"><strong>{phoneEstimate(today.levelDbfs, t)}</strong></p>
              <p className="muted">{t("today.sound.raw", { value: num(today.levelDbfs, 1) })} · {t("today.sound.signed")}</p>
              <p className="muted">{t("today.sound.note")}</p>
            </>
          ) : <p>{t("today.sound.wait")}</p>}
        </Card>
      ) : null}
      <Card title={t("today.noise")} className="card-dose">
        {today.shift ? (
          <div aria-live="polite">
            <div className="dose-value"><span aria-hidden="true">{doseShown === null ? "—" : `${approx}${num(doseShown, 0)} %`}</span><span className="sr-only">{dose === null ? "—" : `${approx}${num(dose, 0)} %`}</span></div>
            <Gauge value={dose} tone={today.band ? BAND_TONE[today.band]! : "grey"} label={t("today.dose.bar", { pct: dose === null ? 0 : Math.round(dose) })} mark="100 %" />
            {today.band ? <StatusField tone={BAND_TONE[today.band]!} title={t(`noise.band.${today.band}`)} /> : today.soundless ? (
              <StatusField tone="grey" title={t("today.nosound")}><p>{t("today.nosound.mic")}</p></StatusField>
            ) : <StatusField tone="grey" title={t("today.nodata")} />}
            <dl className="facts">
              <div><dt>LEX,8h</dt><dd>{today.lex8h === null ? "—" : `${approx}${num(today.lex8h)} dB(A)`}</dd></div>
              <div><dt>{t("today.laeq")}</dt><dd>{today.laeqNow === null ? "—" : <Status tone={BAND_TONE[today.laeqBand ?? "green"]!}>{`${approx}${num(today.laeqNow)} dB(A)`}</Status>}</dd></div>
            </dl>
            {today.estimated ? <p className="muted">{t("today.estimate.note")}</p> : null}
            <Term label={t("today.dose.what")} help={t("today.dose.help")} />
          </div>
        ) : (
          <p>{t("today.noshift")}</p>
        )}
      </Card>

      {today.shift && st ? (
        <Card title={t("today.heat")}>
          <div aria-live="polite" className="heat-row">
            <div className="heat-wbgt"><span aria-hidden="true">{wbgtShown === null ? "—" : `${num(wbgtShown)} °C`}</span><span className="sr-only">{wbgtNow === null ? "—" : `${num(wbgtNow)} °C`}</span><span className="heat-unit"> WBGT</span></div>
            <StatusField tone={heatTone(st.state)} title={t(st.messageKey)} aside={st.state === "RED" && st.workMin !== null ? `${st.workMin} / ${st.restMin ?? 0}` : undefined}>
              {st.state === "RED" && st.workMin !== null ? (
                <>
                  <p className="field-text">{t("board.regime", { work: st.workMin, rest: st.restMin ?? 0 })}</p>
                  {st.phase ? (
                    <p className="field-phase">
                      <strong>{t(st.phase === "WORK" ? "board.phase.work" : "board.phase.rest", { min: st.phaseLeftMin ?? 0 })}</strong>
                      {phaseLen ? <PhaseBar part={1 - (st.phaseLeftMin ?? 0) / phaseLen} /> : null}
                    </p>
                  ) : null}
                </>
              ) : null}
            </StatusField>
            {demoOffsetC !== 0 ? <p className="muted">{t("board.offset", { c: num(demoOffsetC) })}</p> : null}
            <p className="muted">{t("today.station", { site: today.shift.siteCode, id: today.shift.stationId.slice(0, 6) })}</p>
            <p className="muted">{t("today.decl", { workload: t(`workload.${today.shift.decl.workload}`), clothing: t(`clothing.${today.shift.decl.clothing}`), acc: t(today.shift.decl.acclimatized ? "decl.acclimatized" : "decl.unacclimatized") })} · {t("code.I-02")}</p>
          </div>
        </Card>
      ) : null}

      {today.shift ? <SiteDust stationId={today.shift.stationId} /> : null}

      <Card title={t("today.sync")}>
        <dl className="facts">
          <div><dt>{t("device.badge")} {sending(today.lastBadgeTime) ? <Live /> : null}</dt><dd>{age(today.lastBadgeTime)}</dd></div>
          {today.shift ? <div><dt>{t("device.station")} {sending(today.lastStationTime) ? <Live /> : null}</dt><dd>{age(today.lastStationTime)}</dd></div> : null}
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

/** B-08: the station's dust signal as context of the site, refreshed with the site's public status. */
function SiteDust({ stationId }: { stationId: string }) {
  const { t, num, time } = useI18n();
  const [status, setStatus] = useState<SiteStatusDto | null>(null);
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    let alive = true;
    const pull = () => api.siteStatus().then((s) => { if (alive) { setStatus(s); setOffline(false); } }, () => alive && setOffline(true));
    void pull();
    const a = setInterval(pull, 5000);
    const b = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      alive = false;
      clearInterval(a);
      clearInterval(b);
    };
  }, []);
  const v = dustFor(status, stationId, now, offline);
  if (v.kind === "none") return null;
  return (
    <Card title={t("today.dust", { station: v.label })}>
      {v.kind === "reading" ? (
        <>
          <p className="dust-now"><Live /> <strong>{num(v.voMv, 0)} mV</strong>
            {v.estimate !== null ? <span> · {t("board.dust.estimate", { value: num(v.estimate, 0) })}</span> : null}
            {v.overRange ? <span> · {t("board.dust.range")}</span> : null}
          </p>
          <p className="muted">{t("board.dust.received", { time: time(v.measuredAt) })}</p>
        </>
      ) : (
        <p>{t(v.kind === "stale" ? "board.dust.stale" : "board.dust.invalid")}</p>
      )}
      <p className="muted">{t("today.dust.note")}</p>
    </Card>
  );
}
