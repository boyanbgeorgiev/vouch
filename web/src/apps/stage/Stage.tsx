// SPDX-License-Identifier: AGPL-3.0-or-later
// /stage — the whole product on one screen, for a projector (D-11). A script on the left says what happens
// next, the scene in the middle explains and shows it with live data, and the real wallet and the real
// doctor's page run in frames on the right. Nothing here is mocked: a step is done when the system says so.
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "../../i18n";
import { LangSwitch } from "../../ui/ui";
import { useDevices, useLive, usePresenterKey, useWalletDb } from "./data";
import { Phone } from "./parts";
import { SceneBankrupt, SceneDevices, ScenePacket, ScenePair, type SceneProps, SceneSeal, SceneShare, SceneShift, SceneVerify } from "./scenes";

type Party = "devices" | "site" | "relay" | "phone" | "tsa" | "doctor";
const PARTIES: Party[] = ["devices", "site", "relay", "phone", "tsa", "doctor"];

const STEPS: { id: string; scene: (p: SceneProps) => ReactNode; parties: Party[] }[] = [
  { id: "s1", scene: (p) => <SceneDevices {...p} />, parties: ["devices"] },
  { id: "s2", scene: (p) => <ScenePacket {...p} />, parties: ["devices", "site"] },
  { id: "s3", scene: (p) => <ScenePair {...p} />, parties: ["phone", "relay"] },
  { id: "s4", scene: (p) => <SceneShift {...p} />, parties: ["devices", "relay", "phone", "site"] },
  { id: "s5", scene: (p) => <SceneSeal {...p} />, parties: ["phone", "tsa"] },
  { id: "s6", scene: (p) => <SceneShare {...p} />, parties: ["phone", "relay"] },
  { id: "s7", scene: (p) => <SceneVerify {...p} />, parties: ["relay", "doctor"] },
  { id: "s8", scene: (p) => <SceneBankrupt {...p} />, parties: ["site", "phone", "doctor"] },
];

const SEEN_KEY = "pasport.stage.seen";

function useSeen(): [Set<string>, (id: string) => void] {
  const [seen, setSeen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const mark = (id: string) =>
    setSeen((old) => {
      if (old.has(id)) return old;
      const next = new Set(old).add(id);
      try {
        sessionStorage.setItem(SEEN_KEY, JSON.stringify([...next]));
      } catch {
        /* memory only */
      }
      return next;
    });
  return [seen, mark];
}

export default function Stage() {
  const { t } = useI18n();
  const live = useLive();
  const wallet = useWalletDb(live.info?.demo_offset_c ?? 0);
  const key = usePresenterKey();
  const [seen, markSeen] = useSeen();
  const [picked, setPicked] = useState<number | null>(null);
  const [screen, setScreen] = useState<"worker" | "doctor">("worker");
  const [keyDraft, setKeyDraft] = useState("");
  const devices = useDevices(live, wallet);
  const { snap } = wallet;

  // B-04: "measuring" is about the station of the chosen mode, never any station that happens to send
  const fresh = !!devices.station?.fresh;
  const share = snap.shares[0] ?? null;
  const doctorSrc = share ? `/v${new URL(share.url).hash}` : null;
  const doctorOpened = seen.has(`doctor:${share?.share_id ?? ""}`);
  // after the bankruptcy the station is refused by the site, but steps 1 and 2 did happen
  const gone = !!live.info && live.info.stations.length === 0;
  const measuring = fresh || gone;
  const done = useMemo(() => [
    measuring,
    measuring && seen.has("s2"),
    !!snap.pairing,
    !!snap.shift || snap.days.length > 0,
    snap.days.some((d) => d.status === "sealed"),
    !!share,
    !!share && doctorOpened,
    gone,
  ], [measuring, gone, seen, snap.pairing, snap.shift, snap.days, share, doctorOpened]);
  const firstOpen = done.findIndex((d) => !d);
  const current = firstOpen === -1 ? STEPS.length - 1 : firstOpen;
  const index = picked ?? current;
  const step = STEPS[index]!;

  useEffect(() => {
    if (step.id === "s2" && fresh) markSeen("s2");
  }, [step.id, fresh]); // eslint-disable-line react-hooks/exhaustive-deps

  // the presenter's clicker: arrows move between the steps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") setPicked(Math.min(STEPS.length - 1, index + 1));
      if (e.key === "ArrowLeft" || e.key === "PageUp") setPicked(Math.max(0, index - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index]);

  const openDoctor = () => {
    if (share) markSeen(`doctor:${share.share_id}`);
    setScreen("doctor");
  };
  const props: SceneProps = { live, wallet, token: key.token, presenter: key.valid === true, openDoctor, doctorOpened, devices };

  const summary = (i: number): string => {
    if (!done[i]) return t(`stage.${STEPS[i]!.id}.todo`);
    switch (i) {
      case 2: return t("stage.s3.done", { id: snap.pairing?.device_id.slice(0, 6) ?? "" });
      case 3: return snap.shift ? t("stage.s4.done.running") : t("stage.s4.done.ended");
      case 4: return t("stage.s5.done", { n: snap.days.filter((d) => d.status === "sealed").length });
      default: return t(`stage.${STEPS[i]!.id}.done`);
    }
  };
  const fact = (p: Party): string => {
    switch (p) {
      case "devices": return t(!fresh ? "stage.party.devices.off" : devices.mode === "sim" ? "stage.party.devices.sim" : "stage.party.devices.hw");
      case "site": return live.info && live.info.stations.length === 0 ? t("stage.party.site.gone") : t("stage.party.site.fact", { n: live.info?.stations.reduce((n, s) => n + (s.packets ?? 0), 0) ?? 0 });
      case "relay": return t("stage.party.relay.fact", { inbox: snap.pairing ? 1 : 0, shares: snap.shares.length });
      case "phone": return t("stage.party.phone.fact", { n: snap.counts.badge + snap.counts.station, days: snap.days.length });
      case "tsa": return t("stage.party.tsa.fact", { n: snap.days.filter((d) => d.tsa.length > 0).length });
      case "doctor": return t(share ? "stage.party.doctor.fact" : "stage.party.doctor.none");
    }
  };

  return (
    <div className="stage">
      <header className="stage-top">
        <div className="stage-brand">
          <img src="/brand/vouch-logo.svg" alt="Vouch" />
          <span>{t("stage.tagline")}</span>
        </div>
        {live.status?.demo ? <span className="stage-demo">{t("code.W-01")}</span> : null}
        <div className="stage-mode" role="group" aria-label={t("stage.mode.label")}>
          {(["hardware", "sim"] as const).map((m) => (
            <button key={m} type="button" className={devices.mode === m ? "choice-btn choice-on" : "choice-btn"} aria-pressed={devices.mode === m} onClick={() => devices.setMode(m)}>
              {t(`stage.mode.${m}`)}
            </button>
          ))}
        </div>
        <nav className="stage-links" aria-label={t("stage.pages")}>
          <Link to="/wallet">{t("home.wallet")}</Link>
          <Link to="/board">{t("home.board")}</Link>
          <Link to="/site">{t("home.site")}</Link>
        </nav>
        {key.valid ? (
          <button type="button" className="stage-key stage-key-ok" onClick={() => key.set("")} title={t("stage.key.forget")}>✓ {t("stage.key.ok")}</button>
        ) : (
          <form className="stage-key" onSubmit={(e) => { e.preventDefault(); key.set(keyDraft.trim()); }}>
            <label className="sr-only" htmlFor="stage-key">{t("stage.key.label")}</label>
            <input id="stage-key" type="password" autoComplete="off" value={keyDraft} placeholder={t("stage.key.label")} onChange={(e) => setKeyDraft(e.target.value)} />
            <button type="submit" className="btn">{t("stage.key.use")}</button>
            {key.valid === false ? <span className="stage-problem" role="alert">{t("stage.error.key")}</span> : null}
          </form>
        )}
        <LangSwitch />
      </header>

      <nav className="script" aria-label={t("stage.script")}>
        <h2>{t("stage.script")}</h2>
        <ol>
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button type="button" className={`script-step ${i === index ? "script-on" : ""} ${done[i] ? "script-done" : ""} ${i === current ? "script-next" : ""}`} aria-current={i === index ? "step" : undefined} onClick={() => setPicked(i)}>
                <span className="script-n" aria-hidden="true">{done[i] ? "✓" : String(i + 1).padStart(2, "0")}</span>
                <span className="script-text">
                  <span className="script-title">{t(`stage.${s.id}.title`)}</span>
                  <span className="script-sub">{summary(i)}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
        <p className="script-help">{t("stage.script.help")}</p>
      </nav>

      <main className="scene">
        <p className="scene-kicker">{t("stage.step", { n: index + 1, of: STEPS.length })}{done[index] ? ` · ${t("stage.done")}` : ""}</p>
        <h1>{t(`stage.${step.id}.title`)}</h1>
        {step.scene(props)}
        <div className="scene-nav">
          {index > 0 ? <button type="button" className="btn" onClick={() => setPicked(index - 1)}>← {t(`stage.${STEPS[index - 1]!.id}.title`)}</button> : <span />}
          {index < STEPS.length - 1 ? (
            <button type="button" className={done[index] ? "btn btn-primary" : "btn"} onClick={() => setPicked(index + 1)}>{t(`stage.${STEPS[index + 1]!.id}.title`)} →</button>
          ) : null}
        </div>
      </main>

      <aside className="screens" aria-label={t("stage.screens")}>
        <div className="screens-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={screen === "worker"} className={screen === "worker" ? "screens-tab screens-on" : "screens-tab"} onClick={() => setScreen("worker")}>{t("stage.screen.worker")}</button>
          <button type="button" role="tab" aria-selected={screen === "doctor"} className={screen === "doctor" ? "screens-tab screens-on" : "screens-tab"} onClick={() => setScreen("doctor")} disabled={!doctorSrc}>{t("stage.screen.doctor")}</button>
        </div>
        <Phone src="/wallet" title={t("stage.screen.worker")} hidden={screen !== "worker"} />
        {doctorSrc && doctorOpened ? <Phone key={doctorSrc} src={doctorSrc} title={t("stage.screen.doctor")} hidden={screen !== "doctor"} /> : null}
        {screen === "doctor" && !(doctorSrc && doctorOpened) ? <p className="screens-empty">{t("stage.screen.doctor.empty")}</p> : null}
        <p className="screens-note">{t(screen === "worker" ? "stage.screen.worker.note" : "stage.screen.doctor.note")}</p>
      </aside>

      <footer className="chain" aria-label={t("stage.who")}>
        {PARTIES.map((p) => (
          <div key={p} className={step.parties.includes(p) ? "party party-on" : "party"}>
            <span className="party-name">{t(`stage.party.${p}`)}</span>
            <span className="party-fact">{fact(p)}</span>
          </div>
        ))}
      </footer>
    </div>
  );
}
