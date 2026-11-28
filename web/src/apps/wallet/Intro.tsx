// SPDX-License-Identifier: AGPL-3.0-or-later
// The wallet's first screen (SPEC §9.4, "Първо пускане"): what happens to the numbers, in three drawn steps, with
// the site's live heat as the proof that "the site is public" is not a slogan. Ink drawings only (DESIGN.md);
// the ember dot marks what is live.
import { type ReactNode, useEffect, useState } from "react";
import { api, type SiteInfoDto, type SiteStatusDto } from "../../api";
import { useI18n } from "../../i18n";
import { Live } from "../../ui/ui";

/** Drawn in one stroke weight on a 48 grid, like the icons of the tab bar. */
const ART = {
  badge: <><rect x="14" y="5" width="20" height="38" rx="5" /><circle cx="24" cy="18" r="4.5" /><path d="M18.5 30.5c1.7 1.8 3.5 2.6 5.5 2.6s3.8-.8 5.5-2.6" /></>,
  phone: <><rect x="14" y="4" width="20" height="40" rx="4" /><path d="M21 38.5h6" /><path d="m19 21 3.5 3.5L30 17" /></>,
  company: <><path d="M7 42V16l11 6v-6l11 6V9h12v33Z" /><path d="M5 42h38M34 15h2M34 21h2M34 27h2" /></>,
  ball: <><circle cx="24" cy="18" r="11" fill="currentColor" /><path d="M24 29v12M15 42h18" /></>,
  noise: <><path d="M8 19h7l9-8v26l-9-8H8Z" /><path d="M31 17c2 2 3 4.5 3 7s-1 5-3 7M36 12c3.5 3.4 5.5 7.6 5.5 12S39.5 32.6 36 36" /></>,
  share: <><rect x="6" y="6" width="15" height="15" rx="1.5" /><rect x="27" y="6" width="15" height="15" rx="1.5" /><rect x="6" y="27" width="15" height="15" rx="1.5" /><path d="M11 11h5v5h-5zM32 11h5v5h-5zM11 32h5v5h-5zM27 27h5v5M37 27h5M27 37h5v5M37 37v5h5" /></>,
  doctor: <><circle cx="24" cy="13" r="6.5" /><path d="M11 42c0-7.5 5.8-13 13-13s13 5.5 13 13" /><path d="M24 29v7M20.5 32.5h7" /></>,
};

function Art({ name, live }: { name: keyof typeof ART; live?: boolean }) {
  return (
    <span className="art">
      <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {ART[name]}
      </svg>
      {live ? <Live /> : null}
    </span>
  );
}

/** Where the badge's numbers go: to the worker's phone, not to the company. */
function Path() {
  const { t } = useI18n();
  return (
    <figure className="intro-path" aria-label={t("onb.path.label")}>
      <div className="intro-node">
        <Art name="badge" live />
        <figcaption>{t("onb.path.badge")}</figcaption>
      </div>
      <div className="intro-legs" aria-hidden="true">
        <span className="intro-leg intro-leg-yes"><i /><b>✓</b></span>
        <span className="intro-leg intro-leg-no"><i /><b>✕</b></span>
      </div>
      <div className="intro-ends">
        <div className="intro-node intro-node-yes">
          <Art name="phone" />
          <figcaption><b>{t("onb.path.phone")}</b></figcaption>
        </div>
        <div className="intro-node intro-node-no">
          <Art name="company" />
          <figcaption>{t("onb.path.company")}</figcaption>
        </div>
      </div>
    </figure>
  );
}

/** The site's heat right now, fetched like the phone will fetch it: publicly, without saying who asks. */
function SiteNow() {
  const { t, num } = useI18n();
  const [site, setSite] = useState<{ status: SiteStatusDto; info: SiteInfoDto } | null | "off">(null);
  useEffect(() => {
    let alive = true;
    const pull = () => Promise.all([api.siteStatus(), api.siteInfo()]).then(
      ([status, info]) => alive && setSite({ status, info }),
      () => alive && setSite("off"),
    );
    void pull();
    const id = setInterval(pull, 10000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  if (site === null) return null;
  const fresh = site !== "off" && !!site.status.station?.fresh && site.status.wbgt5 !== null;
  if (!fresh) return <p className="intro-now intro-now-off">{t("onb.now.off")}</p>;
  const { status, info } = site;
  return (
    <p className="intro-now" aria-live="polite">
      <span className="intro-now-k"><Live /> {t("onb.now", { site: info.name })}</span>
      <span className="intro-now-v">{num(status.wbgt5! + status.demo_offset_c)}<small> °C WBGT</small></span>
    </p>
  );
}

function Step({ n, art, live, title, text, children }: { n: number; art: keyof typeof ART; live?: boolean; title: string; text: string; children?: ReactNode }) {
  return (
    <li className="intro-step">
      <span className="intro-n" aria-hidden="true">{String(n).padStart(2, "0")}</span>
      <Art name={art} live={live} />
      <div>
        <h2>{title}</h2>
        <p>{text}</p>
        {children}
      </div>
    </li>
  );
}

export function Intro({ onPair }: { onPair: () => void }) {
  const { t } = useI18n();
  return (
    <>
      <p className="lead">{t("onb.lead")}</p>
      <Path />
      <ol className="intro-steps">
        <Step n={1} art="noise" title={t("onb.yours.title")} text={t("onb.yours.text")} />
        <Step n={2} art="ball" title={t("onb.public.title")} text={t("onb.public.text")}><SiteNow /></Step>
        <Step n={3} art="share" title={t("onb.choice.title")} text={t("onb.choice.text")} />
      </ol>
      <dl className="intro-who" aria-label={t("onb.who.label")}>
        {(["you", "company", "doctor"] as const).map((k) => (
          <div key={k}>
            <dt><Art name={k === "you" ? "phone" : k} />{t(`onb.who.${k}`)}</dt>
            <dd>{t(`onb.who.${k}.sees`)}</dd>
          </div>
        ))}
      </dl>
      <button type="button" className="btn btn-primary btn-huge" onClick={onPair}>{t("onb.pair")}</button>
      <p className="muted intro-need">{t("onb.need")}</p>
    </>
  );
}
