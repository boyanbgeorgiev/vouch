// SPDX-License-Identifier: AGPL-3.0-or-later
// /v — the doctor's page (SPEC §9.6, F-27…F-29). No login, no third-party resources. The key is read from
// the address after "#", never sent anywhere, and removed from the address bar once read (K-05).
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../api";
import type { BundleResult } from "../../core/bundle";
import { hexToBytes } from "../../core/bytes";
import { applyHolders, normalizeName } from "../../core/holder";
import { ROOT_KEY_ID_HEX, ROOT_PUB_HEX } from "../../core/root_pub";
import { openShare, parseShareFragment } from "../../core/share";
import { useI18n } from "../../i18n";
import { HOLDER, tourBundle } from "../../tour/data";
import { onTour, TOUR, tourState } from "../../tour/mode";
import { Banner, Card, Disclaimer, LangSwitch, Mark, Status } from "../../ui/ui";
import { verifyInWorker } from "./client";
import { DayCard } from "./DayCard";
import { useSimulated } from "./labels";
import { listPackets, tamperBundle } from "./tamper";

const SESSION_KEY = "pasport.share";
const ROOT = hexToBytes(ROOT_PUB_HEX);

function readLink(): { shareId: string; key: Uint8Array } | null {
  let fragment = window.location.hash;
  if (parseShareFragment(fragment)) {
    try {
      sessionStorage.setItem(SESSION_KEY, fragment);
    } catch {
      /* private mode */
    }
    history.replaceState(null, "", window.location.pathname); // the key does not stay in the history
  } else {
    try {
      fragment = sessionStorage.getItem(SESSION_KEY) ?? "";
    } catch {
      fragment = "";
    }
  }
  return parseShareFragment(fragment);
}

type Problem = "no_link" | "not_found" | "expired" | "unreadable" | "network";

export default function Verify() {
  const { t } = useI18n();
  const [json, setJson] = useState<string | null>(null);
  const [original, setOriginal] = useState<string | null>(null);
  const [result, setResult] = useState<BundleResult | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [busy, setBusy] = useState(true);
  // the names the doctor typed from the identity card; they never leave this page (SPEC v1.1 §5)
  // D-14: the pitch's walk-through shows the check already done, with the holder's name typed in
  const [holderName, setHolderName] = useState<string | null>(TOUR ? HOLDER.name : null);
  const shown = useMemo(() => (result ? (TOUR ? result : applyHolders(result, ROOT, holderName)) : null), [result, holderName]);

  // A second link opened in the same tab only changes the fragment, so nothing would load it and the page
  // would keep showing the first worker's days. Reloading reads the new link like a fresh visit.
  useEffect(() => {
    const onHash = () => {
      if (parseShareFragment(window.location.hash)) window.location.reload();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    let alive = true;
    if (TOUR) {
      // the days change only when the shift ends or the deck moves on
      let seen = "";
      const show = () => {
        const s = tourState();
        const key = `${s.beat}:${s.endedAt}`;
        if (key !== seen) setResult(tourBundle(s));
        seen = key;
      };
      show();
      setBusy(false);
      return onTour(show);
    }
    (async () => {
      const link = readLink();
      if (!link) return setProblem("no_link");
      try {
        const envelope = await api.readShare(link.shareId);
        const text = await openShare(envelope, link.key);
        if (!alive) return;
        setOriginal(text);
        setJson(text);
      } catch (e) {
        if (!alive) return;
        if (e instanceof ApiError) setProblem(e.status === 404 ? "not_found" : e.status === 410 ? "expired" : "network");
        else setProblem(e instanceof TypeError ? "network" : "unreadable");
      }
    })().finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (json === null) return;
    let alive = true;
    setBusy(true);
    setProgress(null);
    verifyInWorker(json, (done, total) => alive && setProgress([done, total]))
      .then((r) => alive && setResult(r))
      .catch(() => alive && setProblem("unreadable"))
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [json]);

  const fingerprint = ROOT_KEY_ID_HEX.match(/.{4}/g)?.join("-") ?? ROOT_KEY_ID_HEX;
  const unreadable = result?.codes.includes("E-11");
  const otherRoot = result?.codes.includes("E-03");
  const allDemo = !!result && result.days.length > 0 && result.days.every((d) => d.devices.length > 0 && d.devices.every((x) => x.demo));
  const tampered = json !== null && original !== null && json !== original;
  const simulated = useSimulated(result?.days.flatMap((d) => d.devices.map((x) => x.deviceId)) ?? []);

  return (
    <div className="page page-verify">
      <header className="top">
        <div>
          <h1><Mark />{t("verify.title")}</h1>
          <p className="muted">
            {t("verify.root")} <span className="mono">{fingerprint}</span>
          </p>
        </div>
        <LangSwitch />
      </header>
      <main>
      {result?.demo ? <Banner tone="demo">{t("code.W-01")}</Banner> : null}
      {tampered ? <Banner tone="warn">{t("verify.tamper.active")}</Banner> : null}

      {problem ? <Banner tone="error">{t(`verify.problem.${problem}`)} {problem !== "network" ? `(E-11 ${t("code.E-11")})` : ""}</Banner> : null}
      {unreadable ? <Banner tone="error">E-11 {t("code.E-11")}</Banner> : null}
      {otherRoot ? <Banner tone="error">E-03 {t("code.E-03")}</Banner> : null}

      {busy && !problem ? (
        <p role="status" aria-live="polite" className="progress">
          {progress ? t("verify.progress", { done: progress[0], total: progress[1] }) : t("verify.loading")}
          {progress ? <progress max={progress[1]} value={progress[0]} /> : null}
        </p>
      ) : null}

      {shown && shown.days.some((d) => d.holders.length > 0) ? <HolderCheck result={shown} name={holderName} onName={setHolderName} /> : null}

      <div aria-live="polite">
        {shown?.days.map((day) => <DayCard key={day.dayId} day={day} demo={shown.demo} simulated={simulated} holderName={holderName ? normalizeName(holderName) : null} />)}
      </div>

      {result && result.days.length > 0 ? (
        <Card title={t("verify.what.title")}>
          <ul className="plain">
            <li>{t("verify.what.signatures", { ok: result.days.reduce((n, d) => n + d.validCount, 0), all: result.days.reduce((n, d) => n + d.packetCount, 0) })}</li>
            <li>{t("verify.what.merkle")}</li>
            <li>{t("verify.what.stamp")}</li>
            <li>{t("verify.what.offline")}</li>
          </ul>
          <p className="muted">{t("code.I-01")}</p>
          <p className="muted">{t("verify.what.holder")}</p>
        </Card>
      ) : null}

      {allDemo && json && original ? <TamperPanel json={original} current={json} result={result!} onChange={setJson} /> : null}

      <Disclaimer />
      </main>
    </div>
  );
}

/** K-06 step j: the doctor types the patient's names from the identity card; the page compares them with the
 * commitment in the attestation. Without a match no badge day is green (W-16). */
function HolderCheck({ result, name, onName }: { result: BundleResult; name: string | null; onName: (name: string | null) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(name ?? "");
  const all = result.days.flatMap((d) => d.holders);
  const attested = all.filter((h) => h.state !== "missing");
  const mismatch = all.some((h) => h.state === "mismatch");
  const confirmed = attested.length > 0 && attested.every((h) => h.state === "confirmed");
  return (
    <Card title={t("verify.holder.title")} className="holder-check">
      {attested.length === 0 ? (
        <Banner tone="warn">{t("verify.holder.none")}</Banner>
      ) : (
        <>
          <p>{t("verify.holder.help")}</p>
          <form onSubmit={(e) => { e.preventDefault(); onName(draft.trim() ? draft : null); }}>
            <label>{t("verify.holder.name")}
              <input value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off" spellCheck={false} autoCapitalize="characters" maxLength={120} />
            </label>
            <button type="submit" className="btn btn-primary">{t("verify.holder.check")}</button>
          </form>
          {confirmed && name ? <p role="status"><Status tone="green">{t("verify.holder.confirmed", { name: normalizeName(name) })}</Status></p> : null}
          {mismatch ? <Banner tone="warn">{t("verify.holder.mismatch")}</Banner> : null}
          {all.some((h) => h.state === "missing") ? <Banner tone="warn">{t("verify.holder.some_missing")}</Banner> : null}
        </>
      )}
    </Card>
  );
}

/** F-29: only when every certificate is DEMO. Changes one LAeq in memory and verifies again. */
function TamperPanel({ json, current, result, onChange }: { json: string; current: string; result: BundleResult; onChange: (json: string) => void }) {
  const { t, num, time } = useI18n();
  const [dayIndex, setDayIndex] = useState(0);
  const packets = useMemo(() => listPackets(json, dayIndex).filter((p) => p.type === 2 && !Number.isNaN(p.v0)), [json, dayIndex]);
  const [packetIndex, setPacketIndex] = useState<number | null>(null);
  const chosen = packets.find((p) => p.index === packetIndex) ?? packets[0];
  const apply = useCallback(() => {
    if (chosen) onChange(tamperBundle(json, dayIndex, chosen.index, -10));
  }, [chosen, dayIndex, json, onChange]);
  return (
    <details className="card tamper">
      <summary>{t("verify.tamper.title")}</summary>
      <p className="muted">{t("verify.tamper.help")}</p>
      <label>
        {t("verify.tamper.day")}
        <select value={dayIndex} onChange={(e) => { setDayIndex(Number(e.target.value)); setPacketIndex(null); }}>
          {result.days.map((d, i) => <option key={d.dayId} value={i}>{d.label || d.dayId}</option>)}
        </select>
      </label>
      <label>
        {t("verify.tamper.packet")}
        <select value={chosen?.index ?? ""} onChange={(e) => setPacketIndex(Number(e.target.value))}>
          {packets.map((p) => <option key={p.index} value={p.index}>{`${time(p.time)} · LAeq ${num(p.v0)} dB(A)`}</option>)}
        </select>
      </label>
      {chosen ? <p>{t("verify.tamper.change", { from: num(chosen.v0), to: num(chosen.v0 - 10) })}</p> : <p>{t("verify.tamper.none")}</p>}
      <div className="row">
        <button type="button" className="btn btn-danger" disabled={!chosen} onClick={apply}>{t("verify.tamper.apply")}</button>
        <button type="button" className="btn" disabled={current === json} onClick={() => onChange(json)}>{t("verify.tamper.reset")}</button>
      </div>
    </details>
  );
}
