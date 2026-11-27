// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared pieces. Every status is colour + icon + word (SPEC §9.8, N-06).
import type { ReactNode } from "react";
import { LANGS, useI18n } from "../i18n";

export type Tone = "green" | "yellow" | "orange" | "red" | "black" | "grey";
const ICON: Record<Tone, string> = { green: "✓", yellow: "!", orange: "!", red: "✕", black: "■", grey: "—" };

export function Status({ tone, children, big }: { tone: Tone; children: ReactNode; big?: boolean }) {
  return (
    <span className={`status tone-${tone}${big ? " status-big" : ""}`}>
      <span className="status-icon" aria-hidden="true">{ICON[tone]}</span>
      <span>{children}</span>
    </span>
  );
}

export function heatTone(state: string): Tone {
  return ({ GREEN: "green", YELLOW: "yellow", RED: "red", BLACK: "black", GREY: "grey" } as Record<string, Tone>)[state] ?? "grey";
}

export function Banner({ tone, children }: { tone: "demo" | "warn" | "info" | "error"; children: ReactNode }) {
  return <div className={`banner banner-${tone}`} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}

export function Disclaimer() {
  const { t } = useI18n();
  return <p className="disclaimer">{t("common.disclaimer")}</p>;
}

export function LangSwitch() {
  const { lang, setLang, t } = useI18n();
  return (
    <div className="lang" role="group" aria-label={t("common.language")}>
      {LANGS.map((l) => (
        <button key={l} type="button" className={l === lang ? "chip chip-on" : "chip"} aria-pressed={l === lang} onClick={() => setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export function Card({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ""}`}>
      {title ? <h2 className="card-title">{title}</h2> : null}
      {children}
    </section>
  );
}

/** A term with its explanation on tap (SPEC §9.8). */
export function Term({ label, help }: { label: string; help: string }) {
  return (
    <details className="term">
      <summary>{label}</summary>
      <p>{help}</p>
    </details>
  );
}
