// SPDX-License-Identifier: AGPL-3.0-or-later
// "Passport" (F-20): the closed days. Details verify the day on the phone exactly as the doctor's page will.
import { useEffect, useState } from "react";
import type { DayResult } from "../../core/bundle";
import { parseCert } from "../../core/cert";
import { parsePacket, TYPE_BADGE } from "../../core/packet";
import { wbgt } from "../../core/wbgt";
import { useI18n } from "../../i18n";
import { Banner, Card, Status } from "../../ui/ui";
import { verifyInWorker } from "../verify/client";
import { DayCard } from "../verify/DayCard";
import { useSimulated } from "../verify/labels";
import { buildBundle, retryTimestamp } from "./logic";
import type { DayRow } from "./store";
import { useWallet } from "./useWallet";

export function Passport() {
  const { t } = useI18n();
  const { days } = useWallet();
  const [open, setOpen] = useState<string | null>(null);
  if (days.length === 0) return <Card><p>{t("passport.empty")}</p></Card>;
  return (
    <>
      {days.map((day) => <DayRowCard key={day.day_id} day={day} open={open === day.day_id} onToggle={() => setOpen(open === day.day_id ? null : day.day_id)} />)}
    </>
  );
}

function DayRowCard({ day, open, onToggle }: { day: DayRow; open: boolean; onToggle: () => void }) {
  const { t, num, time, date } = useI18n();
  const { run } = useWallet();
  const s = day.summary;
  const coverage = s ? Object.values(s.coverage) : [];
  return (
    <Card className="dayrow">
      <button type="button" className="dayrow-head" aria-expanded={open} onClick={onToggle}>
        <span>
          <strong>{date(day.t_start)}</strong> <span className="muted">{time(day.t_start)}–{time(day.t_end)} · {day.decl.site_code}</span>
        </span>
        {day.status === "closing" ? <Status tone="grey">{t("passport.closing")}</Status> : null}
        {day.status === "sealed" ? <Status tone="green">{t("passport.sealed", { tsa: day.tsa.map((x) => t(`tsa.${x.tsa}`)).join(", ") })}</Status> : null}
        {day.status === "sealed_no_tsa" ? <Status tone="yellow">{t("passport.no_tsa")}</Status> : null}
      </button>
      {s ? (
        <dl className="facts">
          <div><dt>{t("sum.dose")}</dt><dd>{s.dosePercent === null ? "—" : `${num(s.dosePercent, 0)} %`}</dd></div>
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
  const simulated = useSimulated(result?.devices.map((d) => d.deviceId) ?? []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const rows = await deps.store.packetsByHash(day.leaves);
      const out: Series = { laeq: [], wbgt: [] };
      const outdoor = new Map<string, boolean>();
      for (const r of rows) {
        const v = parsePacket(r.raw).values;
        if (r.type === TYPE_BADGE) {
          if (!Number.isNaN(v[0])) out.laeq.push([r.time, v[0]]);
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
      const verified = await verifyInWorker(await buildBundle(deps, [day.day_id]));
      if (alive) {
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
      {result ? <DayCard day={result} demo={demo} simulated={simulated} /> : !failed ? <p role="status">{t("verify.loading")}</p> : null}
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
