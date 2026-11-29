// SPDX-License-Identifier: AGPL-3.0-or-later
// /pitch — the deck for the jury, in the product's own design system, with the live platform one key away.
// Keys are read by position (KeyD, KeyN…), so they work on a Bulgarian keyboard layout too:
//   → Space PageDown  next      ← PageUp  back      Home / End  first / last main slide
//   D  the live platform over the slide (D again to come back)      G  all slides, with the appendix
//   N  what to say, for rehearsals      T  the clock      R  restart the clock      F  full screen
import { useCallback, useEffect, useRef, useState } from "react";
import "./pitch.css";
import { SLIDES } from "./slides";

const MAIN = SLIDES.filter((s) => !s.appendix);
const TOTAL = MAIN.reduce((n, s) => n + s.secs, 0);
/** planned seconds on the clock when slide i begins */
const STARTS = SLIDES.map((_, i) => SLIDES.slice(0, i).reduce((n, s) => n + s.secs, 0));

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const label = (i: number) => (SLIDES[i]!.appendix ? `П${i - MAIN.length + 1}` : String(i + 1).padStart(2, "0"));

function fromHash(): number {
  const n = Number.parseInt(location.hash.slice(1), 10);
  return Number.isFinite(n) && n >= 1 && n <= SLIDES.length ? n - 1 : 0;
}

/** The pages of the live platform the D layer can show, by path. */
const DEMO_PAGES: [string, string][] = [["/stage", "Сцена"], ["/wallet", "Портфейл"], ["/board", "Табло"], ["/site", "Обект"]];
const pageOf = (path: string) => DEMO_PAGES.find(([p]) => path === p || path.startsWith(`${p}/`))?.[0] ?? null;

export default function Pitch() {
  const [index, setIndex] = useState(fromHash);
  const [demo, setDemo] = useState(false);
  const [demoLoaded, setDemoLoaded] = useState(false);
  const [notes, setNotes] = useState(false);
  const [grid, setGrid] = useState(false);
  const [showClock, setShowClock] = useState(true);
  const [started, setStarted] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const frame = useRef<HTMLIFrameElement>(null);
  const [demoPath, setDemoPath] = useState("/stage");
  const slide = SLIDES[index]!;

  // One bar for the whole platform: the frame's own router moves to the page, so the wallet keeps its state
  const openPage = useCallback((path: string) => {
    const win = frame.current?.contentWindow;
    try {
      if (!win) throw new Error("no frame yet");
      if (win.location.pathname !== path) {
        win.history.pushState(null, "", path);
        win.dispatchEvent(new PopStateEvent("popstate"));
      }
    } catch {
      if (frame.current) frame.current.src = path;
    }
    setDemoPath(path);
    frame.current?.focus();
  }, []);

  const go = useCallback((to: number) => {
    const next = Math.max(0, Math.min(SLIDES.length - 1, to));
    setIndex(next);
    // the clock starts when the presenter leaves the cover
    if (next > 0) setStarted((t) => t ?? Date.now());
    setNow(Date.now());
  }, []);

  const toggleDemo = useCallback(() => {
    setDemoLoaded(true);
    setDemo((on) => !on);
  }, []);

  useEffect(() => {
    document.title = "Vouch · питч";
    return () => {
      document.title = "Vouch";
    };
  }, []);

  useEffect(() => {
    history.replaceState(null, "", `#${index + 1}`);
    // the platform is warm one slide before it is needed
    if (SLIDES[index + 1]?.id === "live" || slide.id === "live") setDemoLoaded(true);
  }, [index, slide.id]);

  useEffect(() => {
    if (started === null) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [started]);

  // focus follows the layer on top: the platform takes the keys while it is open
  useEffect(() => {
    if (demo) frame.current?.focus();
    else window.focus();
  }, [demo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return;
      if (e.code === "KeyD") return toggleDemo();
      if (e.key === "Escape") {
        setDemo(false);
        setGrid(false);
        return;
      }
      if (demo) return;
      switch (e.code) {
        case "KeyG": return setGrid((on) => !on);
        case "KeyN": return setNotes((on) => !on);
        case "KeyT": return setShowClock((on) => !on);
        case "KeyR": setNow(Date.now()); return setStarted(index > 0 ? Date.now() : null);
        case "KeyF": return void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
      }
      if (grid) return;
      switch (e.key) {
        case "ArrowRight": case "PageDown": case " ": case "Enter": e.preventDefault(); return go(index + 1);
        case "ArrowLeft": case "PageUp": case "Backspace": e.preventDefault(); return go(index - 1);
        case "Home": return go(0);
        case "End": return go(MAIN.length - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, demo, grid, go, toggleDemo]);

  // The platform runs in a frame, and its phones in frames inside it: D and Esc must bring the slides back
  // from any of them. A page that navigates gets a new document, so the documents are what we remember.
  useEffect(() => {
    if (!demo) return;
    const seen = new WeakSet<Document>();
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable);
      if (e.key === "Escape" || (e.code === "KeyD" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) setDemo(false);
    };
    const docs: Document[] = [];
    const hook = (win: Window | null | undefined) => {
      try {
        const doc = win?.document;
        if (!doc) return;
        if (!seen.has(doc)) {
          seen.add(doc);
          docs.push(doc);
          doc.addEventListener("keydown", onKey);
        }
        for (let i = 0; i < win.frames.length; i++) hook(win.frames[i]);
      } catch {
        /* a frame from somewhere else: not ours to listen to */
      }
    };
    // a link inside the platform moves the frame too: the bar follows it
    const follow = () => {
      try {
        const page = pageOf(frame.current?.contentWindow?.location.pathname ?? "");
        if (page) setDemoPath(page);
      } catch {
        /* not readable: keep the last page */
      }
    };
    hook(frame.current?.contentWindow);
    follow();
    const id = setInterval(() => {
      hook(frame.current?.contentWindow);
      follow();
    }, 1000);
    return () => {
      clearInterval(id);
      for (const doc of docs) doc.removeEventListener("keydown", onKey);
    };
  }, [demo]);

  const elapsed = started === null ? 0 : Math.max(0, (now - started) / 1000);
  const plan = STARTS[index]!;
  const late = started !== null && !slide.appendix && elapsed > plan + slide.secs + 5;
  const count = slide.appendix ? `ПРИЛОЖЕНИЕ ${label(index)}` : `${label(index)} / ${String(MAIN.length).padStart(2, "0")}`;

  return (
    <div className={notes ? "pitch pitch-notes" : "pitch"} data-tone={slide.tone ?? "paper"}>
      <main className="pt-slide" aria-label={slide.title}>
        <header className="pt-head">
          <img src={slide.tone === "ink" ? "/brand/vouch-mark-white.svg" : "/brand/vouch-mark.svg"} alt="" aria-hidden="true" />
          <span className="pt-sec">{slide.sec}</span>
          <span className="pt-count">{count}</span>
        </header>
        {/* a new key per slide: its entrance plays again each time it is opened */}
        <div className="pt-body" key={slide.id}>{slide.body({ openDemo: toggleDemo })}</div>
        <footer className="pt-foot">
          <span className="pt-src">{slide.src ?? ""}</span>
          {showClock && started !== null ? (
            <span className={late ? "pt-meta pt-meta-late" : "pt-meta"}>{clock(elapsed)}{slide.appendix ? "" : ` · по план до ${clock(plan + slide.secs)}`}</span>
          ) : null}
        </footer>
      </main>

      {notes ? (
        <aside className="pt-notes" aria-label="Какво се казва">
          <div>
            {slide.cue ? <p className="pt-cue">{slide.cue}</p> : null}
            {slide.say.map((p) => <p key={p}>{p}</p>)}
          </div>
          <aside>
            <b>{clock(elapsed)}</b>
            {slide.appendix ? "приложение" : `този слайд: ${slide.secs} s · край на ${clock(plan + slide.secs)} от ${clock(TOTAL)}`}
          </aside>
        </aside>
      ) : null}

      {demoLoaded ? (
        <section className="pt-demo" hidden={!demo} aria-label="Живата платформа">
          <div className="pt-demo-bar">
            <span className="live" aria-hidden="true" />
            <strong>НА ЖИВО</strong>
            <nav className="pt-demo-nav" aria-label="Страници на платформата">
              {DEMO_PAGES.map(([path, name]) => (
                <button key={path} type="button" className="pt-demo-tab" aria-current={demoPath === path ? "page" : undefined} onClick={() => openPage(path)}>{name}</button>
              ))}
            </nav>
            <span className="mono">{location.host}{demoPath}</span>
            <button type="button" className="pt-demo-back" onClick={() => setDemo(false)}>Обратно към слайдовете · D</button>
          </div>
          <iframe ref={frame} src="/stage" title="Vouch: живата платформа" tabIndex={demo ? 0 : -1} />
        </section>
      ) : null}

      {grid ? (
        <nav className="pt-grid" aria-label="Всички слайдове">
          <div className="pt-grid-cols">
            {[false, true].map((appendix) => (
              <div key={String(appendix)}>
                <h2>{appendix ? "Приложение: за въпросите" : `Петте минути · ${clock(TOTAL)}`}</h2>
                {SLIDES.map((s, i) => (!!s.appendix === appendix ? (
                  <button key={s.id} type="button" aria-current={i === index ? "page" : undefined} onClick={() => { go(i); setGrid(false); }}>
                    <span>{label(i)}</span>
                    <span>{s.title}</span>
                    <span>{appendix ? "" : `${clock(STARTS[i]!)}`}</span>
                  </button>
                ) : null))}
              </div>
            ))}
          </div>
          <p className="pt-keys">
            <span><kbd>→</kbd>напред</span><span><kbd>←</kbd>назад</span><span><kbd>D</kbd>живата платформа</span><span><kbd>G</kbd>всички слайдове</span>
            <span><kbd>N</kbd>какво се казва</span><span><kbd>T</kbd>часовник</span><span><kbd>R</kbd>часовникът от нула</span><span><kbd>F</kbd>цял екран</span>
          </p>
        </nav>
      ) : null}
    </div>
  );
}
