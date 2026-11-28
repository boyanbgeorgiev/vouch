// SPDX-License-Identifier: AGPL-3.0-or-later
// Slide 7 (D-14): the real pages of the app, Ivan's wallet in a phone and the board and the doctor's page in a
// laptop, over the prepared shift of src/tour. One beat per arrow key; the deck moves on after the last one. The
// pages run in frames with ?tour, so nothing here waits on the network or on the devices. D still opens the
// live platform over the slide.
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { BEATS } from "../../tour/data";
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
if (STEPS.length !== BEATS) throw new Error("the slide and the prepared shift disagree on the beats");

const LAST = STEPS.length - 1;
const FORWARD = new Set(["ArrowRight", "PageDown", " ", "Enter"]);
const BACK = new Set(["ArrowLeft", "PageUp", "Backspace"]);

// Coming back from slide 8 lands on the last beat, not on the first: the beat and the moment the slide was left
// are kept for a minute.
let left: { beat: number; at: number } | null = null;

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

export function Tour() {
  const [beat, setBeat] = useState(() => (left && Date.now() - left.at < 60000 && left.beat === LAST ? LAST : 0));
  // each page opens once, at the beat the slide opened with; after that it only hears the beat
  const [first] = useState(beat);
  const root = useRef<HTMLDivElement>(null);
  const at = useRef(beat);
  at.current = beat;

  useEffect(() => () => void (left = { beat: at.current, at: Date.now() }), []);

  // the deck's keys move the beats first; on the first and the last beat they go back to the deck (Pitch.tsx)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector(".pt-grid")) return;
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return;
      const step = FORWARD.has(e.key) && beat < LAST ? 1 : BACK.has(e.key) && beat > 0 ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setBeat(beat + step);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [beat]);

  // the pages hear the beat now, and again when one of them finishes loading
  useEffect(() => {
    const frames = [...(root.current?.querySelectorAll("iframe") ?? [])];
    const tell = (f: HTMLIFrameElement) => f.contentWindow?.postMessage({ tourBeat: at.current }, location.origin);
    frames.forEach(tell);
    const onLoad = (e: Event) => tell(e.currentTarget as HTMLIFrameElement);
    for (const f of frames) f.addEventListener("load", onLoad);
    return () => {
      for (const f of frames) f.removeEventListener("load", onLoad);
    };
  }, [beat]);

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
        <ol className="tour-steps" aria-hidden="true">
          {STEPS.map((s, i) => <li key={i} className={i === beat ? "tour-on" : i < beat ? "tour-done" : undefined} />)}
        </ol>
        <p className="tour-note"><span className="pt-specimen">Истинското приложение · подготвена смяна</span></p>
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
