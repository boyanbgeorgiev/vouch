# Сетъп на средата

Подготвено на 2026-11-27 на сървъра, на който живее репото. Всичко е в потребителското пространство на текущия потребител. Нищо не е инсталирано системно, а Apache и apt не са пипани.

## Какво е инсталирано

| Част | Какво | Къде | Версия |
| --- | --- | --- | --- |
| Python | uv + CPython | `~/.local/bin/uv`, `~/.local/share/uv/python` | uv 0.13.10, Python 3.12.16 |
| Сървър и инструменти | venv с пакетите от SPEC §10.2 | `/var/www/passport/.venv` (в `.gitignore`) | таблицата по-долу |
| Фърмуер | PlatformIO Core (uv tool) | `~/.local/bin/pio`, `~/.platformio` (1.5 GB) | PIO 6.2.0 · espressif32 6.13.0 · Arduino-ESP32 2.0.17 · xtensa-esp32 8.4.0+2021r2-patch5 |
| Уеб | Node + кешът на npm | `~/.nvm`, `~/.npm` | Node 20.20.1, npm 10.8.2 |
| OpenSSL | системният | `/usr/bin/openssl` | 3.0.2, `openssl ts` работи |
| Файлове | Monocypher, сертификати, лицензи | `~/passport-setup/` | `SHA256SUMS` вътре |

Съдържание на `~/passport-setup/`:

- `vendor/monocypher-4.0.2.tar.gz`: съдържа `src/monocypher.*` и `src/optional/monocypher-ed25519.*` (SPEC §10.1, CLAUDE.md правило 4).
- `tsa/cacert.pem`, `tsa/tsa.crt`: веригата на FreeTSA за `server/tsa/`. Коренът е валиден до 2041-03-07, а TSA сертификатът до 2040-02-02. Веригата е проверена.
- `tls/isrgrootx1.pem`, `tls/passport-chain-intermediates.pem`: за HTTPS от ESP32 (виж „Устройства и HTTPS“).
- `licenses/`: AGPL-3.0-or-later, Apache-2.0 (резервата за Q-05), CERN-OHL-S-2.0, CC-BY-SA-4.0.

## Какво е проверено

- Празен скеч за `esp32doit-devkit-v1` с всички библиотеки от §10.2 се билдва, а `pio test -e native` минава. Проектът беше временен, в scratch, и е изтрит.
- FastAPI с TestClient отговаря, а Ed25519 от `cryptography` работи.
- Вносовете на `@noble/*` v1 от §10.2 работят, включително `ed25519.verify(sig, msg, pub, { zip215: false })`.
- Истински RFC 3161 токени от FreeTSA и DigiCert са взети от този сървър и двата минават `openssl ts -verify`. Проверено на 2026-11-27 в 17:03 UTC.

## Версии: предложение за заключване в Спринт 0

Спецификацията казва, че диапазоните са минимуми и че точните версии се заключват в Спринт 0. Тук `^` е разчетен като съвместим диапазон, както в npm и Poetry: без скок на мажорна версия, а за 0.x — в същата минорна.

| Част | Разрешени версии |
| --- | --- |
| Python | fastapi 0.110.3 · starlette 0.37.2 · pydantic 2.14.4 · uvicorn 0.29.0 · cryptography 50.0.2 · asn1crypto 1.5.1 · httpx 0.27.2 · pyserial 3.5 · qrcode 7.4.2 · pillow 13.0.0 · numpy 1.26.4 · scipy 1.17.1 · pytest 8.4.2 · sounddevice 0.4.7 |
| Фърмуер | OneWire 2.3.8 · DallasTemperature 3.11.0 · Adafruit DHT sensor library 1.4.6 · Adafruit Unified Sensor 1.1.15 · Adafruit SSD1306 2.5.17 · Adafruit GFX 1.13.0 · Adafruit BusIO 1.17.4 · ArduinoJson 7.4.3 |
| Уеб | react 18.3.1 · react-dom 18.3.1 · react-router-dom 6.30.6 · vite 5.4.21 · typescript 5.9.3 · vitest 2.1.9 · vite-plugin-pwa 0.20.5 · @noble/curves 1.9.7 · @noble/hashes 1.8.0 · @noble/ciphers 1.3.0 · idb 8.0.4 · qrcode 1.5.4 · qr-scanner 1.4.2 · pkijs 3.4.3 · asn1js 3.1.0 |

Внимание:

- **Adafruit GFX два пъти.** SSD1306 иска „Adafruit GFX Library“ без версия и PlatformIO изтегли и GFX 2.0.0 (нова мажорна) до нашата 1.13.0. В `platformio.ini` GFX е заключена на `1.13.0`. В `lib_deps` първо се инсталират BusIO, после GFX и накрая SSD1306; така транзитивното търсене не избира по-нова GFX преди заключената версия.
- **Уеб пакети извън §10.2.** Скелетът на Vite + React + TypeScript иска и `@vitejs/plugin-react`, `@types/react`, `@types/react-dom` и `@types/qrcode`. Вече са в кеша и са одобрени (D-04).
- **sounddevice иска PortAudio** (`libportaudio2`) само на машината, чийто микрофон се ползва за `sim_badge.py --mic`, тоест на лаптопа. На този сървър `import sounddevice` дава грешка и това е очаквано.
- **Python остава 3.12.** numpy 1.26 няма wheels за 3.13.

## Как се ползва на Ч+0

```bash
cd /var/www/passport && source .venv/bin/activate   # python, pytest, uvicorn
uv pip install -e server                             # след server/pyproject.toml (S0.4); вече инсталираното се ползва наново
cd web && npm install --prefer-offline               # след web/package.json (S0.6); пакетите са в кеша
cd firmware && pio test -e native                    # тулчейнът вече е в ~/.platformio
```

- S0.1: лицензите се копират от `~/passport-setup/licenses/`. `LICENSE` е AGPL, или Apache-2.0, ако Q-05 е „не“. В `LICENSES/` отиват CERN-OHL-S-2.0 и CC-BY-SA-4.0.
- S1.1: от тарбола на Monocypher се копират `src/monocypher.{c,h}` и `src/optional/monocypher-ed25519.{c,h}` в `firmware/lib/monocypher/` без промени.
- S0.4 / S2.4: `cp ~/passport-setup/tsa/{cacert.pem,tsa.crt} server/tsa/`.

## Сервиране на passport.stampr.eu

**Приложено на 2026-11-27.** Пътят е Caddy (`<caddy-host>`, Let's Encrypt) → Apache на този сървър (vhost `passport.conf`) → uvicorn на `127.0.0.1:8000`. FastAPI ще сервира и `/v1`, и `web/dist` (`PSP_WEB_DIST`). Репото е публично, затова тук няма адреси от вътрешната мрежа. Истинският `<caddy-host>` е в `/etc/apache2/sites-available/passport.conf`, а копие на стария vhost е в `~/passport-setup/apache/`.

```apache
<VirtualHost *:80>
    ServerName passport.stampr.eu
    DocumentRoot /var/www/passport
    RemoteIPHeader X-Forwarded-For
    RemoteIPTrustedProxy <caddy-host>
    ProxyPreserveHost On
    ProxyPass        / http://127.0.0.1:8000/ retry=0
    ProxyPassReverse / http://127.0.0.1:8000/
    ErrorDocument 503 "Vouch backend is not running."
    Header always set X-Robots-Tag "noindex, nofollow"
    ErrorLogFormat "[%t] [%l] %M"
    ErrorLog  ${APACHE_LOG_DIR}/passport_error.log
    CustomLog ${APACHE_LOG_DIR}/passport_access.log "%t \"%m %U\" %>s %D"
</VirtualHost>
```

Проверено след reload:

- Без бекенд всеки адрес връща 503 „Vouch backend is not running.“.
- С тестов слушател на порт 8000 файл се чете през `https://passport.stampr.eu` (200, с `X-Robots-Tag`). След спирането веднага става отново 503. `retry=0` спира 60-секундната пауза след неуспешна връзка, така че рестарт на uvicorn се хваща веднага.
- Към бекенда стигат `Host: passport.stampr.eu`, `X-Forwarded-Proto: https` и `X-Forwarded-For`.
- В лога няма IP, query и User-Agent (SPEC §8.5, N-01). Caddy има собствени логове.

Пускане на бекенда (S0.4): `uvicorn pasport_server.main:app --host 127.0.0.1 --port 8000 --proxy-headers --forwarded-allow-ips 127.0.0.1`. Слуша на `127.0.0.1`, не на `0.0.0.0` (§10.4), защото и устройствата идват през публичния адрес. `PSP_PUBLIC_ORIGIN=https://passport.stampr.eu`.

- **Лимитите по IP (§8.5):** клиент с публичен IP стига до uvicorn с истинския си адрес. Клиент от домашната мрежа излиза като хоста на Caddy, защото `RemoteIPTrustedProxy` не приема частни адреси, и всички такива клиенти делят един лимит. В залата това не важи.
- **WS `/live`** иска `proxy_wstunnel`, който не е включен. Той е COULD, а MUST вариантът е периодично допитване.
- **Промени по vhost-а:** `sudo apache2ctl configtest`, после `sudo systemctl reload apache2`. Reload, никога restart, защото Apache обслужва и други сайтове.

## Устройства и HTTPS

Следва от D-01. Устройствата пращат до `https://passport.stampr.eu` през мобилните данни на хотспота. HTTP връща 308, а `HTTPClient` не следва пренасочване при POST, затова фърмуерът ползва `WiFiClientSecure`.

- Веригата е: листов сертификат (ECDSA P-256) ← Let's Encrypt YE1 ← ISRG Root YE ← кръстосано ISRG Root X2 ← кръстосано ISRG Root X1. Caddy праща цялата верига. `openssl verify` само с ISRG Root X1 като котва минава, така че фърмуерът вгражда `~/passport-setup/tls/isrgrootx1.pem`.
- Сертификатът е валиден до 2027-02-25. Caddy го подновява сам около 30 дни преди края. Котвата X1 издържа подновяването, докато Let's Encrypt пази кръстосания подпис.
- Бюджетът от SPEC §7.7 (опашка 55 KB, I2S 16 KB) оставя място за TLS (около 40–50 KB).

## Сериен тунел до платките (D-03, вариант C)

Платките са на USB в лаптопа в залата. Сървърът ги вижда като `rfc2217://localhost:4000` (станцията) и `rfc2217://localhost:4001` (значката).

```text
ESP32 ─USB─ лаптоп: esp_rfc2217_server :4000 ── chisel client ══ wss://passport.stampr.eu/_tunnel ══ chisel server ── 127.0.0.1:4000 на сървъра
```

**Сървърът (готов на 2026-11-27):**

- chisel 1.12.0 върви като systemd user service `pasport-tunnel` и слуша само на `127.0.0.1:8010`. Достъпът е с потребител `pasport` и парола, която знае Боян. Паролата е в `~/passport-setup/tunnel/`, извън репото.
- Позволено е само `R:127.0.0.1:4000` и `R:127.0.0.1:4001`. Отказват се грешна парола, тунели към мрежата на сървъра, други портове и `0.0.0.0`. Всичко това е проверено.
- Vhost-ът праща `/_tunnel` към chisel като WebSocket, преди правилото за `/`.
- Проверено през публичния адрес: echo през тунела връща средно 4.7 ms и 256 KB за 0.12 s. Това е от домашната мрежа. През мобилни данни ще е повече и се мери с истинска платка.

**Лаптопът (веднъж):**

1. Драйвер за USB чипа на платката: CP210x или CH340. На Linux не трябва драйвер, но потребителят трябва да е в групата `dialout`.
2. Python 3, после `pip install "esptool<5"`. Това дава `esptool.py` и `esp_rfc2217_server.py` (4.x, като на сървъра).
3. chisel 1.12.0 от https://github.com/jpillora/chisel/releases/tag/v1.12.0: `windows_amd64.zip`, `darwin_arm64.gz` (Apple Silicon), `darwin_amd64.gz` или `linux_amd64.gz`.

**Лаптопът (всеки път):**

1. Включва се платката и се намира портът: Windows — Device Manager → Ports → `COMx`; macOS — `ls /dev/cu.usbserial* /dev/cu.wchusbserial*`; Linux — `ls /dev/ttyUSB*`.
2. Терминал 1: `esp_rfc2217_server.py -p 4000 <порт>`. За втора платка: още един с `-p 4001`.
3. Терминал 2: `chisel client --auth pasport:<парола> https://passport.stampr.eu/_tunnel R:127.0.0.1:4000:localhost:4000`. Готовата команда с паролата е в `~/passport-setup/laptop-secrets.txt` на сървъра (права 600). Паролата е сменена на 2026-11-27 с генерирана. За втората платка се добавя `R:127.0.0.1:4001:localhost:4001`.

**Сървърът (от S1.1 в `platformio.ini`):**

```ini
upload_port  = rfc2217://localhost:4000?ign_set_control
monitor_port = rfc2217://localhost:4000?ign_set_control
test_port    = rfc2217://localhost:4000?ign_set_control
```

Правила:

- Един порт приема един клиент наведнъж. Мониторът тук и провизирането на лаптопа не вървят едновременно.
- Провизирането върви на лаптопа (`root.key`, SPEC §5.1). Там `provision.py --port <порт>` работи директно, докато `esp_rfc2217_server` за тази платка е спрян.
- Ако платката се извади и включи отново, `esp_rfc2217_server` се пуска наново (портът може да смени името си).
- Резерва: PlatformIO на лаптопа (D-03, вариант A).

## MQTT брокер (D-06)

Темите, ACL-ът и форматът на съобщенията са в [spec/mqtt.md](../spec/mqtt.md). Тук е само как е пуснат брокерът.

**Какво има (2026-11-27):**

- Mosquitto 2.0.11 от apt, системен сервиз `mosquitto`. Настройките са в `/etc/mosquitto/conf.d/pasport.conf`, потребителите в `/etc/mosquitto/pasport.passwd` (хеширани), правата в `/etc/mosquitto/pasport.acl` (буквално по spec/mqtt.md §6).
- Без анонимен достъп. `message_size_limit 8192`, `persistent_client_expiration 3d`.
- Слушатели:
  - TCP 1883 само на `127.0.0.1`, за бекенда;
  - WebSocket 9001 за пътя `/mqtt` във vhost-а, който е преди правилото за `/`.
  - Mosquitto 2.0.11 връзва WebSocket слушателя на всички интерфейси въпреки адреса. Пази го ufw: входящото е забранено по подразбиране и няма правило за 9001.
- Паролите не са в репото:
  - на бекенда (`pasport-server`) е в env файла на сървъра (`PSP_MQTT_HOST`, `PSP_MQTT_PORT`, `PSP_MQTT_USER`, `PSP_MQTT_PASSWORD`);
  - на устройствата (`pasport-device`) е в `~/passport-setup/laptop-secrets.txt` и отива в `firmware/include/secrets.h`.

**Проверено през публичния адрес (13 от 13):**

- пакетите стигат до сървъра байт по байт, както на станцията, така и на значката (32 × 214 B);
- потвърждението стига до `.../ack`;
- статусът е retained, а LWT `{"online":false}` се публикува при внезапно прекъсване;
- устройство не може да пише под чуждо id и не може да чете чужди теми;
- грешна парола и анонимен достъп се отказват;
- 8192 B минават, 8193 B се изхвърлят.

Пътят устройство → сървър → потвърждение → устройство е около 95 ms от домашната мрежа. През мобилни данни ще е повече.

**Поддръжка:**

```bash
sudo systemctl restart mosquitto                # само брокера; Apache не се пипа
sudo tail -f /var/log/mosquitto/mosquitto.log   # връзки и грешки; съдържанието не се логва
mosquitto_sub -h 127.0.0.1 -u pasport-server -P "$PSP_MQTT_PASSWORD" -t 'pasport/v1/site/stations/+/status' -v
```

## Интеграция с хардуера (S2.6)

Редът, в който се пуска истинският хардуер. Всяка стъпка има проверка, преди да се мине към следващата.

1. **Коренът (S0.2, на лаптопа):** `python tools/provision.py init-root` → commit и push на трите `root_pub` файла → на сървъра `git pull` и `systemctl --user restart pasport`. Проверка: `GET https://passport.stampr.eu/v1/registry/root` връща корена, а не 503.
2. **Сървърът без хардуер (на лаптопа):**
   - `PSP_ADMIN_TOKEN=... python tools/provision.py device --sim --type station --demo`
   - `PSP_MQTT_PASS=... python tools/sim_station.py --server https://passport.stampr.eu --mqtt wss://passport.stampr.eu/mqtt --tamper`
   - Очаква се потвърждение `status 200`, `accepted 1`, `rejected [{"i":1,"code":"E-05"}]`. Това е V1.3 по пътя на фърмуера.
3. **Станцията:** `provision.py device --type station --demo --port <порт>`. Портът е USB порт на лаптопа или `rfc2217://localhost:4000?ign_set_control` през тунела. После на сървъра:
   - `mosquitto_sub -h 127.0.0.1 -u pasport-server -P "$PSP_MQTT_PASSWORD" -t 'pasport/v1/+/+/+/status' -v` показва `{"online":true,…}`;
   - `journalctl --user -u pasport -f` показва потвърждения 200 на всеки 10 s;
   - `GET /v1/site/status` показва WBGT.
4. **Значката:** `provision.py device --type badge --demo --cal <1/100 dB>` или `--uncalibrated`. Сдвоява се в портфейла с кода от стикера. Докато не е сдвоена, релето отговаря 409.

| Потвърждение или симптом | Причина | Какво се прави |
| --- | --- | --- |
| MQTT `Not authorized` | грешна парола в `secrets.h` или грешен потребител | `pasport-device` и паролата от Боян |
| няма потвърждение до 10 s | партида преди `MQTT_EVENT_SUBSCRIBED`, или `batch` не е 8 малки hex знака | spec/mqtt.md §5, стъпки 1–2 |
| 503 `root key not provisioned` | стъпка 1 не е направена | `init-root` на лаптопа и рестарт тук |
| `rejected` с E-02 | устройството не е в регистъра | `provision.py device` |
| `rejected` с E-03 | сертификатът е от друг корен | провизиране отново с текущия корен |
| `rejected` с E-05 | подписът не пасва: байтовете не са сглобени през C API | само `psp_packet_*` от `pasport_core` |
| `rejected` с E-01 | `time` не е кратно на `interval_s` или пакетът не е 130 B | §7.5: началото на интервала |
| `TIME` | часовникът на устройството е на повече от 24 h | SNTP или `GET /v1/time` |
| 409 | значката не е сдвоена | кодът от стикера в портфейла |
| 429 | над 120 записа в минута за едно устройство | отлагане 2, 4, 8 … 60 s |

## Сцената и демо устройствата на сървъра (D-11)

`https://passport.stampr.eu/` на широк екран отваря сцената (`/stage`): сценарий от 8 стъпки, истинските страници в рамки и слой „под капака“. Бутоните работят с ключа на водещия (админ токена), който се въвежда горе вдясно.

Демо станцията и демо значката вървят в самия бекенд. Трябват им три файла в `data/demo/` на сървъра (`PSP_DEMO_DIR`):

| Файл | Откъде |
| --- | --- |
| `station.key` | `secrets/sim_station.key` от лаптопа (32 байта) |
| `badge.key` | `secrets/sim_badge.key` от лаптопа (32 байта) |
| `holder.txt` (по желание) | текстът на картата на носителя (`PSPH1…`); без него картата се зарежда от снимката ѝ на стъпка 3 |

**На лаптопа, веднъж:**

```bash
cd ~/pasport && git pull
.venv/bin/python tools/provision.py device --sim --type badge --demo --uncalibrated   # ако още няма SIM значка
PSP_ADMIN_TOKEN=... .venv/bin/python tools/provision.py holder --badge <device_id на SIM значката> --name "Демо Работник" --issuer SYNDDEMO
```

После двата файла с ключове се пренасят на сървъра в `data/demo/` с права 600. Ключът на корена не се пренася никъде. `GET /v1/demo/state` казва какво липсва (`missing`), а сцената го показва на стъпка 1.

- Устройствата спират сами след 45 минути и се пускат пак с бутона. Рестарт на бекенда не ги спира (`data/demo/state.json`).
- Докато вървят демо устройствата, **не пускай** `sim_station.py` и `sim_badge.py` със същите ключове: два източника с един ключ дават E-09.
- „Започни начисто“ (стъпка 8, „под капака“) нулира обекта и релето и изтрива портфейла на този браузър.
- Истинските платки работят със сцената без промяна: стъпка 1 се отмята, щом станцията праща. Сдвояването им е със стикера, в телефона вдясно.

## QR кодове за журито: кратки адреси

`https://passport.stampr.eu/q/<код>` пренасочва към цел, която се сменя по всяко време. Всяко сканиране се записва в `links.db` (отделен файл, извън трите услуги; „Фалит“ и `demo_reset.sh` не го пипат). Записват се часът, кодът, случаен номер на телефона от бисквитка `vouch_q` (само за `/q`) и вид устройство (iPhone, Android…). IP адресът и целият User-Agent не се пазят.

```bash
PSP_ADMIN_TOKEN=... python tools/links.py set j1 j2 j3 j4 j5 --target "https://passport.stampr.eu/v#s=…&k=…" --note жури
python tools/links.py qr j1 j2 j3 j4 j5     # stickers/q_<код>.png за печат
python tools/links.py list                  # сканирания и различни телефони за всеки код
python tools/links.py scans j1              # всяко сканиране на j1
```

- **Един код на член на журито** показва кой е сканирал. Бисквитката различава повторно сканиране от нов телефон.
- **Целта се сменя без нов печат:** `set j1 … --target /board`. Целта може да е път (`/v#…`, `/board`) или `https://` адрес.
- **Ключът на споделянето е на сървъра**, щом е в целта. За демо дните е добре; на сцената не казваме за тези кодове, че ключът не стига до сървъра. Ако QR кодът съдържа `/q/<код>#s=…&k=…`, а целта е `/v` без `#`, браузърът пренася ключа сам и той не минава през сървъра, но тогава споделянето не може да се сменя.

## Квалифициран печат от B-Trust (D-13)

В env файла на сървъра: `PSP_TSA_BTRUST=1` включва B-Trust като първа служба, `PSP_TSA_BTRUST_DAILY_MAX=40` е дневният таван. След промяна: `systemctl --user restart pasport`. За да се върне само FreeTSA: `PSP_TSA_BTRUST=0`.

- Колко заявки са отишли днес: `sqlite3 data/relay.db "SELECT COUNT(*) FROM tsa_log WHERE tsa='btrust' AND created_at >= strftime('%s','now','start of day')"`.
- Всеки затворен ден в портфейла е една заявка. Репетициите на живия сайт харчат от тавана; репетициите с `tools/e2e.sh` и локалното демо не.
- Ръчна проверка на запазен печат, без заявка: `python server/pasport_server/btrust.py --verify token.tsr <отпечатък>`. Клиентите на Python и PHP са описани в `tools/btrust/README.md`.

## Демо на живия сайт (репетиции и S3.6)

Преди всяка репетиция се пуска `python tools/preflight.py`. Той проверява сървъра, корена, TLS, регистъра, пресните данни от станцията, WBGT за червените екипи, TSA и MQTT брокера, после отпечатва ръчния чеклист от §13.1. Изходът е 1, ако нещо е FAIL.

Сървърът е нулиран с `tools/demo_reset.sh` на 2026-11-27 в 22:30. Станцията е SIM `ee67e21e566eea2a`, а екипите са трите демо екипа. Преди всяка репетиция скриптът се пуска наново. Той не пипа регистъра и кодовете за сдвояване, така че стикерите остават валидни. Портфейлът обаче трябва да се сдвои отново.

**На лаптопа, веднъж:** симулирана значка (ключът на корена е там):

```bash
cd ~/pasport && .venv/bin/python tools/provision.py device --sim --type badge --demo --uncalibrated
```

Кодът за сдвояване е само на стикера `stickers/<device_id>.png`.

**На лаптопа, веднъж за всяка значка (SPEC v1.1):** картата на носителя. Без нея лекарят вижда всички дни на значката жълти (W-15). Името е това, което журито ще въведе в стъпка „2041 г.“, затова е и на слайда:

```bash
cd ~/pasport && git pull && PSP_ADMIN_TOKEN=... .venv/bin/python tools/provision.py holder \
  --badge <device_id на значката> --name "Демо Работник" --issuer SYNDDEMO
```

Картата е `stickers/holder_<device_id>.png`. Втора карта за същата значка сървърът отказва (409): за нов човек значката минава през `KEYGEN FORCE` и ново провизиране. `preflight.py` предупреждава за значка без карта.

**На лаптопа, докато трае демото:** два терминала, с `PSP_MQTT_PASS` от файла с паролите:

```bash
.venv/bin/python tools/sim_station.py --server https://passport.stampr.eu --mqtt wss://passport.stampr.eu/mqtt
.venv/bin/python tools/sim_badge.py --server https://passport.stampr.eu --mqtt wss://passport.stampr.eu/mqtt --station-id ee67e21e566eea2a --laeq 95
```

Значката получава 409, докато портфейлът не се сдвои. Това е нормално.

**На телефона:**

1. `https://passport.stampr.eu/wallet` → „Сдвои значка“ → сканира се стикерът, отворен на екрана на лаптопа, или номерът и кодът се въвеждат на ръка.
1а. „История“ → „Сканирай картата“ → картата на носителя от лаптопа (или „Постави текста от картата“). Прави се **преди** демо дните: дни отпреди картата излизат с W-14.
2. „Начало на смяна“ → станцията → тежка работа, работно облекло, аклиматизиран (§13.1, Т−30).
3. На втори екран: `https://passport.stampr.eu/board`.

**Отместването (Q-02):**

- Симулаторът (профил `chamber`) дава WBGT около 30.9 °C, затова `PSP_DEMO_OFFSET_C` остава 0.
- С истинската станция в залата (WBGT около 16 °C) отместването е около 14 °C. Слага се в env файла на сървъра, после `systemctl --user restart pasport`.
- Таблото и „Днес“ показват банер за отместването. Пакетите, затворените дни и проверката при лекаря остават с истинските стойности.

**Демо дни (§13.1: поне 3 затворени дни със статус `sealed` до Т−6 ч):**

1. Смяна от около 8 минути.
2. „Край на смяната“ малко след кръгла минута, защото краят на деня се закръгля надолу до минута (D-07, т. 5).
3. До около 30 s денят става „Печат ✓“.
4. Проверка: при лекаря дните са жълти с W-16, докато не се въведе името от картата. С него стават зелени.

Последните дни се записват с истинските устройства (S3.6). При дни от симулатора проверката показва „данни от симулатор, не от истинско устройство“. Етикетът SIM не е в сертификата, затова се взима от регистъра, а ако регистърът не отговаря, не се твърди нищо.

## Прах на таблото

За firmware ≥ 0.3.0 и GP2Y1010AU0F; сглобеният хъб използва 0.3.1 с Tnwb на GPIO16. На сървъра обновете backend и web от същия commit. От `web/` изпълнете `npm ci` и `npm run build` и потвърдете, че услугата сервира този `web/dist`. Схемата в site.db се допълва при нормален старт, без нулиране на базата. Рестартирайте услугата с `systemctl --user restart pasport`.

Добавете към съществуващия `/etc/mosquitto/pasport.acl` следните два реда на съответните им места и презаредете Mosquitto с `sudo systemctl reload mosquitto`. Пазете действащите правила за пакетите, статусите и ACK.

- В секцията `user pasport-server`: `topic read pasport/v1/site/stations/+/dust`
- При съществуващите `pattern` правила: `pattern write pasport/v1/site/stations/%c/dust`

Включете провизираната станция, добавена в site. Проверете `DUST` по USB, после полето `dust` от `GET /v1/site/status` и секцията „Прах“ в `/board`. Нова проба се публикува на около 10 s, включително когато липсва сонда за WBGT. Изключете станцията за над 30 s и проверете, че таблото съобщава за липса на актуално измерване.
