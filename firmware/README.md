# Фърмуер: пускане на хардуера

Кодът на станцията и значката е готов (D-08), но **още не е пускан на платка**. Тук е редът за първото пускане и какво трябва да се види на всяка стъпка. Пиновете са за DOIT ESP32 DevKit V1 (SPEC §3.2, §3.3, `include/config.h`).

## 0. Еднократно на лаптопа

```bash
cd ~/pasport && git pull
cp firmware/include/secrets.h.example firmware/include/secrets.h
# попълни WIFI_SSID, WIFI_PASS (хотспота) и PSP_MQTT_PASS (от Боян). Файлът е в .gitignore.
cd firmware
pio test -e native          # 26 от 26: криптографията, WBGT, шумът, броячът, linked_hash
```

Без `secrets.h` билдът минава с предупреждение, но MQTT отговаря `Not authorized`.

## 1. Станцията

```bash
pio run -e station -t upload --upload-port /dev/ttyUSB0
pio device monitor -b 115200 --port /dev/ttyUSB0
```

При първото пускане логът трябва да покаже:

```text
[0] INFO boot: fw 0.1.0 type 1 id - state PROVISION
[0] INFO sensor: DS18B20 Tg 1, Tnwb 1, SHT31 ok, OLED ok
```

- `Tg 0` или `Tnwb 0` значи, че сондата не отговаря: провери DATA, 4.7 kΩ към 3V3 и пина (4 и 13).
- `SHT31 missing` значи, че I2C не отговаря на 0x44: провери SDA 21, SCL 22 и ADR.
- Трите LED мигат заедно. Това е режимът за провизиране (§3.8).

Затвори монитора и провизирай от `~/pasport`:

```bash
PSP_ADMIN_TOKEN=... .venv/bin/python tools/provision.py device --port /dev/ttyUSB0 --type station --demo
```

След това отвори пак монитора. На всеки 10 s трябва да има:

```text
[…] INFO wifi: connected
[…] INFO time: synced; measuring from the next interval boundary
[…] INFO mqtt: connected
[…] INFO packet: t=1795860010 Tg 24.10 Tnwb 21.30 Ta 24.50 RH 45.2 WBGT 22.14 (1 queued)
[…] INFO net: batch 9f3a0c12: 1 accepted, 0 duplicates, 0 rejected
```

Първият пакет идва след до 2 интервала (20 s), защото непълният интервал след синхронизацията се изхвърля. `/site` трябва да показва станцията с растящ брой записи, а `/board` WBGT. **Това е V2.1.**

## 2. Значката

```bash
pio run -e badge -t upload --upload-port /dev/ttyUSB1
pio device monitor -b 115200 --port /dev/ttyUSB1
```

Провери микрофона, преди да провизираш. Напиши `RAWDB` в монитора: идва по един ред в секунда `RAW 0 -62.40`. При пляскане числото трябва да скочи с поне 20 dB (**V1.4**). Спри с `STOP`.

- Ако логът казва `the microphone gives only zeros`, провери SD 33, WS 25, SCK 26 и L/R към GND. Ако жиците са наред, смени `I2S_CHANNEL_DEFAULT` на 1 в `include/config.h` (SPEC §3.3).
- LED на GPIO 2 мига двойно на всеки 2 s, докато микрофонът дава само нули.

Калибриране (по желание, V2.6): `.venv/bin/python tools/calibrate.py --port /dev/ttyUSB1`. Скриптът печата `--cal`. Без референтен уред се ползва `--uncalibrated` (12000, W-13).

```bash
PSP_ADMIN_TOKEN=... .venv/bin/python tools/provision.py device --port /dev/ttyUSB1 --type badge --demo --uncalibrated
```

Свържи значката със станцията (F-08). `device_id` на станцията е в `INFO` на станцията и в името на стикера ѝ:

```text
SETSTATION <device_id на станцията, 16 hex>
```

Отговорът е `OK station=…`. Без аргумент връзката се маха. След това всеки пакет в лога казва `linked`, а ако станцията не праща или е далеч назад във времето, `no station link` (тогава `linked_hash` е нули и проверката дава W-04). 404 в `link: … GET latest.bin failed` значи, че станцията още няма пакети на сървъра.

Докато значката не е сдвоена в портфейла, тя не праща нищо: логът казва `seal: no paired wallet: packets wait in the queue` и пакетите чакат в опашката. Това е нормално. След сдвояване с кода от стикера до един интервал идва `seal: sealing for the paired wallet` и опашката се изпразва. Пакетите излизат запечатани за портфейла (F-09, D-06, 214 B), така че релето не вижда шума. **Това е V2.2.**

Ако портфейлът не може да отвори пликовете (в „Днес“ няма доза, а записите се броят за невалидни), сложи `#define PSP_SEAL 0` в `include/config.h` и качи отново: значката праща обикновени пакети, а преди сдвояване потвържденията са `answered 409`.

## Индикация (SPEC §3.8)

| Какво виждаш | Станция | Значка (GPIO 2) |
| --- | --- | --- |
| няма сертификат | трите LED мигат заедно | свети постоянно |
| няма Wi-Fi | жълтият мига 1 Hz | мига 1 Hz |
| няма време | жълтият мига 4 Hz | мига 4 Hz |
| грешка на сензор | жълт + червен | двойно мигане на 2 s |
| работи | цветът на статуса; при STOP червеният мига 2 Hz | кратко мигане при всяко потвърждение |

Задържане на BOOT за 3 s показва `device_id` и `url` в лога (и на OLED на станцията).

## Серийни команди (SPEC §5.2)

`INFO`, `KEYGEN [FORCE]`, `SETCERT <hex260>`, `SETURL <url>`, `SETWIFI <ssid> <pass>`, `REBOOT`. Само станция: `SETWL <workload> <clothing> <0|1>`. Само значка: `SETCAL <cdb>`, `RAWDB`, `STOP`. Отговорът е един ред `OK …` или `ERR …`.

## Ако нещо не върви

Таблицата с потвържденията и причините е в `docs/setup.md`, раздел „Интеграция с хардуера“. Ако MQTT не тръгне до 90 минути, резервата е `#define PSP_USE_MQTT 0` в `include/config.h`: пакетите отиват с HTTPS POST (spec/mqtt.md §5).

## Какво не е проверено и какво липсва

- Нищо от това не е пускано на ESP32. Рисковете: каналът на I2S, TLS паметта при MQTT по WSS и времето на SNTP през хотспота.
- Не е направено (SHOULD): F-05 (опашката на флаша). F-08 (`link_task`, `SETSTATION`) и F-09 (запечатан плик, `PSP_SEAL`) са направени.
- Значката отваря TLS връзка за `latest.bin` и за `recipient` веднъж на интервал, освен връзката на MQTT. Ако паметта не стигне, логът ще покаже грешки при GET, а не рестарт; тогава `SETSTATION` без аргумент спира първата.
- `off_tg`, `off_tnwb` (A-06 за термометрите) и `i2s_ch` се четат от NVS, но в §5.2 няма команда, с която да се запишат.
