// SPDX-License-Identifier: AGPL-3.0-or-later
// tools/e2e.sh: the demo of SPEC §13.2 in a headless browser against the throwaway backend. Run through e2e.sh,
// which sets BASE, ST, BG, ADMIN, SHOTS and E2E_PW (where playwright-core is installed).
import { createRequire } from "node:module";
const require = createRequire(`${process.env.E2E_PW}/node_modules/`);
const { chromium } = require("playwright-core");
// E2E_AXE=1: axe-core (the engine inside Lighthouse) on every screen; e2e.sh installs it next to playwright-core.
// The pages' CSP forbids the injected script, so only then the contexts bypass it.
const AXE = process.env.E2E_AXE === "1" ? require("axe-core").source : null;

const { BASE, ST, BG, ADMIN, SHOTS, HOLDER_CARD, HOLDER_NAME } = process.env;
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"];
async function shot(page, file, fullPage = false) {
  await page.screenshot({ path: `${SHOTS}/${file}`, fullPage });
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async (tags) => (await window.axe.run(document, { runOnly: { type: "tag", values: tags } }))
    .violations.map((v) => `${v.id}(${v.impact}): ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`), AXE_TAGS);
  check(`axe: ${file.replace(/\.png$/, "")}`, found.length === 0, found.join("; ").slice(0, 500));
}

const browser = await chromium.launch();
const phone = await browser.newContext({ bypassCSP: !!AXE, locale: "bg-BG", viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
const errors = [];
const watch = (page, name) => {
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name} console: ${m.text().slice(0, 200)}`));
};

try {
  // ---- board with live data
  const boardCtx = await browser.newContext({ bypassCSP: !!AXE, locale: "bg-BG", viewport: { width: 1280, height: 720 } });
  if (AXE) {
    // the two entry pages that the flow below does not visit
    const stage = await boardCtx.newPage();
    await stage.goto(`${BASE}/stage`);
    await sleep(1500);
    await shot(stage, "0a-stage.png");
    await stage.close();
    const home = await phone.newPage();
    await home.goto(`${BASE}/`);
    await sleep(1000);
    await shot(home, "0b-home.png", true);
    await home.close();
  }
  const board = await boardCtx.newPage();
  watch(board, "board");
  await board.goto(`${BASE}/board`);
  await board.waitForSelector(".wbgt-value", { timeout: 40000 });
  await sleep(1500);
  const wbgtText = await board.textContent(".wbgt-value");
  const teams = await board.$$eval(".team", (els) => els.map((e) => e.textContent));
  check("board shows WBGT and the three demo teams", /\d\d,\d/.test(wbgtText) && teams.length === 3, `${wbgtText} | ${teams.length} teams`);
  check("board: every team has an icon and a word", teams.every((t) => /[✓!✕■—]/.test(t)), teams.map((t) => t.slice(0, 60)).join(" || "));
  await shot(board, "1-board.png");

  // ---- wallet: onboarding, pairing
  const w = await phone.newPage();
  watch(w, "wallet");
  await w.goto(`${BASE}/wallet`);
  await w.waitForSelector("text=Сдвои значка");
  await shot(w, "2-onboarding.png");
  await w.click("text=Сдвои значка");
  await w.fill('input[placeholder="ab7576fc3cbd3688"]', BG);
  await w.fill('input[placeholder="XXXX-XXXX-XXXX"]', "abcd-efgh-jkmn");
  await w.click('form button[type="submit"]');
  await w.waitForSelector("text=Начало на смяна", { timeout: 15000 });
  check("wallet pairs with the sticker code", true);

  // ---- start shift
  await w.click("text=Начало на смяна");
  await w.waitForSelector(".btn-block");
  await w.click(".btn-block");
  await w.selectOption("select >> nth=0", "heavy");
  await w.check('input[type="checkbox"]');
  await w.click('form button[type="submit"]');
  await w.waitForSelector("text=Край на смяната", { timeout: 15000 });
  const started = Date.now();
  await w.waitForFunction(() => /\d+ %/.test(document.querySelector(".dose-value")?.textContent ?? ""), null, { timeout: 60000 });
  const dose1 = await w.textContent(".dose-value");
  await sleep(22000);
  const dose2 = await w.textContent(".dose-value");
  check("dose grows while the shift runs (AC-02)", parseInt(dose2) > parseInt(dose1), `${dose1} -> ${dose2}`);
  const heat = await w.textContent(".heat-row");
  check("heat card shows WBGT and a status with an icon", /\d\d,\d °C/.test(heat) && /[✓!✕■]/.test(heat), heat);
  await shot(w, "3-today.png", true);

  // ---- end shift, wait for the seal (t_end is the minute boundary; closing waits 2 intervals after it)
  const wait = 61000 - (Date.now() - started);
  if (wait > 0) await sleep(wait);
  await w.click("text=Край на смяната");
  await w.click("nav.tabs >> text=История");

  // ---- holder card from the union (SPEC v1.1): pasted here, scanned on a real phone
  await w.waitForSelector("text=/още не е удостоверена/");
  check("wallet asks for the holder card", true);
  await w.fill('input[placeholder="PSPH1.…"]', HOLDER_CARD);
  await w.click("text=Запази");
  await w.waitForSelector("text=/удостоверена на твое име: ДЕМО РАБОТНИК/", { timeout: 10000 });
  check("the holder card is checked and kept on the phone", true);
  await w.waitForSelector("text=/Печат ✓|Без печат/", { timeout: 120000 });
  const rowText = await w.textContent(".dayrow");
  check("day is sealed with an RFC 3161 token", /Печат ✓ FreeTSA|Печат ✓ DigiCert/.test(rowText), rowText.slice(0, 120));
  await w.click(".dayrow-head");
  await w.waitForSelector(".day-details .day", { timeout: 30000 });
  const own = await w.textContent(".day-details .day");
  check("wallet's own check of the day is green", /ПОТВЪРДЕН/.test(own) && !/С БЕЛЕЖКИ|НЕВАЛИДЕН/.test(own), own.slice(0, 90));
  check("wallet's own check names the holder", /Носител: ДЕМО РАБОТНИК, удостоверен от SYNDDEMO/.test(own), own.slice(0, 200));
  await shot(w, "4-passport.png", true);

  // ---- share
  await w.click("nav.tabs >> text=Сподели");
  await w.check('label.check input[type="checkbox"]');
  await w.selectOption("select >> nth=1", "1");
  await w.click("text=Направи QR за лекаря");
  await w.waitForSelector(".qr-full img", { timeout: 20000 });
  await shot(w, "5-qr.png");
  const url = await w.evaluate(
    () => new Promise((res) => {
      const r = indexedDB.open("pasport");
      r.onsuccess = () => {
        const g = r.result.transaction("shares").objectStore("shares").getAll();
        g.onsuccess = () => res(g.result[0].url);
      };
    }),
  );
  check("share link has the form /v#s=…&k=… and is short", /\/v#s=[\w-]{22}&k=[\w-]{43}$/.test(url) && url.length < 140, `${url.length} chars`);

  await w.click("text=Затвори");

  // ---- the doctor's phone: another browser context, nothing shared with the wallet
  const doctorCtx = await browser.newContext({ bypassCSP: !!AXE, locale: "bg-BG", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const d = await doctorCtx.newPage();
  watch(d, "verify");
  const t0 = Date.now();
  await d.goto(url);
  await d.waitForSelector(".day", { timeout: 30000 });
  const took = Date.now() - t0;
  const before = await d.textContent(".day");
  check("verification within 5 s (V3.2)", took < 5000, `${took} ms`);
  check("before the names are typed the day is yellow with W-16 (SPEC v1.1)", /С БЕЛЕЖКИ/.test(before) && /W-16/.test(before), before.slice(0, 160));
  const shared = await d.evaluate(() => document.body.textContent);
  check("the doctor sees no name before it is typed", !/ДЕМО РАБОТНИК|Демо Работник/.test(shared));
  await shot(d, "6a-verify-holder.png", true);

  // a colleague's name does not fit
  await d.fill(".holder-check input", "Петър Иванов");
  await d.click(".holder-check button");
  await d.waitForSelector("text=/Имената не съвпадат/", { timeout: 5000 });
  check("another person's name does not fit: still yellow", /С БЕЛЕЖКИ/.test(await d.textContent(".day")));
  await shot(d, "6b-verify-wrong-name.png", true);

  // the names from the identity card, typed in any case and spacing
  await d.fill(".holder-check input", ` ${HOLDER_NAME.toLowerCase()}  `);
  await d.click(".holder-check button");
  await d.waitForSelector(".day-green", { timeout: 5000 });
  const dayText = await d.textContent(".day");
  check("doctor sees a green day (AC-04)", /ПОТВЪРДЕН/.test(dayText) && !/С БЕЛЕЖКИ|НЕВАЛИДЕН/.test(dayText), dayText.slice(0, 160));
  check("the names match and the day shows the holder", /Имената съвпадат: ДЕМО РАБОТНИК/.test(await d.textContent("body")) && /Носител: ДЕМО РАБОТНИК/.test(dayText) && /I-03/.test(dayText));
  check("real genTime and the TSA name are shown", /Печат: \d{1,2}\.\d{2}\.\d{2,4}.*UTC.*(FreeTSA|DigiCert)/.test(dayText));
  const pageText = await d.textContent("body");
  check("DEMO banner, I-01 and the root fingerprint are visible", /ДЕМО: 1 минута = 1 час/.test(pageText) && /Мястото е декларирано/.test(pageText) && /[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/.test(pageText));
  check("the key is removed from the address bar", !d.url().includes("#"), d.url());
  check("no W-10: the token was verified in the browser (F-28)", !/W-10/.test(pageText));
  await shot(d, "6-verify-green.png", true);

  // ---- tamper (F-29)
  await d.click("text=Демо: подправи запис");
  await d.click("text=Подправи и провери");
  await d.waitForSelector(".day-red", { timeout: 20000 });
  const red = await d.textContent(".day-red");
  check("tampering turns the day red with E-05 and E-06 (AC-05)", /НЕВАЛИДЕН/.test(red) && /E-05/.test(red) && /E-06/.test(red) && /Записът е променен след измерването/.test(red));
  await shot(d, "7-verify-red.png", true);
  await d.click("text=Върни истинския запис");
  await d.waitForSelector(".day-green", { timeout: 20000 });
  check("restoring the real record is green again", true);

  // ---- bankruptcy
  const s = await boardCtx.newPage();
  watch(s, "site");
  await s.goto(`${BASE}/site`);
  await s.fill('input[type="password"]', ADMIN);
  await s.click("text=Използвай");
  await s.waitForSelector("table tbody tr");
  const stationRow = await s.textContent("table tbody tr");
  check("site view lists the station with its record count", stationRow.includes(ST) && /\d+/.test(stationRow), stationRow.slice(0, 90));
  await shot(s, "8-site.png", true);
  await s.fill(".card-danger input", "FALIT");
  await s.click(".card-danger button");
  await s.waitForSelector("text=Базата на фирмата е изтрита");
  await board.waitForSelector("text=обектът няма станции", { timeout: 15000 });
  const grey = await board.textContent(".board-nodata");
  check("after bankruptcy the board is grey: no stations (AC-03)", /НЯМА ДАННИ — обектът няма станции/.test(grey), grey);
  await shot(board, "9-board-grey.png");

  // the wallet and the doctor's page still work
  await w.click("nav.tabs >> text=История");
  check("wallet still shows the sealed day after the bankruptcy", /Печат ✓/.test(await w.textContent(".dayrow")));
  const d2 = await doctorCtx.newPage();
  await d2.goto(url);
  await d2.waitForSelector(".day", { timeout: 30000 });
  check("the doctor's link still verifies after the bankruptcy", /ПОТВЪРДЕН/.test(await d2.textContent(".day")));

  // offline: the wallet opens from the service worker and shows the saved day (F-24)
  await sleep(1500);
  await phone.setOffline(true);
  await w.reload();
  await w.waitForSelector("nav.tabs", { timeout: 15000 });
  await w.click("nav.tabs >> text=История");
  check("offline: the wallet opens and shows the saved day (F-24)", /Печат ✓/.test(await w.textContent(".dayrow")));
  await shot(w, "10-offline.png", true);
} catch (e) {
  check("flow completed", false, String(e).slice(0, 400));
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: `${SHOTS}/fail-${Math.random().toString(36).slice(2, 6)}.png`, fullPage: true }).catch(() => {});
}
await browser.close();
if (errors.length) console.log("page errors:\n" + [...new Set(errors)].slice(0, 12).join("\n"));
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
