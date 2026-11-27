// SPDX-License-Identifier: AGPL-3.0-or-later
// One React app, four routes; each part loads only its own code (SPEC §9).
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { I18nProvider, useI18n } from "./i18n";
import { Disclaimer, LangSwitch } from "./ui/ui";
import "./styles.css";

const Wallet = lazy(() => import("./apps/wallet/Wallet"));
const Board = lazy(() => import("./apps/board/Board"));
const Verify = lazy(() => import("./apps/verify/Verify"));
const Site = lazy(() => import("./apps/siteview/Site"));

function Home() {
  const { t } = useI18n();
  return (
    <div className="page">
      <header className="top">
        <h1>{t("app.title")}</h1>
        <LangSwitch />
      </header>
      <main>
      <p className="lead">{t("home.lead")}</p>
      <nav className="home-links">
        {(["wallet", "board", "site"] as const).map((r) => (
          <Link key={r} to={`/${r}`} className="btn btn-block">
            <strong>{t(`home.${r}`)}</strong>
            <span>{t(`home.${r}.text`)}</span>
          </Link>
        ))}
      </nav>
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
            <Route path="*" element={<Home />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
);
