// SPDX-License-Identifier: AGPL-3.0-or-later
// Slide 7 (D-14): the real pages of the app, Ivan's wallet in a phone and the board and the doctor's page in a
// laptop, over a simulated shift (src/tour). The control panel is the badge and the station: the presenter sets
// the noise and the heat, the shift runs on a fast clock, and the pages show the new readings at once. The arrow
// keys move the story one beat at a time; the deck moves on after the last one. Nothing here waits on the network
// or the devices. D still opens the live platform over the slide.
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { advance, BANKRUPT_BEAT, BEATS, defaultState, goTo, HEAT_LEVELS, NOISE_LEVELS, SPEED, type TourState } from "../../tour/data";
import { Phone } from "../stage/parts";
import "./tour.css";

type Screen = "phone" | "board" | "doctor";

const STEPS: { screen: Screen; who: string; say: string }[] = [
  { screen: "phone", who: "Телефонът на Иван", say: "Смяната тече. Значката праща само на неговия телефон." },
  { screen: "phone", who: "Телефонът на Иван", say: "Пуска къртача. Дозата расте." },
  { screen: "board", who: "Таблото на обекта", say: "Жегата е обща. Всеки екип има свой режим." },
  { screen: "phone", who: "Телефонът на Иван", say: "Край на смяната. Денят е запечатан." },
  { screen: "board", who: "Таблото на обекта", say: "Фирмата фалира. Таблото угасва." },
  { screen: "phone", who: "Телефонът на Иван", say: "Дните са при Иван. Той ги дава на лекар." },
  { screen: "doctor", who: "Лаптопът на лекаря", say: "Без профил. Браузърът проверява всичко сам." },
];
if (STEPS.length !== BEATS) throw new Error("the slide and the simulated shift disagree on the beats");

const LAST = STEPS.length - 1;
const FORWARD = new Set(["ArrowRight", "PageDown", " ", "Enter"]);
const BACK = new Set(["ArrowLeft", "PageUp", "Backspace"]);
const TICK_MS = 250;
const unix = () => Math.floor(Date.now() / 1000);
const num = (v: number) => v.toLocaleString("bg-BG", { maximumFractionDigits: 1 });

// Coming back from slide 8 within a minute finds the shift where it was left; later the walk-through starts over.
let left: { state: TourState; at: number } | null = null;

/** A laptop drawn around a 1440 × 900 screen, scaled to the width of its box. */
function Laptop({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={box} className="laptop">
      <div className="laptop-body" style={{ transform: `scale(${w > 0 ? w / 1680 : 1})` }}>
        <div className="laptop-lid">
          <i className="laptop-cam" aria-hidden="true" />
          <div className="laptop-screen">{children}</div>
        </div>
        <div className="laptop-base" aria-hidden="true"><i /></div>
      </div>
    </div>
  );
}

interface PanelProps {
  state: TourState;
  setNoise: (db: number) => void;
  setHeat: (c: number) => void;
  restart: () => void;
}

/** The badge and the station, simulated: what the presenter sets is what the pages receive. */
function Panel({ state, setNoise, setHeat, restart }: PanelProps) {
  const running = state.endedAt === null;
  const site = state.beat < BANKRUPT_BEAT;
  // a click gives the focus back to the page, so the clicker's Enter and Space still move the story
  const press = (f: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    f();
    e.currentTarget.blur();
  };
  return (
    <section className="tour-panel" aria-label="Пулт на демото">
      <p className="tour-panel-h">
        <span className="pt-label">Пулт · симулирани уреди</span>
        <span className="tour-clock">{running ? <><i className="tour-live" aria-hidden="true" />1 s = {SPEED / 60} мин работа</> : "смяната е приключила"}</span>
      </p>
      <div className="tour-row" role="group" aria-label="Шумът, който значката мери">
        <span className="tour-row-k">Значка</span>
        {NOISE_LEVELS.map(([db, name], i) => (
          <button key={db} type="button" disabled={!running} aria-pressed={state.laeq === db} className="tour-btn" onClick={press(() => setNoise(db))}>
            <b>{name}</b><small>{i + 1} · {db} dB</small>
          </button>
        ))}
      </div>
      <div className="tour-row" role="group" aria-label="Жегата, която станцията мери">
        <span className="tour-row-k">Станция</span>
        {HEAT_LEVELS.map((c) => (
          <button key={c} type="button" disabled={!site} aria-pressed={state.wbgt === c} className="tour-btn" onClick={press(() => setHeat(c))}>
            <b>{num(c)}</b><small>°C WBGT</small>
          </button>
        ))}
      </div>
      <p className="tour-keys">
        <span><kbd>1</kbd>–<kbd>4</kbd> шум</span>
        <span><kbd>↑</kbd><kbd>↓</kbd> жега</span>
        <button type="button" onClick={press(restart)}><kbd>0</kbd> отначало</button>
        <span><kbd>K</kbd> скрий пулта</span>
      </p>
    </section>
  );
}

export function Tour() {
  const [state, setState] = useState<TourState>(() => (left && Date.now() - left.at < 60000 ? left.state : defaultState(0, unix())));
  const [panel, setPanel] = useState(true);
  // each page opens once, at the beat the slide opened with; after that it hears the whole shift
  const [first] = useState(state.beat);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => () => void (left = { state: latest.current, at: Date.now() }), []);

  // the fast clock of the shift
  useEffect(() => {
    let last = performance.now();
    const id = setInterval(() => {
      const t = performance.now();
      setState((s) => advance(s, t - last));
      last = t;
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

  const setNoise = (db: number) => setState((s) => (s.endedAt === null ? { ...s, laeq: db } : s));
  const setHeat = (c: number) => setState((s) => (s.beat < BANKRUPT_BEAT ? { ...s, wbgt: c } : s));
  const stepHeat = (d: number) => setState((s) => {
    if (s.beat >= BANKRUPT_BEAT) return s;
    const at = HEAT_LEVELS.findIndex((c) => c >= s.wbgt);
    const i = Math.max(0, Math.min(HEAT_LEVELS.length - 1, (at === -1 ? HEAT_LEVELS.length - 1 : at) + d));
    return { ...s, wbgt: HEAT_LEVELS[i]! };
  });
  const restart = () => setState(defaultState(0, unix()));

  // The deck's keys move the beats first; on the first and the last beat they go back to the deck (Pitch.tsx).
  // 1–4, ↑ ↓, 0 and K belong to the panel while this slide is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector(".pt-grid")) return;
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return;
      const beat = latest.current.beat;
      const digit = /^(?:Digit|Numpad)([0-4])$/.exec(e.code)?.[1];
      if (FORWARD.has(e.key) && beat < LAST) setState((s) => goTo(s, s.beat + 1, Date.now()));
      else if (BACK.has(e.key) && beat > 0) setState((s) => goTo(s, s.beat - 1, Date.now()));
      else if (e.key === "ArrowUp") stepHeat(1);
      else if (e.key === "ArrowDown") stepHeat(-1);
      else if (digit === "0") restart();
      else if (digit) setNoise(NOISE_LEVELS[Number(digit) - 1]![0]);
      else if (e.code === "KeyK") setPanel((p) => !p);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the pages hear the shift on every change, and again when one of them finishes loading
  useEffect(() => {
    for (const f of root.current?.querySelectorAll("iframe") ?? []) f.contentWindow?.postMessage({ tourState: state }, location.origin);
  }, [state]);
  useEffect(() => {
    const frames = [...(root.current?.querySelectorAll("iframe") ?? [])];
    const onLoad = (e: Event) => (e.currentTarget as HTMLIFrameElement).contentWindow?.postMessage({ tourState: latest.current }, location.origin);
    for (const f of frames) f.addEventListener("load", onLoad);
    return () => {
      for (const f of frames) f.removeEventListener("load", onLoad);
    };
  }, []);

  const beat = state.beat;
  const step = STEPS[beat]!;
  const laptop = step.screen !== "phone";
  return (
    <div className="tour" ref={root}>
      <div className="tour-text">
        <p className="tour-n">{String(beat + 1).padStart(2, "0")} <span>/ {String(STEPS.length).padStart(2, "0")}</span></p>
        <div key={beat} className="tour-line">
          <p className="pt-label tour-who an">{step.who}</p>
          <p className="tour-say an" style={{ "--i": 1 } as CSSProperties}>{step.say}</p>
        </div>
        {panel ? <Panel state={state} setNoise={setNoise} setHeat={setHeat} restart={restart} /> : null}
        <ol className="tour-steps" aria-hidden="true">
          {STEPS.map((s, i) => <li key={s.say} className={i === beat ? "tour-on" : i < beat ? "tour-done" : undefined} />)}
        </ol>
        <p className="tour-note"><span className="pt-specimen">Истинското приложение · симулирани уреди</span></p>
      </div>
      <div className="tour-stage">
        <div className="tour-dev tour-phone" data-off={laptop || undefined} aria-hidden={laptop}>
          <Phone src={`/wallet?tour=${first}&lang=bg`} title="Портфейлът на Иван" />
        </div>
        <div className="tour-dev tour-laptop" data-off={!laptop || undefined} aria-hidden={!laptop}>
          <Laptop>
            <iframe src={`/board?tour=${first}&lang=bg`} title="Таблото на обекта" tabIndex={-1} data-off={step.screen === "doctor" || undefined} />
            <iframe src={`/v?tour=${first}&lang=bg`} title="Страницата на лекаря" tabIndex={-1} data-off={step.screen !== "doctor" || undefined} />
          </Laptop>
        </div>
      </div>
    </div>
  );
}
