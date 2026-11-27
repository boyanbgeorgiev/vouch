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
| Фърмуер | OneWire 2.3.8 · DallasTemperature 3.11.0 · Adafruit SHT31 2.2.2 · Adafruit SSD1306 2.5.17 · Adafruit GFX 1.13.0 · Adafruit BusIO 1.17.4 · ArduinoJson 7.4.3 |
| Уеб | react 18.3.1 · react-dom 18.3.1 · react-router-dom 6.30.6 · vite 5.4.21 · typescript 5.9.3 · vitest 2.1.9 · vite-plugin-pwa 0.20.5 · @noble/curves 1.9.7 · @noble/hashes 1.8.0 · @noble/ciphers 1.3.0 · idb 8.0.4 · qrcode 1.5.4 · qr-scanner 1.4.2 · pkijs 3.4.3 · asn1js 3.1.0 |

Внимание:

- **Adafruit GFX два пъти.** SSD1306 иска „Adafruit GFX Library“ без версия и PlatformIO изтегли и GFX 2.0.0 (нова мажорна) до нашата 1.13.0. В `platformio.ini` GFX остава на `^1.11.5` и в S2.1 се проверява, че се билдва само едно копие.
- **Уеб пакети извън §10.2.** Скелетът на Vite + React + TypeScript иска и `@vitejs/plugin-react`, `@types/react`, `@types/react-dom` и `@types/qrcode`. Вече са в кеша, но по правило 9 от CLAUDE.md трябва одобрение (D-04).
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

**Сега:** Caddy (`<caddy-host>`, Let's Encrypt) → Apache на този сървър, vhost `passport.conf`. Репото е публично, затова тук няма адреси от вътрешната мрежа. Истинският `<caddy-host>` е в `/etc/apache2/sites-available/passport.conf` на сървъра. DocumentRoot е коренът на репото и локален `.htaccess` пуска само `index.html`. HTTP отговаря с 308 към HTTPS.

**От S0.4, когато FastAPI съществува:** vhost-ът проксира към uvicorn. FastAPI сервира и `/v1`, и `web/dist` (`PSP_WEB_DIST`). Промяната иска sudo. Apache на този сървър обслужва и други сайтове, затова първо се пуска `sudo apache2ctl configtest`, после `sudo systemctl reload apache2` (reload, никога restart). Предложение:

```apache
<VirtualHost *:80>
    ServerName passport.stampr.eu
    RemoteIPHeader X-Forwarded-For
    RemoteIPTrustedProxy <caddy-host>
    ProxyPreserveHost On
    ProxyPass        / http://127.0.0.1:8000/
    ProxyPassReverse / http://127.0.0.1:8000/
    Header always set X-Robots-Tag "noindex, nofollow"
    ErrorLog  ${APACHE_LOG_DIR}/passport_error.log
    CustomLog ${APACHE_LOG_DIR}/passport_access.log "%t \"%m %U\" %>s %D"
</VirtualHost>
```

- `proxy`, `proxy_http`, `headers` и `remoteip` вече са включени. `proxy_wstunnel` не е, но трябва само за WS `/live`, което е COULD. MUST вариантът е периодично допитване.
- Логът е без IP, query и User-Agent, за да е честно твърдението „логовете не съдържат IP“ (SPEC §8.5, N-01). Caddy има собствени логове.
- Порт 8000 е свободен. На този сървър uvicorn слуша на `127.0.0.1`, не на `0.0.0.0`, защото и устройствата идват през публичния адрес. Лимитите са по IP (§8.5), затова: `uvicorn pasport_server.main:app --host 127.0.0.1 --port 8000 --proxy-headers --forwarded-allow-ips 127.0.0.1`.
- `PSP_PUBLIC_ORIGIN=https://passport.stampr.eu`.

## Устройства и HTTPS

Следва от D-01. Устройствата пращат до `https://passport.stampr.eu` през мобилните данни на хотспота. HTTP връща 308, а `HTTPClient` не следва пренасочване при POST, затова фърмуерът ползва `WiFiClientSecure`.

- Веригата е: листов сертификат (ECDSA P-256) ← Let's Encrypt YE1 ← ISRG Root YE ← кръстосано ISRG Root X2 ← кръстосано ISRG Root X1. Caddy праща цялата верига. `openssl verify` само с ISRG Root X1 като котва минава, така че фърмуерът вгражда `~/passport-setup/tls/isrgrootx1.pem`.
- Сертификатът е валиден до 2027-02-25. Caddy го подновява сам около 30 дни преди края. Котвата X1 издържа подновяването, докато Let's Encrypt пази кръстосания подпис.
- Бюджетът от SPEC §7.7 (опашка 55 KB, I2S 16 KB) оставя място за TLS (около 40–50 KB).
