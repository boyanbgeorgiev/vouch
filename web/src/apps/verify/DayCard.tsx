// SPDX-License-Identifier: AGPL-3.0-or-later
// One verified day: status (colour + icon + word), the A-09 summary, the timestamp, devices and reason codes.
// Used by the doctor's page (/v) and by the wallet's own day details.
import type { DayResult } from "../../core/bundle";
import { codeKey, severity } from "../../core/codes";
import { useI18n } from "../../i18n";
import { Status, type Tone } from "../../ui/ui";
import type { SimKind } from "./labels";

const TONE: Record<DayResult["status"], Tone> = { green: "green", yellow: "yellow", red: "red" };

export function DayCard({ day, demo, simulated = {}, holderName = null }: { day: DayResult; demo: boolean; simulated?: Record<string, SimKind>; holderName?: string | null }) {
  const { t, num, date, dateTime, dateTimeUtc, time } = useI18n();
  const s = day.summary;
  const unit = demo ? t("verify.unit.demo_min") : t("verify.unit.min");
  const badPackets = day.packetErrors.length;
  const sims = day.devices.filter((d) => simulated[d.deviceId]);
  return (
    <section className={`card day day-${day.status}`} aria-label={day.label}>
      <header className="day-head">
        <div>
          <h2 className="card-title">{day.label || day.dayId}</h2>
          <p className="muted">
            {dateTime(day.tStart)} – {time(day.tEnd)}
          </p>
        </div>
        <Status tone={TONE[day.status]} big>
          {t(`verify.status.${day.status}`)}
        </Status>
      </header>

      {sims.map((d) => (
        <p key={d.deviceId} className="sim-note" role="note">
          <span aria-hidden="true">⚠ </span>
          {t(`verify.sim.${simulated[d.deviceId]}`, { device: t(d.type === 1 ? "device.station" : "device.badge") })}{" "}
          <span className="muted">({t("verify.sim.source")})</span>
        </p>
      ))}

      {day.holders.map((h) => (
        <p key={h.deviceId} className={`holder-line holder-${h.state}`}>
          {h.state === "missing"
            ? t("verify.holder.line_missing")
            : h.state === "invalid"
              ? t("verify.holder.line_invalid")
              : h.state === "confirmed" && holderName
                ? t("verify.holder.line_ok", { name: holderName, issuer: h.issuer, date: date(h.issuedAt!) })
                : t("verify.holder.line", { issuer: h.issuer, date: date(h.issuedAt!) })}
        </p>
      ))}

      <p className="stamp">
        {day.genTime !== null
          ? t("verify.stamp", { utc: dateTimeUtc(day.genTime), local: time(day.genTime), tsa: day.tsaNames.map((n) => t(`tsa.${n}`)).join(", ") })
          : t("verify.stamp.none")}
      </p>

      {s ? (
        <dl className="facts">
          <div><dt>{t("sum.dose")}</dt><dd>{s.dosePercent === null ? "—" : `${s.estimated ? "≈ " : ""}${num(s.dosePercent, 0)} %`}</dd></div>
          <div><dt>{t("sum.lex")}</dt><dd>{s.lex8h === null ? "—" : `${s.estimated ? "≈ " : ""}${num(s.lex8h)} dB(A)`}</dd></div>
          <div><dt>{t("sum.lafmax")}</dt><dd>{s.maxLafmax === null ? "—" : `≈ ${num(s.maxLafmax)} dB(A)`}</dd></div>
          <div><dt>{t("sum.loud")}</dt><dd>{`${num(s.minutesAtOrAbove85, 0)} ${unit}`}</dd></div>
          <div><dt>{t("sum.wbgt_max")}</dt><dd>{s.maxWbgt === null ? "—" : `${num(s.maxWbgt)} °C`}</dd></div>
          <div><dt>{t("sum.wbgt_mean")}</dt><dd>{s.meanWbgt === null ? "—" : `${num(s.meanWbgt)} °C`}</dd></div>
          {s.minutesRed !== null ? <div><dt>{t("sum.red")}</dt><dd>{`${num(s.minutesRed, 0)} ${unit}`}</dd></div> : null}
          {s.minutesBlack !== null ? <div><dt>{t("sum.black")}</dt><dd>{`${num(s.minutesBlack, 0)} ${unit}`}</dd></div> : null}
        </dl>
      ) : null}

      {day.declared ? (
        <p className="declared">
          <strong>{t("verify.declared")}:</strong>{" "}
          {[
            day.declared.workload ? t(`workload.${day.declared.workload}`) : null,
            day.declared.clothing ? t(`clothing.${day.declared.clothing}`) : null,
            typeof day.declared.acclimatized === "boolean" ? t(day.declared.acclimatized ? "decl.acclimatized" : "decl.unacclimatized") : null,
            day.declared.site_code || null,
          ].filter(Boolean).join(" · ")}
        </p>
      ) : null}

      <ul className="codes">
        {day.codes.map((code) => (
          <li key={code} className={`code code-${severity(code)}`}>
            <span className="code-id">{code}</span> {t(codeKey(code))}
          </li>
        ))}
      </ul>

      <details className="tech">
        <summary>{t("verify.tech")}</summary>
        <dl className="facts facts-tech">
          <div><dt>{t("verify.tech.packets")}</dt><dd>{t("verify.tech.n_of_n", { ok: day.validCount, all: day.packetCount })}{day.partial ? ` (${t("verify.tech.partial", { leaves: day.leafCount })})` : ""}</dd></div>
          {badPackets > 0 ? <div><dt>{t("verify.tech.bad")}</dt><dd>{day.packetErrors.map((e) => `#${e.index + 1} ${e.code}`).join(", ")}</dd></div> : null}
          <div><dt>{t("verify.tech.devices")}</dt><dd>{day.devices.map((d) => `${t(d.type === 1 ? "device.station" : "device.badge")} ${d.deviceId}${d.siteCode ? ` (${d.siteCode})` : ""}${simulated[d.deviceId] ? ` [${simulated[d.deviceId] === "laptop" ? "laptop" : "SIM"}]` : ""}`).join("; ") || "—"}</dd></div>
          {s ? <div><dt>{t("verify.tech.coverage")}</dt><dd>{Object.entries(s.coverage).map(([id, pct]) => `${id.slice(0, 6)}… ${num(pct, 0)} %`).join("; ") || "—"}</dd></div> : null}
          <div><dt>day_id</dt><dd className="mono">{day.dayId}</dd></div>
        </dl>
      </details>
    </section>
  );
}
