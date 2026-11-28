// SPDX-License-Identifier: AGPL-3.0-or-later
// /wallet — the worker's passport (SPEC §9.4). First run and pairing, then four tabs.
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { Banner, Card, Disclaimer, Icon, LangSwitch, Live, Logo, Mark, RoleTabs } from "../../ui/ui";
import { Intro } from "./Intro";
import { pairBadge, parseBadgeSticker } from "./logic";
import { Passport } from "./Passport";
import { Scanner } from "./Scanner";
import { Settings } from "./Settings";
import { Share } from "./Share";
import { Today } from "./Today";
import type { ShareRow } from "./store";
import { useWallet, WalletProvider } from "./useWallet";
import { TOUR } from "../../tour/mode";
import { TourWallet } from "../../tour/TourWallet";

type Tab = "today" | "passport" | "share" | "settings";
const TABS: { id: Tab; icon: "today" | "history" | "share" | "settings" }[] = [
  { id: "today", icon: "today" },
  { id: "passport", icon: "history" },
  { id: "share", icon: "share" },
  { id: "settings", icon: "settings" },
];

export default function Wallet() {
  const { t } = useI18n();
  // D-14: the pitch's walk-through shows these screens over a prepared shift, with the tab it calls for
  if (TOUR) return <TourWallet>{(tab, qr) => <Shell tab={tab} qr={qr} />}</TourWallet>;
  return (
    <WalletProvider fallback={<p className="page" role="status">{t("common.loading")}</p>} failed={<div className="page"><Banner tone="error">{t("wallet.error.storage")}</Banner></div>}>
      <Shell />
    </WalletProvider>
  );
}

function Shell({ tab: shown, qr }: { tab?: Tab; qr?: ShareRow | null }) {
  const { t } = useI18n();
  const { today, online } = useWallet();
  const [tab, setTab] = useState<Tab>(shown ?? "today");
  useEffect(() => {
    if (shown) setTab(shown);
  }, [shown]);
  if (!today.paired) return <Onboarding />;
  return (
    <div className="page page-wallet">
      <RoleTabs />
      <header className="top">
        <h1><Mark />{t(`wallet.tab.${tab}`)}</h1>
        <LangSwitch />
      </header>
      {today.demo ? <Banner tone="demo">{t("code.W-01")}</Banner> : null}
      {!online ? <Banner tone="warn">{t("wallet.offline")}</Banner> : null}
      <main>
        <div key={tab} className="tab-view">
          {tab === "today" ? <Today /> : null}
          {tab === "passport" ? <Passport /> : null}
          {tab === "share" ? <Share show={qr ?? null} /> : null}
          {tab === "settings" ? <Settings /> : null}
        </div>
        <Disclaimer />
      </main>
      <nav className="tabs" aria-label={t("wallet.nav")}>
        {TABS.map(({ id, icon }) => (
          <button key={id} type="button" className={id === tab ? "tab tab-on" : "tab"} aria-current={id === tab ? "page" : undefined} onClick={() => setTab(id)}>
            <Icon name={icon} />
            <span>{t(`wallet.tab.${id}`)}{id === "today" && today.shift ? <> <Live /></> : null}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function Onboarding() {
  const { t } = useI18n();
  const [pairing, setPairing] = useState(false);
  if (pairing) return <Pair onBack={() => setPairing(false)} />;
  return (
    <div className="page page-wallet">
      <RoleTabs />
      <header className="top">
        <h1><Logo /></h1>
        <LangSwitch />
      </header>
      <main>
        <Intro onPair={() => setPairing(true)} />
        <Disclaimer />
      </main>
    </div>
  );
}

function Pair({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const { run } = useWallet();
  const [deviceId, setDeviceId] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pair = async (id: string, claim: string) => {
    setBusy(true);
    setError(await run((deps) => pairBadge(deps, id.trim().toLowerCase(), claim)));
    setBusy(false);
  };
  const onScan = (text: string) => {
    const s = parseBadgeSticker(text);
    if (!s) {
      setError("not_badge_sticker");
      return false;
    }
    void pair(s.deviceId, s.claimCode);
    return true;
  };

  return (
    <div className="page page-wallet">
      <RoleTabs />
      <header className="top">
        <h1><Mark />{t("pair.title")}</h1>
        <button type="button" className="btn" onClick={onBack}>{t("common.back")}</button>
      </header>
      <main>
        {error ? <Banner tone="error">{t(`wallet.error.${error}`)}</Banner> : null}
        <Card title={t("pair.scan")}>
          <Scanner onText={onScan} hint={t("pair.scan.hint")} />
        </Card>
        <Card title={t("pair.manual")}>
          <form onSubmit={(e) => { e.preventDefault(); void pair(deviceId, code); }}>
            <label>{t("pair.device_id")}
              <input value={deviceId} onChange={(e) => setDeviceId(e.target.value)} inputMode="text" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={16} placeholder="ab7576fc3cbd3688" required pattern="[0-9a-fA-F]{16}" />
            </label>
            <label>{t("pair.code")}
              <input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={14} placeholder="XXXX-XXXX-XXXX" required />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t("common.loading") : t("onb.pair")}</button>
          </form>
        </Card>
        <p className="muted">{t("pair.install")}</p>
      </main>
    </div>
  );
}
