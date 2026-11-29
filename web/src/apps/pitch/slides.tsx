// SPDX-License-Identifier: AGPL-3.0-or-later
// The slides of /pitch: what is on the screen, what is said, and when. Every number carries its source
// (docs/pitch-prep.md); a number without a source does not go on a slide. The speaking plan is docs/pitch.md.
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import QRCode from "qrcode";
import { Gauge, Icon, Live, Mark, PhaseBar, Status, StatusField } from "../../ui/ui";
import { PhoneFrame } from "../stage/parts";
import { type LogoName, TechLogo } from "./logos";
import { Tour } from "./Tour";

export interface SlideDef {
  id: string;
  /** the label in the head of the page */
  sec: string;
  /** the plain title, for the overview */
  title: string;
  /** planned seconds on this slide in the five-minute run; 0 for the appendix */
  secs: number;
  /** what is said, a paragraph per breath */
  say: string[];
  /** what the presenter does */
  cue?: string;
  src?: string;
  body: (p: { openDemo: () => void }) => ReactNode;
  appendix?: boolean;
  /** the ground of the slide: paper unless said */
  tone?: "ink" | "ember";
}

/** The QR code of the jury's keychain: the same short address, drawn in the page's own ink and paper. */
function Qr({ label }: { label: string }) {
  const [src, setSrc] = useState("");
  const url = `${location.origin}/q/demo`;
  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const dark = css.getPropertyValue("--ink").trim();
    const light = css.getPropertyValue("--sheet").trim();
    QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 720, color: { dark, light } }).then(setSrc, () => setSrc(""));
  }, [url]);
  return (
    <div className="pt-qr">
      {src ? <img src={src} alt={`QR код: ${url}`} /> : null}
      <p className="pt-label">{label}</p>
      <p className="mono">{location.host}</p>
    </div>
  );
}

const T = ({ children }: { children: ReactNode }) => <sub>{children}</sub>;

/** The place of an element in its slide's entrance: 130 ms per step (pitch.css, .an). */
const i = (n: number) => ({ "--i": n }) as CSSProperties;

/** A number that counts up to its value when the slide opens. With reduced motion it is simply there. */
function Count({ to, from = 0, ms = 1100, delay = 250 }: { to: number; from?: number; ms?: number; delay?: number }) {
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [v, setV] = useState(still ? to : from);
  useEffect(() => {
    if (still) return;
    let raf = 0;
    const t0 = performance.now() + delay;
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      setV(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, from, ms, delay, still]);
  return <>{String(v).replace(/\B(?=(\d{3})+$)/g, "\u00a0")}</>;
}

/** One stroke weight, drawn here, like the icons of the app. */
const ICONS = {
  ball: <><circle className="f" cx="24" cy="19" r="12" /><path d="M24 31v10M15 42h18" /></>,
  server: <><rect x="9" y="9" width="30" height="12" rx="2" /><rect x="9" y="27" width="30" height="12" rx="2" /><path d="M15 15h.01M15 33h.01" /></>,
  board: <><rect x="6" y="8" width="36" height="26" rx="2" /><path d="M12 15h24M12 21h24M12 27h14M24 34v7M16 42h16" /></>,
  badge: <><rect x="13" y="6" width="22" height="36" rx="5" /><circle className="f" cx="24" cy="19" r="4" /><path d="M17 30c2 2.500 4.500 3.500 7 3.500s5-1 7-3.500" /></>,
  relay: <><rect x="6" y="12" width="36" height="25" rx="2" /><path d="m6 14 18 13 18-13" /></>,
  phone: <><rect x="14" y="4" width="20" height="40" rx="4" /><path d="M21 38h6" /></>,
  hash: <path d="M18 8l-4 32M34 8l-4 32M9 18h32M7 30h32" />,
  stamp: <><circle cx="24" cy="24" r="16" /><path d="m16 24 6 6 11-12" /></>,
  check: <><rect x="6" y="8" width="36" height="30" rx="3" /><path d="M6 16h36M16 27l5 5 10-10" /></>,
} as const;

/** A lane of the system: its three parts, and what runs between each two of them (the protocol, and what it carries). */
const FLOW: { name: string; who: string; cls: string; nodes: [keyof typeof ICONS, string, string][]; links: [string, string][] }[] = [
  { name: "Обектът", who: "публичен", cls: "", nodes: [["ball", "Черна топка", "мери жегата: WBGT"], ["server", "Сървър на обекта", "само това държи фирмата"], ["board", "Табло", "кой екип да почива"]], links: [["MQTT · WSS", "подписани 130 B"], ["HTTPS", "пита на 2 s"]] },
  { name: "Тялото", who: "твое", cls: "pt-flow-body", nodes: [["badge", "Значка", "мери шума, не записва звук"], ["relay", "Реле на синдиката", "трие след доставка"], ["phone", "Портфейл", "проверява всеки подпис"]], links: [["MQTT · WSS", "подписани 130 B"], ["HTTPS", "пита на 5 s"]] },
  { name: "Доказателството", who: "оцелява", cls: "pt-flow-proof", nodes: [["hash", "Отпечатък на деня", "смята го телефонът"], ["stamp", "Времеви печат", "B-Trust, БОРИКА"], ["check", "Проверка", "в браузъра на лекаря"]], links: [["RFC 3161", "само 32 байта"], ["QR код", "ключът е след #"]] },
];

/** The test record B1 of spec/vectors.json: a badge at 94 dB(A), linked to the station's record of the same moment. */
const B1 = "0102ab7576fc3cbd36880100000020a60a6b0000bc420000cb4200002041000000002297ca736bdfb90c349145b5aa02f2ab47658b86cadeaa9b7aecc0379a13298aa4207757c3ba4e1a929a1ee34ae831951bb313302fe3e3430741c435c39d103f79ffff68356ac31055b36f9b207de4993d414c1fcc188bc7a1cb13d1e3a3b50f";
const BYTES = B1.match(/../g)!;
/** D-01 (SPEC §4.1): offset, size, the field, what it holds in B1, and its name on the bar where there is room for one */
const FIELDS: [number, number, string, string, string?][] = [
  [0, 1, "версия", "1"],
  [1, 1, "вид устройство", "2 = значка"],
  [2, 8, "номер на устройството", "началото на публичния ключ"],
  [10, 4, "брояч", "само расте: липсващ запис се вижда"],
  [14, 4, "час", "28.11.2026, 10:00:00 UTC"],
  [18, 16, "четири измервания", "94,0 dB(A) · макс. 101,5 · 10 s · 0 %", "4 измервания"],
  [34, 32, "отпечатък на записа на станцията", "SHA-256: шумът е вързан към жегата", "отпечатък на станцията"],
  [66, 64, "подпис", "Ed25519 върху байтове 0–65", "подпис на устройството"],
];

/** The board's three teams at WBGT 30,9 °C: name, minutes of work and of rest in each hour, the field. */
const REGIMES: [string, string, number, number, string][] = [
  ["Екип А", "лека работа", 55, 5, "tone-bg-red"],
  ["Екип Б", "тежка работа", 10, 50, "tone-bg-red"],
  ["Нови", "несвикнали", 0, 60, "pt-mteam-stop"],
];

/** Behind the scenes, in the order it happened: the file in /deck/making, its caption, and the one landscape shot. */
const MAKING: [string, string, boolean?][] = [
  ["01", "В магазина за инструменти"],
  ["02", "Прибиране с пръта"],
  ["03", "Прътът и вечерята"],
  ["04", "Боядисваме топката в черно"],
  ["05", "Тест на Черната топка с горелка"],
  ["06", "Стойката е готова", true],
  ["07", "Почивка между компилациите"],
];

/** What the system is built with, by where the code runs. Every name is in the repository. */
const STACK: { name: string; where: string; logos: LogoName[]; items: [string, string][] }[] = [
  { name: "Устройства", where: "фърмуер", logos: ["espressif", "cplusplus", "platformio"], items: [["ESP32", "WROOM-32 за станцията, S3 за значката"], ["C++ · PlatformIO · FreeRTOS", "един код, два профила"], ["Monocypher", "Ed25519 в чипа; ключът стои в NVS"], ["Микрофон · АЦП 48 kHz", "A-тегло и ниво, смятани в уреда"], ["DS18B20 ×2 · DHT22", "глобус, мокър термометър, въздух"]] },
  { name: "Транспорт", where: "между частите", logos: ["mqtt", "eclipsemosquitto"], items: [["MQTT през WSS :443", "Mosquitto, QoS 1, права по устройство"], ["HTTPS", "всичко от браузъра; резервен път за уредите"], ["Партиди до 32 записа", "опашка в уреда, ако няма мрежа"], ["Сертификат от 130 B", "издателят заверява ключа на уреда"]] },
  { name: "Сървър", where: "един процес", logos: ["python", "fastapi", "sqlite"], items: [["Python · FastAPI", "обект, реле и регистър"], ["3 × SQLite", "три отделни файла: фалитът трие един"], ["aiomqtt", "приема записите от брокера"], ["RFC 3161 клиент", "B-Trust, после FreeTSA и DigiCert"]] },
  { name: "Телефон и браузър", where: "без инсталация", logos: ["typescript", "react", "vite", "pwa"], items: [["TypeScript · React · Vite", "портфейл, табло, проверка"], ["PWA · IndexedDB", "работи без мрежа; данните са в телефона"], ["noble: curves, hashes, ciphers", "Ed25519, SHA-256, XChaCha20-Poly1305"], ["pkijs · Web Worker", "печатът се проверява в браузъра"]] },
];

export const SLIDES: SlideDef[] = [
  {
    id: "cover",
    tone: "ink",
    sec: "LiberHack Ed. 2",
    title: "Vouch",
    secs: 7,
    cue: "Ключодържателите са раздадени преди началото. Топката и значката са на масата.",
    say: ["Добър ден. Ние сме Vouch: доказателство за шума и жегата, в които работиш. Ключодържателят пред вас води към живата платформа. Сканирайте го."],
    // The cover says what the product is before anyone speaks, and under the line what each side gets from it:
    // the worker, the company and the doctor. The slogan closes the talk.
    body: () => (
      <div className="pt-cover">
        <div className="pt-cover-main">
          <div>
            <img className="pt-cover-logo an" src="/brand/vouch-logo-white.svg" alt="Vouch" />
            <h1 className="pt-mega" style={{ marginTop: "0.6em" }}>
              <span className="an pt-ember" style={i(2)}>Доказателство</span>
              <span className="an" style={i(3)}>за шума и жегата,</span>
              <span className="an" style={i(4)}>в които си работил.</span>
            </h1>
            <p className="pt-big an" style={i(7)}>Мери се на място. Подписва се в устройството. Остава в твоя телефон, и когато фирмата я няма.</p>
          </div>
        </div>
        <ul className="pt-cover-three">
          {([["Работникът", "доказателство в джоба"], ["Фирмата", "кога екипът да почива"], ["Лекарят", "проверка без профил"]] as const).map(([what, how], n) => (
            <li key={what} className="an" style={i(9 + n)}><span className="pt-label">{what}</span><b>{how}</b></li>
          ))}
        </ul>
      </div>
    ),
  },
  {
    id: "worker",
    sec: "Проблемът · човекът",
    title: "Иван е на 25 и държи къртач.",
    secs: 30,
    say: [
      "Това е Иван. На 25 хваща къртача. Къртачът е 94 децибела. Европейската директива за шума на работа слага граница: 85 децибела за осем часа, а над нея антифоните са задължителни. При 94 децибела Иван стига тази граница за един час.",
      "Той кърти двайсет години. На 50 вече не чува и трябва да докаже на какво е бил изложен. Фирмата мери шума само ако сама прецени, че трябва. И за разлика от раковите вещества, няма правило да пази измерванията десетилетия. Ако изобщо ги е имало, били са при фирмата. А фирмата отдавна я няма.",
    ],
    src: "Директива 2003/10/ЕО, чл. 3 и 6, и Наредба № 6/2005: 85 dB(A) за 8 h е горната стойност за действие, над нея антифоните са задължителни; 87 dB(A) е граничната стойност, с антифоните. 100 % доза = 85 dB(A) за 8 h, +3 dB = двойна доза. Възраст при диагнозата 48–54,6 г. в едно изследване (PMC6924191). Работодателят оценява риска и мери „при необходимост“ (Директива 2003/10/ЕО, чл. 4, ал. 1), а записите остават при него; при канцерогени досиетата се пазят 40 години и се предават на държавата при закриване (Директива 2004/37/ЕО, чл. 15), за шум и жега такова правило няма. Иван е пример, не реален човек.",
    body: () => (
      <>
        <h1 className="pt-title an">Иван е на 25 и държи къртач.</h1>
        <div className="pt-cols pt-cols-2" style={{ marginTop: "1.2em", flex: "none" }}>
          <div className="an" style={i(1)}>
            <p className="pt-fig pt-fig-xl"><Count from={60} to={94} /><small>dB(A)</small></p>
            <div className="pt-dose">
              <div className="pt-dose-top"><span className="pt-label">Дневна доза шум</span><b>100 % за 1 час</b></div>
              <div className="pt-dose-track"><i /></div>
            </div>
          </div>
          <div className="an" style={i(2)}>
            <span className="pt-label">За колко време се изчерпва дозата</span>
            <div className="pt-bars">
              {([["85 dB(A)", 100, "8 ч"], ["88 dB(A)", 50, "4 ч"], ["91 dB(A)", 25, "2 ч"], ["94 dB(A)", 12.5, "1 ч"], ["97 dB(A)", 6.25, "30 мин"]] as const).map(([db, w, t], n) => (
                <div key={db} className={n === 3 ? "pt-bar pt-bar-on" : "pt-bar"}><span>{db}</span><span><i className="an-x" style={{ width: `${w}%`, ...i(4 + n) }} /></span><b>{t}</b></div>
              ))}
            </div>
          </div>
        </div>
        <div className="pt-life an" style={i(6)} role="img" aria-label="От 25 до 45 години: двайсет години с къртача. На 50: увреден слух.">
          <div className="pt-life-span an-x" style={i(9)} />
          <div className="pt-life-line" />
          <div className="pt-at pt-at-l"><b>25 г.</b><i /><span>хваща къртача</span></div>
          <div className="pt-at pt-at-m"><b>45 г.</b><i /><span>двайсет години по-късно</span></div>
          <div className="pt-at pt-at-r"><b>50 г.</b><i /><span>не чува</span></div>
        </div>
        <p className="pt-say an" style={i(22)}>На 50: <span className="pt-prove">„Докажи.“</span> Записите са били при фирмата.</p>
      </>
    ),
  },
  {
    id: "evidence",
    tone: "ink",
    sec: "Проблемът · доказателството изчезва",
    title: "Признати професионални болести в България за 2024 г.: 11",
    secs: 18,
    say: [
      "Това не е рядък случай. През 2019 година, по Евростат, в България е закрито почти всяко трето предприятие, най-високият дял в Европейския съюз.",
      "А за цялата 2024 година, по данни на НОИ, в страната са признати само единайсет случая на професионална болест. Във Франция са над петдесет хиляди. Българите не са по-здрави: липсва доказателството.",
    ],
    src: "НОИ, 2009–2024. Франция: годишен доклад за 2024 г. (около 90 % мускулно-скелетни). Евростат: закрити предприятия, всички сектори, средно за ЕС 8,3 %. „Около 400 пъти“ е наша сметка; квадратите са в този мащаб.",
    body: () => (
      <>
        <div className="pt-vs">
          <div>
            <span className="pt-label an">България · 2024</span>
            <p className="pt-fig pt-fig-xl pt-ember an" style={i(1)}><Count to={11} ms={700} /></p>
            <p className="pt-cap an" style={i(2)}>признати професионални болести в цялата страна</p>
            <p className="pt-from an" style={i(2)}>НОИ, 2024</p>
          </div>
          <div className="pt-squares">
            <i className="pt-sq-s an-pop" style={i(3)} />
            <div className="pt-sq-l an-pop" style={i(6)}>
              <span className="pt-label">Франция · 2024</span>
              <b><Count to={50598} ms={1400} delay={1100} /></b>
              <p>На глава от населението: около 400 пъти повече.</p>
              <span className="pt-from">годишен доклад за Франция, 2024</span>
            </div>
          </div>
        </div>
        <div className="pt-firms an" style={i(9)}>
          <div className="pt-firms-row">{Array.from({ length: 10 }, (_, n) => <i key={n} className={n >= 7 ? "pt-off" : undefined} style={i(n - 7)} />)}</div>
          <b>29,5 %</b>
          <p>от фирмите в България са закрити само за 2019 г. Най-много в ЕС.<span className="pt-from">Евростат</span></p>
        </div>
      </>
    ),
  },
  {
    id: "heat",
    tone: "ember",
    sec: "Проблемът · жегата",
    title: "Опасната жега не идва само с червения код.",
    secs: 12,
    say: ["Същото е с жегата. По данни на Международната организация на труда девет от десет излагания на опасна жега на работа са извън горещите вълни, а само при тях има строги мерки. Обща максимална температура за работа в Европейския съюз все още няма."],
    src: "МОТ, 2024: излагане на прекомерна жега извън горещите вълни. ISGlobal / Nature Medicine: лято 2024 г., цялото население на България, не само работещите.",
    body: () => (
      <>
        <h1 className="pt-title an">Опасната жега не идва само с червения код.</h1>
        <div className="pt-dots" role="img" aria-label="Девет от десет">{Array.from({ length: 10 }, (_, n) => <i key={n} className={n === 9 ? "an-pop pt-off" : "an-pop"} style={i(1 + n)} />)}</div>
        <div className="pt-heat">
          <p className="pt-fig an" style={i(8)}><Count to={9} ms={900} delay={300} /><small>от 10</small></p>
          <div className="an" style={i(10)}>
            <p className="pt-big">излагания на опасна жега на работа са <b>извън</b> горещите вълни.<span className="pt-from">МОТ, 2024</span></p>
            <p className="pt-fact"><b>530 на милион</b>смъртни случая от жега в България, лято 2024<span className="pt-from">Nature Medicine</span></p>
            <p className="pt-fact"><b>0</b>общи правила в ЕС за максимална температура на работа</p>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "two",
    sec: "Решението",
    title: "Днес пази. След 20 години доказва.",
    secs: 27,
    say: [
      "Vouch прави две неща. Днес таблото казва на всеки екип колко да работи и колко да почива: петдесет и пет на пет значи петдесет и пет минути работа и пет почивка във всеки час, по границите на NIOSH. Колкото по-тежка е работата, толкова повече почивка. А значката показва на работника шума, който поема.",
      "След двайсет години всеки ден е подписан запис в телефона му и лекарят го проверява сам.",
    ],
    src: "Режимите са от живото табло при WBGT 30,9 °C, по границите на NIOSH / ACGIH за натоварването: те не са българска норма. Двата телефона показват един и същ ден. Не е медицински съвет.",
    body: () => (
      <>
        <h1 className="pt-title an">Днес пази. След 20 години доказва.</h1>
        <div className="pt-two">
          <section className="pt-today">
            <span className="pt-label an" style={i(1)}>Днес · на смяната</span>
            <div className="pt-scene">
              <div className="pt-mboard an" style={i(2)}>
                <p className="pt-mboard-h"><span>Табло · жега WBGT</span><b>30,9<small> °C</small></b></p>
                {REGIMES.map(([team, load, work, rest, cls], n) => (
                  <div key={team} className={`pt-mteam ${cls} an-x`} style={i(4 + n)}>
                    <div className="pt-mteam-top"><span>{team}<small>{load}</small></span><b>{work === 0 ? "■ СТОП" : `${work} / ${rest}`}</b></div>
                    <span className="pt-hour" aria-hidden="true"><i style={{ width: `${(work / 60) * 100}%` }} /></span>
                  </div>
                ))}
                <p className="pt-mlegend an" style={i(8)}>
                  <span className="pt-mlegend-def"><b>55 / 5</b> = 55 мин работа, 5 мин почивка във всеки час</span>
                  <span><i className="pt-key-w" /> работа <i className="pt-key-r" /> почивка</span>
                </p>
                <p className="pt-mwhy an" style={i(9)}>По-тежка работа или по-силна жега: повече почивка (NIOSH).</p>
              </div>
              <div className="pt-iphone an" style={i(7)}>
                <PhoneFrame>
                  <div className="pt-iscreen page-wallet">
                    <header className="top"><h1><Mark />Днес</h1></header>
                    <p className="shiftbar"><Live /> <strong>Смяната тече</strong> <span>от 7:00 · BURGAS01</span></p>
                    <section className="card card-dose">
                      <h2 className="card-title">Шум</h2>
                      <div className="dose-value"><Count to={293} delay={1300} ms={1300} />&nbsp;%</div>
                      <Gauge value={293} tone="red" label="Доза 293 процента" mark="100 %" />
                      <StatusField tone="red" title="Над граничната стойност (87 dB)" />
                    </section>
                    <section className="card">
                      <h2 className="card-title">Жега</h2>
                      <div className="heat-wbgt">30,9 °C<span className="heat-unit"> WBGT</span></div>
                      <StatusField tone="red" title="РАБОТА И ПОЧИВКА" aside="10 / 50">
                        <p className="field-text">10 мин работа / 50 мин почивка на час</p>
                        <p className="field-phase"><strong>ПОЧИВКА СЕГА — още 12 мин</strong><PhaseBar part={0.76} /></p>
                      </StatusField>
                    </section>
                    <nav className="tabs" aria-hidden="true">
                      {([["today", "Днес"], ["history", "История"], ["share", "Сподели"], ["settings", "Настройки"]] as const).map(([icon, label], n) => (
                        <span key={icon} className={n === 0 ? "tab tab-on" : "tab"}><Icon name={icon} /><span>{label}</span></span>
                      ))}
                    </nav>
                  </div>
                </PhoneFrame>
              </div>
            </div>
            <div className="pt-who">
              <p className="an" style={i(10)}><b>Бригадирът:</b> кой екип почива</p>
              <p className="an" style={i(11)}><b>Работникът:</b> колко шум е поел</p>
            </div>
          </section>

          <section className="pt-years" aria-label="Двайсет години: всеки ден е подписан запис с печат">
            <span className="pt-label an" style={i(12)}>20 години</span>
            <div className="pt-days" aria-hidden="true">
              {Array.from({ length: 40 }, (_, n) => <i key={n} className="an-pop" style={i(12 + n * 0.22)}>✓</i>)}
            </div>
            <div className="pt-track an-x" style={i(13)} aria-hidden="true" />
            <p className="pt-gone an" style={i(17)}>✕ Фирмата фалира. Записите остават.</p>
            <p className="pt-years-note an" style={i(18)}>Всеки ден: подписан, с печат, в телефона на работника.</p>
          </section>

          <section className="pt-later">
            <span className="pt-label an" style={i(19)}>2046 · при лекаря</span>
            <div className="pt-scene">
              <div className="pt-iphone an" style={i(19)}>
                <PhoneFrame>
                  <div className="pt-iscreen pt-iscreen-zoom">
                    <div className="pt-izoom">
                    <header className="top"><h1><Mark />Проверка на история</h1></header>
                    <section className="card day day-green">
                      <header className="day-head">
                        <div>
                          <h2 className="card-title">28.11.2026 г.</h2>
                          <p className="muted">7:00 – 15:00</p>
                        </div>
                        <span className="an-pop" style={i(21)}><Status tone="green" big>ПОТВЪРДЕН</Status></span>
                      </header>
                      <p className="holder-line">Носител: ИВАН ПЕТРОВ, удостоверен от синдиката</p>
                      <p className="stamp">Печат: 28.11.2026 г., 15:02, B-Trust</p>
                      <dl className="facts">
                        <div><dt>Доза шум</dt><dd>293 %</dd></div>
                        <div><dt>LEX,8h</dt><dd>89,7 dB(A)</dd></div>
                        <div><dt>Най-висок WBGT</dt><dd>31,0 °C</dd></div>
                        <div><dt>В режим СТОП</dt><dd>0 мин</dd></div>
                      </dl>
                      <span className="seal an-stamp" style={i(24)}>Печат ✓ B-Trust</span>
                    </section>
                    </div>
                  </div>
                </PhoneFrame>
              </div>
            </div>
            <div className="pt-who">
              <p className="an" style={i(22)}><b>Лекарят:</b> проверява сам</p>
            </div>
          </section>
        </div>
      </>
    ),
  },
  {
    id: "system",
    sec: "Системата",
    title: "Обектът е публичен. Тялото е твое. Доказателството оцелява.",
    secs: 25,
    cue: "Вдигни Черната топка, после значката. Сочи реда на слайда, за който говориш.",
    say: [
      "Това е Черната топка: черен глобус и мокър термометър, които мерят жегата. Стои на обекта и данните ѝ са публични.",
      "Това е значката: микрофон на рамото. Не записва звук, само стойности. Те са лични, затова не минават през фирмата. Значката ги праща по MQTT към реле при синдиката. Телефонът го пита на всеки пет секунди, проверява подписа, и релето трие записа.",
    ],
    src: "Двете устройства са ESP32, с таен ключ Ed25519 във всяко. MQTT върви през WSS на порт 443. Релето трие записа при доставка, най-късно след 72 часа. Телефонът тегли сам и публичния поток на станцията.",
    body: () => (
      <div className="pt-flow">
        {FLOW.map((lane, l) => (
          <div key={lane.name} className={`pt-flow-lane ${lane.cls} an`} style={i(l * 3)}>
            <div className="pt-flow-name"><b>{lane.name}</b><span>{lane.who}</span></div>
            {lane.nodes.flatMap(([icon, name, what], n) => [
              n > 0 ? (
                <div key={`${name}-link`} className="pt-link an-fade" style={i(l * 3 + n * 2 + 1)}>
                  <b>{lane.links[n - 1]![0].startsWith("MQTT") ? <TechLogo name="mqtt" /> : null}{lane.links[n - 1]![0]}</b>
                  <span className="pt-arrow an-x" style={i(l * 3 + n * 2 + 1)}><i style={i(n)} /></span>
                  <small>{lane.links[n - 1]![1]}</small>
                </div>
              ) : null,
              <div key={name} className="pt-fnode an-fade" style={i(l * 3 + n * 2 + 2)}>
                <span className="pt-icon"><svg viewBox="0 0 48 48" aria-hidden="true">{ICONS[icon]}</svg></span>
                <span><b>{name}</b><small>{what}</small></span>
              </div>,
            ])}
          </div>
        ))}
      </div>
    ),
  },
  {
    id: "live",
    tone: "ink",
    sec: "На живо",
    title: "Сега на живо",
    secs: 90,
    cue: "Натисни D. Смяната вече тече от преди пича. Лентата горе: Сцена · Портфейл · Табло · Обект. Връщане към слайдовете: пак D.",
    say: [
      "Това е живата платформа. Една минута тук е един час.",
      "Смяната на Иван тече. Пускам къртача: дозата расте пред вас. Вдигам жегата: всеки екип получава различен режим на почивка.",
      "Край на смяната. Телефонът смята един отпечатък за целия ден и взима за него квалифициран времеви печат от БОРИКА.",
      "Сега фирмата фалира. Трия базата ѝ. Таблото е сиво. Историята на Иван е на мястото си.",
      "Иван споделя дните с лекар. Това е телефонът на лекаря: без профил. Браузърът му сам проверява подписите и печата. Потвърден.",
    ],
    src: "Демо режим: записите идват на 10 секунди и 1 минута се брои за 1 час. Времевите печати са истински и с истински дати.",
    body: ({ openDemo }) => (
      <div className="pt-hero">
        <h1 className="pt-mega an"><span className="pt-pulse" role="img" aria-label="на живо" />На живо</h1>
        <ol className="pt-hsteps">
          <li className="an" style={i(2)}><span>01</span><b>Смяната тече</b><small>къртач и жега</small></li>
          <li className="an" style={i(3)}><span>02</span><b>Денят се запечатва</b><small>печат от БОРИКА</small></li>
          <li className="an" style={i(4)}><span>03</span><b>Фирмата фалира</b><small>таблото посивява</small></li>
          <li className="an" style={i(5)}><span>04</span><b>Лекарят проверява</b><small>сам, с QR код</small></li>
        </ol>
        <div className="pt-hero-foot an" style={i(7)}>
          <button type="button" onClick={openDemo}><span className="pt-key" aria-hidden="true"><span>D</span></span>Отвори платформата</button>
          <span className="pt-specimen">ДЕМО: 1 минута = 1 час</span>
        </div>
      </div>
    ),
  },
  {
    id: "packet",
    sec: "Под капака · записът",
    title: "Един запис е 130 байта.",
    secs: 22,
    cue: "Лаптопът натиска D, после →. Това е същият запис, който журито току-що видя да пристига.",
    say: [
      "Всичко, което видяхте, е този запис: 130 байта. Номер на устройството, брояч, час и четири измервания. При значката вътре е и отпечатъкът на записа на станцията от същия момент: така шумът е вързан към жегата.",
      "Втората половина е подписът. Форматът е двоичен, не JSON, за да са байтовете едни и същи в C на платката, в Python на сървъра и в TypeScript в браузъра.",
    ],
    src: "Формат D-01, SPEC §4.1. Показаният запис е тестовият вектор B1 от spec/vectors.json, по който се проверяват и трите реализации. Подписват се суровите стойности; WBGT и дозата се смятат при проверката.",
    body: () => (
      <>
        <h1 className="pt-title an">Един запис е 130 байта.</h1>
        <div className="pt-pkt" role="img" aria-label="Подредба на 130-те байта: подписът е последните 64">
          {FIELDS.map(([, size, name, , short], n) => (
            <div key={name} className={`bf-${n} an-x`} style={{ flexGrow: size, ...i(1 + n) }}>{short ? <><b>{short}</b><small>{size} B</small></> : null}</div>
          ))}
        </div>
        <div className="pt-ruler" aria-hidden="true">{[0, 2, 10, 14, 18, 34, 66, 130].map((o) => <span key={o} style={{ left: `${(o / 130) * 100}%` }}>{o}</span>)}</div>
        <p className="pt-hex an-fade" style={i(10)} aria-hidden="true">
          {FIELDS.map(([from, size, name], n) => <span key={name} className={`bf-${n}`}>{BYTES.slice(from, from + size).map((b, k) => <i key={k}>{b}</i>)}</span>)}
        </p>
        <dl className="pt-bytes">
          {FIELDS.map(([from, size, name, what], n) => (
            <div key={name} className="an" style={i(11 + n)}>
              <dt><span className={`swatch bf-${n}`} />{name} <span className="mono">{size === 1 ? from : `${from}–${from + size - 1}`}</span></dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
        <p className="pt-say an" style={i(20)}>Двоичен, не JSON: едни и същи байтове в <TechLogo name="c" />C, в <TechLogo name="python" />Python и в <TechLogo name="typescript" />TypeScript.</p>
      </>
    ),
  },
  {
    id: "proof",
    sec: "Стандартите · доказателството",
    title: "Защо на записа може да се вярва",
    secs: 22,
    say: [
      "Защо на записа може да се вярва. Подписът пази всеки запис. Един отпечатък пази целия ден: не може да се махне или добави запис.",
      "Върху него стои квалифициран времеви печат от B-Trust на БОРИКА. Свързахме се със софтуерна компания, която ни дава услугата през своя договор. Датата на този печат законът признава в целия Европейски съюз. А проверката върви в браузъра на лекаря, с отворен код.",
    ],
    src: "Регламент (ЕС) № 910/2014 (eIDAS), чл. 41: презумпция за точност на датата и часа и за целост на данните. Това важи за печата. Самото измерване не е сертифицирано. Споделянето е шифровано с XChaCha20-Poly1305.",
    body: () => (
      <>
        <h1 className="pt-title an">Защо на записа може да се вярва</h1>
        <ol className="pt-chain">
          <li className="an" style={i(1)}><span className="pt-ok an-pop" style={i(3)}>✓</span><b>Подпис в уреда</b><span className="mono">Ed25519 · RFC 8032</span><p>Смениш ли една цифра, чупи се.</p></li>
          <li className="an" style={i(4)}><span className="pt-ok an-pop" style={i(6)}>✓</span><b>Отпечатък на деня</b><span className="mono">SHA-256 · RFC 6962</span><p>Нищо не е махнато или добавено.</p></li>
          <li className="pt-dark an" style={i(7)}><span className="pt-ok an-pop" style={i(9)}>✓</span><span className="seal an-stamp" style={i(12)}>B-Trust</span><b>Квалифициран времеви печат</b><span className="mono">БОРИКА · RFC 3161 · eIDAS чл. 41</span><p>Датата се признава от закона в целия ЕС.</p></li>
          <li className="an" style={i(10)}><span className="pt-ok an-pop" style={i(13)}>✓</span><b>Проверка при лекаря</b><span className="mono">в браузъра · отворен код</span><p>Не трябва да вярва на нас.</p></li>
        </ol>
        <p className="pt-say an" style={i(15)}>Услугата на БОРИКА ползваме през договора на софтуерна компания партньор.</p>
      </>
    ),
  },
  {
    id: "stack",
    sec: "Под капака · технологиите",
    title: "С какво е направено",
    secs: 18,
    say: ["С какво е направено. Платките са ESP32 с фърмуер на C++ и библиотеката Monocypher за подписа. Пращат по MQTT през защитен уебсокет. Сървърът е FastAPI с три отделни бази. Портфейлът е React приложение, което работи без мрежа и пази всичко в телефона. Един и същ набор тестови вектори минава и в трите езика."],
    src: "Тестове: над 130 на сървъра (pytest), над 100 на уеба (vitest), ядрото в C (Unity) и сценарий от край до край с проверка за достъпност (axe). Код: github.com/boyanbgeorgiev/vouch, AGPL-3.0; хардуер CERN-OHL-S-2.0.",
    body: () => (
      <>
        <h1 className="pt-title an">С какво е направено</h1>
        <div className="pt-stack">
          {STACK.map((layer, l) => (
            <section key={layer.name} className="pt-layer an" style={i(1 + l * 2)}>
              <h2>{layer.name}<small>{layer.where}</small><span className="pt-logos">{layer.logos.map((n) => <TechLogo key={n} name={n} />)}</span></h2>
              <ul>{layer.items.map(([what, why]) => <li key={what}><b>{what}</b><span>{why}</span></li>)}</ul>
            </section>
          ))}
        </div>
        <p className="pt-say an" style={i(10)}>Едни и същи тестови вектори минават в <TechLogo name="c" />C, в <TechLogo name="python" />Python и в <TechLogo name="typescript" />TypeScript.</p>
      </>
    ),
  },
  {
    id: "measure",
    sec: "Стандартите · измерването",
    title: "Мерим по стандартите, не по усещане.",
    secs: 12,
    say: ["Жегата мерим по WBGT, индекса от ISO 7243, с тежест 0,7 за мокрия термометър, защото тялото се охлажда с пот. Дозата шум е по европейската директива: 85 децибела за осем часа, и всеки три децибела нагоре я удвояват."],
    src: "WBGT на открито: 0,7·Tnwb + 0,2·Tg + 0,1·Ta. За несвикнали с жегата: L = 59,9 − 14,1·log₁₀M. Стойности за действие 80 и 85 dB(A), гранична 87 dB(A). Подписват се суровите стойности, не резултатът.",
    body: () => (
      <>
        <h1 className="pt-title an">Мерим по стандартите, не по усещане.</h1>
        <div className="pt-panels">
          <section className="pt-panel pt-panel-heat an" style={i(1)}>
            <h2>Жега</h2>
            <span className="mono">ISO 7243</span>
            <span className="pt-formula">WBGT = 0,7·T<T>nwb</T> + 0,3·T<T>g</T></span>
            <p>Тялото се охлажда с пот. Затова мокрият термометър тежи 0,7.</p>
          </section>
          <section className="pt-panel an" style={i(3)}>
            <h2>Почивка</h2>
            <span className="mono">NIOSH / ACGIH</span>
            <span className="pt-formula">L = 56,7 − 11,5·log<T>10</T>M</span>
            <p>Колко минути работа и колко почивка, според тежестта на труда.</p>
          </section>
          <section className="pt-panel pt-panel-noise an" style={i(5)}>
            <h2>Шум</h2>
            <span className="mono">Директива 2003/10/ЕО</span>
            <span className="pt-formula">100 % = 85 dB(A) · 8 h</span>
            <p>Всеки 3 dB нагоре удвояват дозата.</p>
          </section>
        </div>
      </>
    ),
  },
  {
    id: "now",
    sec: "Защо сега · кой плаща",
    title: "Правилата идват. Мярката им е WBGT.",
    secs: 9,
    say: ["Защо сега: профсъюзите в ЕС искат прагове точно по WBGT, а Унгария и Италия вече имат правила. Работникът не плаща: плащат обектът и синдикатът."],
    src: "Резолюция на ETUC, март 2025 г.: искане, не приет закон. Унгария и Италия: Euronews и Reuters, 2025 г. Цените са наши предположения за проверка, не пазарни данни.",
    body: () => (
      <>
        <h1 className="pt-title an">Правилата идват. Мярката им е WBGT.</h1>
        <div className="pt-now-grid">
          <ul className="pt-why">
            <li className="an" style={i(1)}><b>ETUC</b><span>Профсъюзите в ЕС искат директива с прагове по WBGT.</span></li>
            <li className="an" style={i(2)}><b>31 / 29 / 27 °C</b><span>Унгария вече има прагове по тежест на работата.</span></li>
            <li className="an" style={i(3)}><b>18 от 20</b><span>региона в Италия с наредба за жегата, 2025 г.</span></li>
          </ul>
          <div className="pt-prices">
            <span className="pt-label an" style={i(4)}>Кой плаща · наши предположения</span>
            <div className="pt-price pt-price-free an-pop" style={i(5)}><b>€0</b><span>Работникът<small>никога не плаща</small></span></div>
            <div className="pt-price an" style={i(7)}><b>€300–450</b><span>Обектът, за станцията<small>и €20–30 на месец</small></span></div>
            <div className="pt-price an" style={i(8)}><b>€1–2</b><span>Синдикатът<small>на член месечно</small></span></div>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "close",
    tone: "ink",
    sec: "Vouch",
    title: "Фирмите идват и си отиват. Доказателството остава при човека.",
    secs: 8,
    say: ["Доказваме експозицията, не диагнозата. Нея поставя лекарят. Фирмите идват и си отиват. Доказателството остава при човека. Благодарим."],
    src: "Не е медицински съвет. Измерването не е сертифицирано: микрофонът не е шумомер клас 1 или 2.",
    body: () => (
      <div className="pt-end">
        <div>
          <p className="pt-mega pt-mega-close">
            <span className="an">Фирмите идват и си отиват.</span>
            <span className="an pt-ember" style={i(4)}>Доказателството остава при човека.</span>
          </p>
          <p className="pt-big an" style={i(10)}>Доказваме експозицията. Диагнозата поставя лекарят.</p>
        </div>
        <div className="an-pop" style={i(9)}><Qr label="Опитайте сами" /></div>
      </div>
    ),
  },

  // ---- the appendix: for the questions ----
  {
    id: "holder",
    sec: "Приложение · носителят",
    title: "Как лекарят знае, че записът е на този човек",
    secs: 0,
    appendix: true,
    say: ["При раздаването синдикатът проверява личната карта и подписва връзката значка и човек. Името не е на никой сървър и не е в QR кода: там е само отпечатък със сол. Лекарят пише трите имена от личната карта и телефонът му проверява дали дават същия отпечатък. Честно: доказваме на кого е издадена значката, не кой я е носил всеки ден."],
    src: "SPEC v1.1, удостоверение за носител (130 байта). Двама души с еднакви три имена не се различават.",
    body: () => (
      <>
        <h1 className="pt-title">Как лекарят знае, че записът е на този човек</h1>
        <ol className="pt-steps" style={{ marginTop: "2em" }}>
          <li><span>01</span><span>Синдикатът проверява личната карта и подписва връзката значка и човек.<small>веднъж, при раздаването на значката</small></span></li>
          <li><span>02</span><span>Името не е на сървър и не е в QR кода.<small>там е само отпечатък на името със сол</small></span></li>
          <li><span>03</span><span>Лекарят въвежда трите имена от личната карта на пациента.<small>браузърът му сравнява отпечатъците; името не се изпраща никъде</small></span></li>
          <li><span>04</span><span>Съвпадат: денят е потвърден. Не съвпадат: остава „с бележки“.<small>колега с чужда история не минава</small></span></li>
        </ol>
        <p className="pt-say">Доказваме на кого е издадена значката, не кой я е носил всеки ден.</p>
      </>
    ),
  },
  {
    id: "independent",
    sec: "Приложение · независимост",
    title: "Фирмата фалира. Историята остава.",
    secs: 0,
    appendix: true,
    say: ["Затова лекарят не трябва да вярва нито на нас, нито на фирмата. Фирмата държи само жегата на обекта. Синдикатът държи релето, което нищо не пази. Службата за време вижда 32 байта. Всичко останало е в телефона на работника."],
    src: "Синдикатът подписва на кого е дал значката. Лекарят въвежда имената от личната карта и браузърът му ги сравнява. Името не е на сървър и не е в QR кода.",
    body: () => (
      <>
        <h1 className="pt-title an">Фирмата фалира. <span className="an-fade" style={i(14)}>Историята остава.</span></h1>
        <div className="pt-parties">
          <div className="pt-party pt-party-gone an"><span className="pt-label">Работодателят</span><b>жегата на обекта</b><span className="an-pop" style={i(12)}><Status tone="grey">НЯМА ДАННИ</Status></span></div>
          <div className="pt-party an" style={i(1)}><span className="pt-label">Синдикатът</span><b>релето</b><p>Нищо не пази.</p><span className="an-pop" style={i(15)}><Status tone="green">ОСТАВА</Status></span></div>
          <div className="pt-party an" style={i(2)}><span className="pt-label">Службата за време</span><b>32 байта</b><p>Не вижда нито число.</p><span className="an-pop" style={i(16)}><Status tone="green">ОСТАВА</Status></span></div>
          <div className="pt-party pt-dark an" style={i(3)}><span className="pt-label">Работникът</span><b>цялата история</b><p>В неговия телефон.</p><span className="an-pop" style={i(17)}><Status tone="green">ОСТАВА</Status></span></div>
          <div className="pt-party an" style={i(4)}><span className="pt-label">Лекарят</span><b>избраните дни</b><p>Проверява сам.</p><span className="an-pop" style={i(18)}><Status tone="green">ОСТАВА</Status></span></div>
        </div>
        <p className="pt-say an" style={i(20)}>Лекарят не трябва да вярва нито на нас, нито на фирмата.</p>
      </>
    ),
  },
  {
    id: "limits",
    sec: "Приложение · граници",
    title: "Какво не твърдим",
    secs: 0,
    appendix: true,
    say: ["Казваме ги сами. Не доказваме място и причина. Микрофонът не е сертифициран шумомер. Ключът може да се извади физически от чипа. Който държи ключа на издателя, може да издаде фалшива значка, затова той е офлайн, а регистърът е публичен."],
    src: "SPEC §14 и docs/pitch-prep.md, раздел 6.",
    body: () => (
      <>
        <h1 className="pt-title">Какво не твърдим</h1>
        <table className="pt-table pt-table-s pt-table-wrap">
          <thead><tr><th>Граница</th><th>Как стои днес</th><th>Какво следва</th></tr></thead>
          <tbody>
            <tr><td><b>Място</b></td><td>Значката може да се сложи до колона. Мястото е декларирано.</td><td>запис за място във втората версия</td></tr>
            <tr><td><b>Причина</b></td><td>Доказваме експозиция. Диагнозата поставя лекарят.</td><td>така остава</td></tr>
            <tr><td><b>Уредът</b></td><td>Микрофонът не е шумомер клас 1 или 2 и при много силен шум насища.</td><td>показваме дела наситени проби, не го крием</td></tr>
            <tr><td><b>Ключът</b></td><td>Може да се извади физически от чипа на значката.</td><td>защитен елемент</td></tr>
            <tr><td><b>Издателят</b></td><td>Който държи ключа му, може да издаде фалшива значка.</td><td>ключът е офлайн; няколко независими издатели</td></tr>
            <tr><td><b>Телефонът</b></td><td>Загубен телефон без резервно копие значи загубени стари дни.</td><td>архив при синдиката, по избор</td></tr>
            <tr><td><b>Демото</b></td><td>1 минута = 1 час. Печатите са с истински дати.</td><td>обявено на екрана и в сертификата</td></tr>
          </tbody>
        </table>
      </>
    ),
  },
  {
    id: "who",
    sec: "Приложение · ползи",
    title: "Кой какво печели и какво го притеснява",
    secs: 0,
    appendix: true,
    say: ["Работодателят по закон отговаря за безопасните условия, но днес няма как да ги измери. Над 30 градуса рискът от злополука расте с пет до седем процента. А подписаните данни доказват, че е спазил режима на почивка."],
    src: "Риск от злополука над 30 °C и над 38 °C: данни, цитирани от ETUC (Euronews, 2025 г.).",
    body: () => (
      <>
        <h1 className="pt-title">Кой какво печели и какво го притеснява</h1>
        <table className="pt-table pt-table-s pt-table-wrap">
          <thead><tr><th>Кой</th><th>Печели</th><th>Притеснение</th></tr></thead>
          <tbody>
            <tr><td><b>Работникът</b></td><td>доказателство за цял живот, сигнал за почивка, контрол кой какво вижда</td><td>следят ли го: таблото показва екипи, не хора</td></tr>
            <tr><td><b>Бригадирът</b></td><td>готово решение: „Екип Б, почивка сега“</td><td>по-малко работни минути</td></tr>
            <tr><td><b>Работодателят</b></td><td>готовност за прагове по WBGT, по-малко злополуки, подписани данни, че е спазил режима</td><td>цената; данни „срещу него“</td></tr>
            <tr><td><b>Синдикатът</b></td><td>инструмент за защита на членовете си</td><td>поддръжка на релето и регистъра</td></tr>
            <tr><td><b>Лекарят, НОИ, ТЕЛК</b></td><td>проверима експозиция вместо липсваща папка</td><td>уредът не е сертифициран</td></tr>
          </tbody>
        </table>
        <p className="pt-say">Над 30 °C рискът от злополука расте с 5–7 %, над 38 °C с 10–15 %.</p>
      </>
    ),
  },
  {
    id: "next",
    sec: "Приложение · следва",
    title: "Какво следва",
    secs: 0,
    appendix: true,
    say: ["Следващите стъпки: защитен чип за ключа, няколко независими издатели, архив при синдиката и европейската дигитална самоличност за връзката между значката и човека. Първата проверка е разговор със служба по трудова медицина и със синдикат."],
    src: "Директива 2004/37/ЕО, чл. 15: досиетата за канцерогени се пазят поне 40 години след излагането. EUDI портфейли: срок 24.12.2026 г.",
    body: () => (
      <>
        <h1 className="pt-title">Какво следва</h1>
        <div className="pt-cols pt-cols-2">
          <div className="pt-col">
            <span className="pt-label">Продуктът</span>
            <ul className="pt-points">
              <li>Защитен чип, от който ключът не може да се извади.</li>
              <li>Няколко независими издатели и публичен журнал на значките.</li>
              <li>Архив при синдиката, по избор на работника.</li>
              <li>Европейската дигитална самоличност за връзката значка и човек.</li>
            </ul>
          </div>
          <div className="pt-col">
            <span className="pt-label">Проверката на идеята</span>
            <ul className="pt-points">
              <li>Разговор със служба по трудова медицина: защо се признават толкова малко болести.</li>
              <li>Един обект, едно лято: станция и десет значки.</li>
              <li>Калибриране срещу референтен шумомер и измерен глобус.</li>
            </ul>
          </div>
        </div>
        <p className="pt-say">За канцерогените законът вече иска досиетата да се пазят 40 години. За шума и жегата такова правило няма.</p>
      </>
    ),
  },
  {
    id: "sources",
    sec: "Приложение · източници",
    title: "Числата и откъде са",
    secs: 0,
    appendix: true,
    say: ["Всяко число на слайдовете има източник. Пълният списък с връзките е в docs/pitch-prep.md в хранилището."],
    src: "Пълните връзки: docs/pitch-prep.md в хранилището.",
    body: () => (
      <>
        <h1 className="pt-title pt-title-s">Числата и откъде са</h1>
        <div className="pt-cols pt-cols-2" style={{ marginTop: "1.4em" }}>
          <dl className="pt-rows pt-rows-tight">
            <div><dt>11 · 3</dt><dd>НОИ: признати професионални болести, 2024 и 2022 г.<span>случаи, не видове болести</span></dd></div>
            <div><dt>50 598</dt><dd>Франция, годишен доклад за 2024 г.<span>около 90 % са мускулно-скелетни</span></dd></div>
            <div><dt>29,5 % · 8,3 %</dt><dd>Евростат: закрити предприятия, 2019 г.<span>всички сектори, не само строителство</span></dd></div>
            <div><dt>1 055</dt><dd>Проверки на ГИТ на строежи, 2024 г.</dd></div>
            <div><dt>94 dB(A) · 1 h</dt><dd>Директива 2003/10/ЕО, Наредба № 6/2005<span>85 dB(A) за 8 h и правилото за 3 dB</span></dd></div>
          </dl>
          <dl className="pt-rows pt-rows-tight">
            <div><dt>9 от 10</dt><dd>МОТ, 2024 г.<span>излагания извън горещите вълни</span></dd></div>
            <div><dt>530 на милион</dt><dd>ISGlobal / Nature Medicine, лято 2024 г.<span>цялото население на България</span></dd></div>
            <div><dt>+42 %</dt><dd>ETUC: смъртни случаи от жега на работа в ЕС от 2000 г.</dd></div>
            <div><dt>31 / 29 / 27 °C</dt><dd>Унгария, прагове по тежест на работата<span>Euronews, 2025 г.</span></dd></div>
            <div><dt>€ цените</dt><dd>наши предположения за проверка<span>не са пазарни данни</span></dd></div>
          </dl>
        </div>
      </>
    ),
  },
  {
    id: "shots",
    sec: "Приложение · резервен слайд",
    title: "Екраните, ако няма мрежа",
    secs: 0,
    appendix: true,
    cue: "Само ако живото демо не тръгне. Кажи го направо: „мрежата в залата не ни пуска, това са снимки от тази сутрин“.",
    say: ["Това са истинските екрани, снимани от демо смяна. Вляво е смяната, която тече. В средата е историята с печат за всеки ден. Вдясно е проверката при лекаря."],
    src: "Снимки на истинските екрани от 28.11.2026 г., демо данни: 1 минута = 1 час. Тези дни са подпечатани от FreeTSA, преди да включим B-Trust.",
    body: () => (
      <div className="pt-shots">
        <figure><img src="/deck/today.png" alt="Телефонът на работника: смяната тече, доза шум 23 %, WBGT 30,9 °C" /><figcaption>Работникът: смяната тече</figcaption></figure>
        <figure><img src="/deck/history.png" alt="Историята: два дни с времеви печат" /><figcaption>Историята, с печат за всеки ден</figcaption></figure>
        <figure><img src="/deck/check.png" alt="Проверката при лекаря: денят е потвърден" /><figcaption>Лекарят проверява сам</figcaption></figure>
      </div>
    ),
  },
  {
    id: "tour",
    tone: "ink",
    sec: "Приложение · демо без мрежа",
    title: "Една смяна със симулирани уреди",
    secs: 0,
    appendix: true,
    cue: "Само ако живата платформа или уредите не тръгнат. → минава седемте стъпки. Пултът: 1–4 шумът, ↑ ↓ жегата, 0 отначало, K скрива пулта.",
    say: ["Това са истинските екрани на Vouch, а уредите са симулирани от пулта вляво, за да не зависим от мрежата в залата: каквото пуснем, телефонът и таблото го показват веднага."],
    src: "Истинските екрани на приложението: портфейл, табло и страница на лекаря. Уредите са симулирани от пулта, 1 s = 5 мин работа.",
    body: () => <Tour />,
  },
  {
    id: "making",
    tone: "ink",
    sec: "Приложение · зад кадър",
    title: "Как го направихме",
    secs: 0,
    appendix: true,
    cue: "За края или за въпросите. Без думи, или едно изречение.",
    say: ["Черната топка и стойката ги направихме сами: от магазина за инструменти до горелката в хола."],
    src: "Снимки на отбора по време на LiberHack. Лицата на случайни хора в кадъра са размазани.",
    body: () => (
      <>
      <h1 className="pt-title pt-title-s an">Как го направихме</h1>
      <div className="pt-making">
        {MAKING.map(([file, caption, wide], n) => (
          <figure key={file} className={`an${wide ? " pt-making-wide" : ""}`} style={i(1 + n)}>
            <img src={`/deck/making/${file}.jpg`} alt={caption} loading="lazy" />
            <figcaption>{caption}</figcaption>
          </figure>
        ))}
      </div>
      </>
    ),
  },
];
