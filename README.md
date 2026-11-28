# Vouch + Черна топка · Vouch + Black Ball (LiberHack Ed. 2)

> „Обектът е публичен. Тялото е твое. Доказателството оцелява.“
> *"The site is public. The body is yours. The proof survives."*

[English below](#english)

Работникът притежава подписан запис за експозицията си на шум и топлина през целия си живот. **Черна топка** е WBGT станцията на обекта. **Значката** мери шума на рамото. Двете устройства подписват пакетите за шум и топлина с Ed25519. Портфейлът на телефона затваря всеки ден с дърво на Мъркъл и външен времеви печат RFC 3161. Лекар или адвокат проверява избраните дни в браузъра си, без да вярва на нашия сървър или на сървъра на работодателя.

Работното име беше „Паспорт“. В кода и форматите е останало `pasport` (`PASPORT1`, `pasport/v1`, `pasport_server`): тези имена са в подписаните данни и не се сменят (D-10).

**На живо:** https://passport.stampr.eu
- [`/stage`](https://passport.stampr.eu/stage): цялата верига на един екран, стъпка по стъпка, с живите данни и „под капака“ (началната страница на широк екран);
- [`/wallet`](https://passport.stampr.eu/wallet): портфейлът на работника;
- [`/board`](https://passport.stampr.eu/board): таблото на бригадира;
- `/v`: проверката, отваря се с QR кода от работника;
- [`/site`](https://passport.stampr.eu/site): изгледът на работодателя с бутона „Фалит“.

## Какво доказваме и какво не

- **Цялост.** Стойностите са от издадено устройство и не са променяни след измерването: подписите на устройствата, сертификатите от независим издател и коренът на Мъркъл на деня.
- **Време.** Записите са съществували не по-късно от часа на печата: RFC 3161 от FreeTSA или DigiCert. Печатът се проверява и в браузъра.
- **Носител.** Синдикатът е удостоверил на кого е дадена значката (D-09, SPEC v1.1). Лекарят пише трите имена от личната карта и браузърът ги сравнява; името не е на сървъра и не е във връзката. Не доказваме, че точно този човек я е носил всеки ден.
- **Място — не.** Мястото е декларирано, не е доказано (I-01). Натоварването и облеклото са декларация на работника (I-02).
- Измерването не е сертифицирано и не е медицински съвет. Демо режимът (1 минута = 1 час) е обявен навсякъде с банер.

## Как е устроено

```text
станция (ESP32) ──MQTT/WSS──┐                         ┌── портфейл (PWA, IndexedDB) ──QR──> лекар (/v, проверка в браузъра)
                            ├─> сървър: site · relay · registry ─┤
значка (ESP32)  ──MQTT/WSS──┘   (три отделни SQLite бази)        └── табло (/board): екипи, не хора
```

- **site** е на работодателя: публичните данни на станцията.
- **relay** е на синдикат или НПО: доставя данните от значката до телефона и ги трие след потвърждение или след 72 h. Пази криптирани споделяния, без ключа.
- **registry** е на независимия издател: сертификатите на устройствата и удостоверенията за носител (без имена).

„Фалит“ изтрива само базата на site. Историята в телефона на работника и проверката продължават да работят.

Подробностите са в [spec/SPEC.md](spec/SPEC.md), а MQTT договорът е в [spec/mqtt.md](spec/mqtt.md).

За бредборда с ESP32-S3-Zero и GP2Y1010AU0F вижте [пиновете, качването и серийните тестове](firmware/README.md) и [хардуерния статус](hardware/README.md). Станцията публикува отделно оптично показание за прах в `/board`.

## Репото

| Папка | Какво има |
| --- | --- |
| `spec/` | спецификацията, MQTT договорът и `vectors.json` (тестовите вектори, §12.1) |
| `server/` | FastAPI: `pasport_server/` (site, relay, registry, core, MQTT абонат, TSA) и `tests/` (pytest) |
| `web/` | React + Vite PWA: `src/core/` (криптография и алгоритми), `src/apps/{wallet,verify,board,siteview}`, `src/i18n/` (bg, en), `test/` (vitest) |
| `firmware/` | PlatformIO: `lib/monocypher` (4.0.2, непроменен), `lib/pasport_core` (пакет, сертификат, SHA-256, плик), приложенията на станцията и значката |
| `tools/` | `provision.py`, `make_vectors.py`, симулаторите `sim_station.py` и `sim_badge.py`, `a07.py`, `demo_reset.sh`, `check_logs.py` |
| `hardware/` | ръководството за хардуера (части, схеми, сглобяване, тестове) и дневникът на измерванията |
| `docs/` | решенията на екипа, сетъпът на сървъра, проучването и първоначалният план |

| Документ | Какво е |
| --- | --- |
| [docs/software-backlog.md](docs/software-backlog.md) | Актуални задачи за Боян: интеграция на устройствата, проверки, нови измервания и GitHub issues |
| [spec/SPEC.md](spec/SPEC.md) | Техническа спецификация v1.1, единственият източник на истина |
| [docs/spec-addendum-holder.md](docs/spec-addendum-holder.md) | v1.1: носител на значката — формат D-09, проверка, модел на заплахите |
| [docs/decisions.md](docs/decisions.md) | Отговорите на Q-01…Q-07 и решенията D-00…D-09, включително отклоненията от спецификацията |
| [docs/setup.md](docs/setup.md) | Сървърът, брокерът, тунелът, пускането на хардуера и демото на живия сайт |
| [docs/research.md](docs/research.md) | Проучването: идеите, бизнесът, конкуренцията, източниците |
| [hardware/GUIDE.md](hardware/GUIDE.md) | Части, свързване, сглобяване, тестове HT-01…HT-14 |
| [CLAUDE.md](CLAUDE.md), [AGENTS.md](AGENTS.md) | Правилата за AI агентите (Claude, Codex) |

## Как се възпроизвежда

Изисквания: Python ≥ 3.11, Node.js ≥ 20, PlatformIO, OpenSSL ≥ 3.0. За MQTT трябва и Mosquitto.

**Тестовете на трите езика (AC-07):**

```bash
python -m venv .venv && . .venv/bin/activate
pip install -e "server[tools,test]"
python tools/make_vectors.py --check        # векторите от §12.1, байт по байт
(cd server && pytest -q)                    # сървърът и инструментите
(cd web && npm ci && npm test)              # TypeScript ядрото, портфейлът, проверката
(cd firmware && pio test -e native)         # C ядрото (T-01); pio test -e station с платка (T-02)
```

**Цялото демо без хардуер (§13.2):** `tools/e2e.sh` вдига отделен сървър с KAT корена, двата симулатора и браузър без екран и минава таблото, сдвояването, смяната, печата, споделянето, лекаря, подправката, фалита и офлайн режима. 21 проверки, около 2 минути, нужна е мрежа за FreeTSA. Живият сайт не се пипа. При първото пускане слага playwright-core в `~/.cache/pasport-e2e` (само за теста, не е зависимост на `web/`). С `E2E_AXE=1` минава и axe-core (WCAG 2.1 A и AA) на всеки екран.

**Пускане:**

```bash
python tools/provision.py init-root         # веднъж, на лаптопа за провизиране; secrets/root.key не напуска лаптопа
(cd web && npm run build)                   # web/dist, сервира го бекендът
cd server && PSP_ADMIN_TOKEN=$(openssl rand -hex 32) PSP_PUBLIC_ORIGIN=https://<адрес> \
  uvicorn pasport_server.main:app --host 127.0.0.1 --port 8000
```

- Променливите на средата са в SPEC §8.1. MQTT абонатът се включва с `PSP_MQTT_HOST`, `PSP_MQTT_PORT`, `PSP_MQTT_USER` и `PSP_MQTT_PASSWORD` (D-06).
- Устройствата и симулаторите: `provision.py device …`, `sim_station.py`, `sim_badge.py` (виж `--help`).
- Картата на носителя, след проверка на личната карта: `provision.py holder --badge <device_id> --name "<трите имена>" --issuer <код>` (на лаптопа с `secrets/root.key`).
- Преди всяка репетиция: `PSP_ADMIN_TOKEN=… tools/demo_reset.sh https://<адрес>`.

## Писано на място и чуждо

По правилото на LiberHack целият код е писан по време на събитието, от 18:00 на 27.11.2026. Преди това в репото имаше само документи: спецификацията, планът, проучването и ръководството за хардуера (commit `2a7532d`). Кодът е писан с помощта на AI агенти (Claude Code, Codex), по правилата в `CLAUDE.md` и `AGENTS.md`.

Чужди библиотеки и данни (версиите са заключени в `web/package-lock.json` и `docs/setup.md`). Всички лицензи са съвместими с AGPL-3.0-or-later:

| Компонент | Версия | Лиценз | За какво |
| --- | --- | --- | --- |
| **Сървър и инструменти (Python)** | | | |
| FastAPI / Starlette / Uvicorn | 0.110.3 / 0.37.2 / 0.29.0 | MIT / BSD-3-Clause / BSD-3-Clause | HTTP API |
| Pydantic | 2.14.4 | MIT | проверка на заявките |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause | Ed25519, SHA-256 |
| asn1crypto | 1.5.1 | MIT | четене на RFC 3161 токени |
| httpx | 0.27.2 | BSD-3-Clause | заявки към TSA, инструменти |
| aiomqtt / paho-mqtt | 2.5.1 / 2.2.0 | BSD-3-Clause / EPL-2.0 OR BSD-3-Clause | MQTT абонат (D-06) |
| pyserial, qrcode, Pillow | 3.5, 7.4.2, 13.0.0 | BSD-3-Clause, BSD, MIT-CMU | провизиране и стикери |
| NumPy, SciPy | 1.26.4, 1.17.1 | BSD-3-Clause | A-филтърът (A-07), калибриране |
| sounddevice | 0.4.7 | MIT | резервата с микрофона на лаптопа |
| pytest | 8.4.2 | MIT | тестове |
| **Уеб (npm)** | | | |
| React, React DOM, React Router | 18.3.1, 18.3.1, 6.30.6 | MIT | интерфейсът |
| @noble/curves, @noble/hashes, @noble/ciphers | 1.9.7, 1.8.0, 1.3.0 | MIT | Ed25519, X25519, SHA-256, BLAKE2b, scrypt, XChaCha20-Poly1305 |
| Inter, Inter Tight (@fontsource-variable) | 5.3.0 | OFL-1.1 | шрифтовете на интерфейса, сервирани от нашия сървър |
| pkijs, asn1js | 3.4.3, 3.1.0 | BSD-3-Clause | подписът и веригата на RFC 3161 токена (F-28) |
| idb | 8.0.4 | ISC | IndexedDB |
| qrcode, qr-scanner | 1.5.4, 1.4.2 | MIT | QR кодове и скенер |
| Simple Icons (пътищата на логата в `/pitch`) | 13.21.0 | CC0-1.0; самите лога са търговски марки на притежателите си | логата на технологиите в дека |
| Vite, vite-plugin-pwa, @vitejs/plugin-react, TypeScript, Vitest | 5.4.21, 0.20.5, 4.7.0, 5.9.3, 2.1.9 | MIT, MIT, MIT, Apache-2.0, MIT | билд и тестове |
| **Фърмуер** | | | |
| Monocypher | 4.0.2 | BSD-2-Clause OR CC0-1.0 | Ed25519 на ESP32, непроменен в `firmware/lib/monocypher` |
| Arduino-ESP32 (ESP-IDF 4.4, с esp-mqtt) | 2.0.17 | LGPL-2.1-or-later (esp-mqtt: Apache-2.0) | платформата и MQTT клиентът |
| OneWire, DallasTemperature, Adafruit DHT/SSD1306/GFX, ArduinoJson | по SPEC §10.2 | MIT-подобен, LGPL-2.1, BSD, BSD, BSD, MIT | сензорите и екранът на станцията |
| **Инфраструктура** | | | |
| Mosquitto | 2.0.11 | EPL-2.0 / EDL-1.0 | MQTT брокерът, отделна програма |
| OpenSSL | 3.0 | Apache-2.0 | `openssl ts -verify` на сървъра |
| **Данни** | | | |
| FreeTSA CA и TSA сертификат | — | публични | проверка на печатите, SHA-256 по-долу |
| B-Trust Root Qualified CA и Operational Qualified CA (БОРИКА АД) | — | публични | проверка на квалифицираните печати (D-13), SHA-256 по-долу |
| DigiCert Trusted Root G4, FreeTSA Root CA | — | публични | вградени в `web/src/core/tsa_roots.ts` за F-28 |
| Звукът на къртача | — | свободен лиценз (CC0) | демото; източникът се добавя тук, когато е избран |

Веригата на FreeTSA (SPEC §5.5, K-04), изтеглена от freetsa.org в Спринт 0:

```text
2151b61137ffa86bf664691ba67e7da0b19f98c758e3d228d5d8ebf27e044438  server/tsa/cacert.pem
8bfb0305bb64e2571ca507552ef3245cb1c2fee8728e0ff8689225081ea13467  server/tsa/tsa.crt
```

Веригата на B-Trust (D-13), публичните сертификати на БОРИКА АД:

```text
4b35cb2a8261dd34fc7c720f45bbc2135ccf3f49dd679b6f9e42e795455e0fcc  server/tsa/btrust-root-qca.pem
76391f73e772f6d892fa73f64f89c17968f8fc86e76a5a565dfb2579c702ddce  server/tsa/btrust-oper-qca.pem
```

## SHA-256 на уеб билда

```bash
cd web && npm ci && npm run build && cd dist && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```

| Commit | SHA-256 на `web/dist` |
| --- | --- |
| `b7ed1c5` (27.11.2026, 22:40) | `8cd866120dd818f36863588780406d274cc3e99607e6bad60294012bc560d1d0` |

Обновява се при тага `v1.0-liberhack` (S5.3).

## Лицензи

- Софтуер: **AGPL-3.0-or-later** ([LICENSE](LICENSE)). Никой не може да пусне затворена версия на релето или на проверката като услуга.
- Хардуер: **CERN-OHL-S-2.0**. Документация и спецификация: **CC BY-SA 4.0** ([LICENSES/](LICENSES/)).

---

<a id="english"></a>

## English

A worker owns a signed, lifelong record of their exposure to noise and heat. **Black Ball** is the site's WBGT station; the **badge** measures noise on the shoulder. Each device signs its heat or noise records with Ed25519. The station also sends an unsigned optical dust reading to the site board. The phone wallet closes each day with a Merkle tree and an external RFC 3161 timestamp. A doctor or a lawyer checks the chosen days in their own browser, without trusting our server or the employer's.

The working name was "Pasport". Code and formats keep `pasport` (`PASPORT1`, `pasport/v1`, `pasport_server`): those names are inside signed data and stay (D-10).

**Live:** https://passport.stampr.eu: `/wallet` (worker), `/board` (foreman), `/v` (the check, opened from the worker's QR), `/site` (employer, with the "bankruptcy" button).

**What is proven:** integrity (device signatures, certificates from an independent issuer, the day's Merkle root) and time (RFC 3161 from FreeTSA or DigiCert, also checked in the browser). **Holder (SPEC v1.1):** a union attests whom the badge was handed to (D-09); the doctor types the full name from the identity card and the browser compares it, the name is on no server and not in the link. **Not proven:** that this person wore the badge every day, and the place, which is declared (I-01). Workload and clothing are the worker's own declaration (I-02). The measurement is not certified and is not medical advice. Demo mode (1 minute = 1 hour) is bannered everywhere.

**Architecture:** devices publish signed packets over MQTT/WSS. One process serves three services with separate SQLite files: *site* (employer: the station's public data), *relay* (a union or NGO: delivers badge data to the phone and deletes it after acknowledgement or 72 h, keeps encrypted shares without the key), and *registry* (independent issuer: device certificates). "Bankruptcy" deletes only the site database; passports and checks keep working. Details: [spec/SPEC.md](spec/SPEC.md) and [spec/mqtt.md](spec/mqtt.md).

**Reproduce:** see "Как се възпроизвежда" above. The commands are the same: `make_vectors.py --check`, `pytest`, `npm test`, `pio test -e native` run the same test vectors in Python, TypeScript and C. To run, use `provision.py init-root` once on the provisioning laptop, then `npm run build` and `uvicorn` (environment in SPEC §8.1, MQTT variables in D-06).

**Written at the event:** all code was written during LiberHack, from 18:00 on 27 November 2026. Before that the repository held only documents (commit `2a7532d`). The code was written with AI coding agents under the rules in `CLAUDE.md` and `AGENTS.md`. Third-party libraries and data, with versions and licences, are in the table above. All are compatible with AGPL-3.0-or-later.

**Licences:** software AGPL-3.0-or-later, hardware CERN-OHL-S-2.0, documentation and specification CC BY-SA 4.0.
