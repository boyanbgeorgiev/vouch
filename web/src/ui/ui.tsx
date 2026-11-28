// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared pieces. Every status is colour + icon + word (SPEC §9.8, N-06).
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { LANGS, useI18n } from "../i18n";
import { TOUR } from "../tour/mode";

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

const ROLES = ["wallet", "board", "site"] as const;

/**
 * The three parts of the platform, one tap apart: the worker's wallet, the foreman's board, the employer's site.
 * A page shown in a frame (the stage's phone, the deck's walk-through) has no such tabs: there it is one device.
 */
export function RoleTabs() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  if (TOUR || window.top !== window) return null;
  return (
    <nav className="roles" aria-label={t("roles.label")}>
      {ROLES.map((r) => {
        const on = pathname === `/${r}` || pathname.startsWith(`/${r}/`);
        return <Link key={r} to={`/${r}`} className={on ? "role role-on" : "role"} aria-current={on ? "page" : undefined}>{t(`home.${r}`)}</Link>;
      })}
    </nav>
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

/** The mark before a page title: decoration, the title itself names the page. */
export function Mark({ light }: { light?: boolean }) {
  return <img className="brand-mark" src={light ? "/brand/vouch-mark-white.svg" : "/brand/vouch-mark.svg"} alt="" aria-hidden="true" />;
}

/** The full logo. It is the page's name where there is no other heading. */
export function Logo() {
  return <img className="brand-logo" src="/brand/vouch-logo.svg" alt="Vouch" />;
}

/** "Live, now": the ember dot, and the only place ember is used outside the logo (DESIGN.md). */
export function Live({ label }: { label?: string }) {
  return <span className="live" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

/** The seal of a day: a stamp when it has an outside timestamp, a dashed outline when it does not. */
export function Seal({ children, none }: { children: ReactNode; none?: boolean }) {
  return <span className={none ? "seal seal-none" : "seal"}>{children}</span>;
}

const ICONS = {
  today: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  history: <><path d="M5 6.5h14M5 12h14M5 17.5h9" /></>,
  share: <><path d="M12 15V4.5M7.5 8.5 12 4l4.5 4.5" /><path d="M5 13.5v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></>,
  settings: <><path d="M4.5 7.5h9M17.5 7.5h2M4.5 16.5h2M10.5 16.5h9" /><circle cx="15.5" cy="7.5" r="2" /><circle cx="8.5" cy="16.5" r="2" /></>,
} as const;

/** One stroke weight, one size, drawn here: no icon font and no emoji. */
export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/**
 * A reading that moves to its new value instead of jumping there, so a change is seen as a change.
 * The first value is shown at once, and so is every value when motion is reduced.
 */
export function useTween(target: number | null, ms = 420): number | null {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    from.current = target;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (target === null || start === null || start === target || still) {
      setValue(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      setValue(start + (target - start) * (1 - (1 - k) ** 4));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

/**
 * A status as a field: the whole block takes the status colour, the word is large, and what follows from the
 * status sits under it. It is how the board shows a team; the wallet uses it for the one thing to act on.
 */
export function StatusField({ tone, title, aside, children }: { tone: Tone; title: ReactNode; aside?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`field tone-bg-${tone}`}>
      <div className="field-head">
        <p className="field-title"><span className="status-icon" aria-hidden="true">{ICON[tone]}</span> {title}</p>
        {aside ? <span className="field-aside" aria-hidden="true">{aside}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** How far a work or rest phase has run. The words beside it say the same thing. */
export function PhaseBar({ part }: { part: number }) {
  return <span className="phase" aria-hidden="true"><i style={{ transform: `scaleX(${Math.min(1, Math.max(0, part))})` }} /></span>;
}

/**
 * A gauge with its limit drawn on it. Up to the limit the scale ends there; past it the scale grows and the
 * limit moves left, so "three times the limit" looks like three times.
 */
export function Gauge({ value, limit = 100, tone, label, mark }: { value: number | null; limit?: number; tone: Tone; label: string; mark: string }) {
  const scale = Math.max(limit, value ?? 0);
  const at = (limit / scale) * 100;
  return (
    <div className="gauge" role="img" aria-label={label}>
      <div className="gauge-track">
        <i className={`tone-bg-${tone}`} style={{ transform: `scaleX(${(value ?? 0) / scale})` }} />
        <b style={{ left: `${at}%` }} />
      </div>
      <span className="gauge-mark" style={at > 85 ? { right: 0 } : at < 15 ? { left: 0 } : { left: `${at}%`, transform: "translateX(-50%)" }} aria-hidden="true">{mark}</span>
    </div>
  );
}

/** The mark of a row that opens. */
export function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={open ? "chevron chevron-open" : "chevron"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
