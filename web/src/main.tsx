// SPDX-License-Identifier: AGPL-3.0-or-later
// One React app; each part loads only its own code (SPEC §9). The stage (D-11) is the front door on wide screens.
import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { I18nProvider, useI18n } from "./i18n";
import { Disclaimer, LangSwitch, Logo } from "./ui/ui";
import "./tokens.css";
import "./styles.css";

const Wallet = lazy(() => import("./apps/wallet/Wallet"));
const Board = lazy(() => import("./apps/board/Board"));
const Verify = lazy(() => import("./apps/verify/Verify"));
const Site = lazy(() => import("./apps/siteview/Site"));
const Stage = lazy(() => import("./apps/stage/Stage"));
const Pitch = lazy(() => import("./apps/pitch/Pitch"));

/** Wide screens get the stage: the whole chain, guided. Phones get a short explanation and the way in. */
function Front() {
  const { t } = useI18n();
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1100px)").matches);
  useEffect(() => {
    const q = window.matchMedia("(min-width: 1100px)");
    const on = () => setWide(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  if (wide) return <Stage />;
  return (
    <div className="page">
      <header className="top">
        <h1><Logo /></h1>
        <LangSwitch />
      </header>
      <main>
      <p className="lead">{t("home.lead")}</p>
      <p>{t("front.lead")}</p>
      <Link to="/stage" className="btn btn-primary btn-block">
        <strong>{t("front.stage")}</strong>
        <span>{t("front.stage.text")}</span>
      </Link>
      <h2 className="front-h">{t("front.roles")}</h2>
      <nav className="home-links">
        {(["wallet", "board", "site"] as const).map((r) => (
          <Link key={r} to={`/${r}`} className="btn btn-block">
            <strong>{t(`home.${r}`)}</strong>
            <span>{t(`home.${r}.text`)}</span>
          </Link>
        ))}
      </nav>
      <p className="muted"><strong>{t("front.verify")}:</strong> {t("front.verify.text")}</p>
      <Disclaimer />
      </main>
    </div>
  );
}

function Loading() {
  const { t } = useI18n();
  return <p className="page" role="status">{t("common.loading")}</p>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <BrowserRouter>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/wallet/*" element={<Wallet />} />
            <Route path="/board" element={<Board />} />
            <Route path="/v" element={<Verify />} />
            <Route path="/site" element={<Site />} />
            <Route path="/stage" element={<Stage />} />
            <Route path="/pitch" element={<Pitch />} />
            <Route path="*" element={<Front />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
);
