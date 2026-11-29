// SPDX-License-Identifier: AGPL-3.0-or-later
// "Passport" (F-20): the closed days. Details verify the day on the phone exactly as the doctor's page will.
import { useCallback, useEffect, useRef, useState } from "react";
import type { DayResult } from "../../core/bundle";
import { parseCert } from "../../core/cert";
import { estimateDbA } from "../../core/noise";
import { applyHolders, parseHolderCard } from "../../core/holder";
import { parsePacket, TYPE_BADGE } from "../../core/packet";
import { wbgt } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { Banner, Card, Chevron, Seal, Status } from "../../ui/ui";
import { verifyInWorker } from "../verify/client";
import { DayCard } from "../verify/DayCard";
import { useSimulated } from "../verify/labels";
import { addHolderCard, buildBundle, type HolderRow, holders, retryTimestamp } from "./logic";
import { Scanner } from "./Scanner";
import type { DayRow } from "./store";
import { useWallet } from "./useWallet";

export function Passport() {
  const { t } = useI18n();
  const { days } = useWallet();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <HolderPanel />
      {days.length === 0 ? <Card><p>{t("passport.empty")}</p></Card> : null}
      {days.map((day) => <DayRowCard key={day.day_id} day={day} open={open === day.day_id} onToggle={() => setOpen(open === day.day_id ? null : day.day_id)} />)}
    </>
  );
}

/** H-F-04: the holder card of the paired badge. Without it the doctor sees W-15 on every day. */
function HolderPanel() {
  const { t, date } = useI18n();
  const { deps, run } = useWallet();
  const [row, setRow] = useState<HolderRow | null | undefined>(undefined);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const pairing = await deps.store.getPairing();
    setRow(pairing ? (await holders(deps))[pairing.device_id] ?? null : null);
  }, [deps]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async (value: string) => {
    setBusy(true);
    const err = await run((d) => addHolderCard(d, value));
    setBusy(false);
    setError(err);
    if (!err) {
      setText("");
      setScanning(false);
      await load();
    }
  };
  const onScan = (value: string) => {
    if (!parseHolderCard(value)) {
      setError("not_holder_card");
      return false;
    }
    void save(value);
    return true;
  };

  if (row === undefined) return null;
  if (row) {
    return (
      <Card title={t("holder.title")} className="holder">
        <div className="proof">
          <span className="proof-mark" aria-hidden="true">✓</span>
          <div>
            <p className="proof-what">{t("holder.ok", { name: row.name, issuer: row.issuer, date: date(row.issued_at) })}</p>
            <p className="muted">{t("holder.keep")}</p>
          </div>
        </div>
      </Card>
    );
  }
  return (
    <Card title={t("holder.title")} className="holder">
      <Banner tone="warn">{t("holder.missing")}</Banner>
      {error ? <Banner tone="error">{t(`wallet.error.${error}`)}</Banner> : null}
      {scanning ? (
        <Scanner onText={onScan} hint={t("holder.scan.hint")} />
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setScanning(true)}>{t("holder.scan")}</button>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void save(text); }}>
        <label>{t("holder.paste")}
          <input value={text} onChange={(e) => setText(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="PSPH1.…" />
        </label>
        <button type="submit" className="btn" disabled={busy || !text.trim()}>{busy ? t("common.loading") : t("holder.save")}</button>
      </form>
    </Card>
  );
}

function DayRowCard({ day, open, onToggle }: { day: DayRow; open: boolean; onToggle: () => void }) {
  const { t, num, time, date } = useI18n();
  const { run } = useWallet();
  const s = day.summary;
  const coverage = s ? Object.values(s.coverage) : [];
  // the seal is pressed on when the timestamp arrives while this row is on the screen, and only then
  const was = useRef(day.status);
  const [stamped, setStamped] = useState(false);
  useEffect(() => {
    if (was.current === "closing" && day.status === "sealed") setStamped(true);
    was.current = day.status;
  }, [day.status]);
  return (
    <Card className="dayrow">
      <button type="button" className="dayrow-head" aria-expanded={open} onClick={onToggle}>
        <span className="dayrow-when">
          <strong>{date(day.t_start)}</strong> <span className="muted">{time(day.t_start)}–{time(day.t_end)} · {day.decl.site_code}</span>
        </span>
        <span className="dayrow-end">
          {day.status === "closing" ? <Status tone="grey">{t("passport.closing")}</Status> : null}
          {day.status === "sealed" ? <span className={stamped ? "seal-in" : undefined}><Seal>{t("passport.sealed", { tsa: day.tsa.map((x) => t(`tsa.${x.tsa}`)).join(", ") })}</Seal></span> : null}
          {day.status === "sealed_no_tsa" ? <Seal none>{t("passport.no_tsa")}</Seal> : null}
          {day.status !== "closing" ? <Chevron open={open} /> : null}
        </span>
      </button>
      {s ? (
        <dl className="facts">
          <div><dt>{t("sum.dose")}</dt><dd>{s.dosePercent === null ? "—" : `${s.estimated ? "≈ " : ""}${num(s.dosePercent, 0)} %`}</dd></div>
          <div><dt>{t("sum.wbgt_max")}</dt><dd>{s.maxWbgt === null ? "—" : `${num(s.maxWbgt)} °C`}</dd></div>
          <div><dt>{t("passport.packets")}</dt><dd>{day.leaf_count}</dd></div>
          <div><dt>{t("verify.tech.coverage")}</dt><dd>{coverage.length ? `${num(Math.min(...coverage), 0)} %` : "—"}</dd></div>
        </dl>
      ) : null}
      {day.status === "sealed_no_tsa" && day.leaf_count > 0 ? (
        <button type="button" className="btn" onClick={() => void run((d) => retryTimestamp(d, day.day_id))}>{t("passport.retry")}</button>
      ) : null}
      {open && day.status !== "closing" ? <DayDetails day={day} /> : null}
    </Card>
  );
}

interface Series {
  laeq: [number, number][];
  wbgt: [number, number][];
}

function DayDetails({ day }: { day: DayRow }) {
  const { t } = useI18n();
  const { deps } = useWallet();
  const [result, setResult] = useState<DayResult | null>(null);
  const [demo, setDemo] = useState(false);
  const [series, setSeries] = useState<Series | null>(null);
  const [failed, setFailed] = useState(false);
  const [holderName, setHolderName] = useState<string | null>(null);
  const simulated = useSimulated(result?.devices.map((d) => d.deviceId) ?? []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const rows = await deps.store.packetsByHash(day.leaves);
      const out: Series = { laeq: [], wbgt: [] };
      const outdoor = new Map<string, boolean>();
      const uncalibrated = new Map<string, boolean>();
      for (const r of rows) {
        const v = parsePacket(r.raw).values;
        if (r.type === TYPE_BADGE) {
          if (!uncalibrated.has(r.device_id)) {
            const c = await deps.store.getCert(r.device_id);
            uncalibrated.set(r.device_id, c ? parseCert(c.raw).uncalibrated : false);
          }
          // A-06: an UNCALIBRATED badge's dBFS goes on the dB(A) chart as its estimate
          if (!Number.isNaN(v[0])) out.laeq.push([r.time, uncalibrated.get(r.device_id) ? estimateDbA(v[0]) : v[0]]);
        } else {
          if (!outdoor.has(r.device_id)) {
            const c = await deps.store.getCert(r.device_id);
            outdoor.set(r.device_id, c ? parseCert(c.raw).outdoor : false);
          }
          const w = wbgt(v[0], v[1], v[2], outdoor.get(r.device_id)!);
          if (!Number.isNaN(w)) out.wbgt.push([r.time, w]);
        }
      }
      out.laeq.sort((a, b) => a[0] - b[0]);
      out.wbgt.sort((a, b) => a[0] - b[0]);
      if (alive) setSeries(out);
      // the worker's own card confirms the holder on the phone; the doctor types the name instead
      const name = (await holders(deps))[day.badge_id]?.name ?? null;
      const verified = applyHolders(await verifyInWorker(await buildBundle(deps, [day.day_id])), deps.rootPub, name);
      if (alive) {
        setHolderName(name);
        setResult(verified.days[0] ?? null);
        setDemo(verified.demo);
      }
    })().catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [day, deps]);

  return (
    <div className="day-details">
      {failed ? <Banner tone="error">{t("wallet.error.unexpected")}</Banner> : null}
      {series ? (
        <>
          <Chart label={t("passport.chart.laeq")} unit="dB(A)" points={series.laeq} mark={85} />
          <Chart label={t("passport.chart.wbgt")} unit="°C" points={series.wbgt} />
        </>
      ) : null}
      {result ? <DayCard day={result} demo={demo} simulated={simulated} holderName={holderName} /> : !failed ? <p role="status">{t("verify.loading")}</p> : null}
    </div>
  );
}

/** A small line chart with its range in words, so it also reads without seeing the line. */
function Chart({ label, unit, points, mark }: { label: string; unit: string; points: [number, number][]; mark?: number }) {
  const { t, num } = useI18n();
  if (points.length < 2) return null;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  let [y0, y1] = [Math.min(...ys, mark ?? Infinity), Math.max(...ys, mark ?? -Infinity)];
  if (y1 - y0 < 1) [y0, y1] = [y0 - 0.5, y1 + 0.5];
  const W = 300, H = 80, P = 4;
  const x = (v: number) => P + ((v - x0) / Math.max(1, x1 - x0)) * (W - 2 * P);
  const y = (v: number) => H - P - ((v - y0) / (y1 - y0)) * (H - 2 * P);
  const summary = t("passport.chart.range", { label, min: num(Math.min(...ys)), max: num(Math.max(...ys)), unit });
  return (
    <figure className="chart">
      <figcaption>{summary}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} preserveAspectRatio="none">
        {mark !== undefined ? <line x1={P} x2={W - P} y1={y(mark)} y2={y(mark)} className="chart-mark" /> : null}
        <polyline points={points.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ")} className="chart-line" />
      </svg>
    </figure>
  );
}
