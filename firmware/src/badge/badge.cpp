// SPDX-License-Identifier: AGPL-3.0-or-later
// Badge: DFR0034 sound sensor via ADC1 DMA, A-07 at 48 kHz, one signed type-2 packet per interval.
// Samples are processed in transient buffers; only numeric levels leave for the paired wallet.
// HW-290's BMP180 temperature and pressure are available locally through ENV.
// link_task (F-08) keeps the newest packet of the station set with SETSTATION; packet_task links to it (D-01).
// With PSP_SEAL (F-09) packets leave sealed for the paired wallet (D-06): link_task also keeps its X25519 key
// (GET .../recipient, NVS `wallet_pub`) and device_wire seals each batch on its way out.
#include <ArduinoJson.h>
#include <driver/adc.h>
#include <esp_adc_cal.h>
#include <esp32-hal-rgb-led.h>
#include <esp_task_wdt.h>
#include <esp_timer.h>
#include <math.h>

#include "app.h"
#include "analog_sound.h"
#include "environment.h"
#include "psp_link.h"
#include "psp_noise.h"

#define READ_SAMPLES 480  // 10 ms reads: wall-clock window quantization stays within the 1% allowance
#define WARMUP_SAMPLES (PSP_NOISE_FS / 2)  // the first 0.5 s after the ADC start are dropped (§6.7)

struct Closed {
    uint32_t k, gen;
    uint16_t interval;
    psp_noise_sums sums;
};

static psp_noise s_meter;
static QueueHandle_t s_closed;
static constexpr uint8_t ADC_CHANNEL = ADC1_CHANNEL_6;
static_assert(PIN_SOUND_ADC == 7, "ESP32-S3 GPIO7 is ADC1 channel 6");
static esp_adc_cal_characteristics_t s_adc_cal;

static portMUX_TYPE s_sound_mux = portMUX_INITIALIZER_UNLOCKED;
struct SoundReading {
    float dbfs;
    uint16_t minimum, maximum, bias_mv;
    uint32_t sample_ms, second;
    bool valid, clipped;
};
static SoundReading s_sound = {NAN, 0, 0, 0, 0, 0, false, false};

static void sound_update(float dbfs, const AdcWindow &window, bool valid, uint32_t second, bool clipped) {
    SoundReading reading = {valid ? dbfs : NAN, window.minimum, window.maximum,
        uint16_t(window.count ? esp_adc_cal_raw_to_voltage(window.mean(), &s_adc_cal) : 0),
        millis(), second, valid, clipped};
    portENTER_CRITICAL(&s_sound_mux);
    s_sound = reading;
    portEXIT_CRITICAL(&s_sound_mux);
}
static volatile bool s_rawdb = false, s_mic_err = false;

// Written by link_task (core 0) and read by packet_task (core 1) and net_task (core 0), under s_link_mux.
static portMUX_TYPE s_link_mux = portMUX_INITIALIZER_UNLOCKED;
static uint8_t s_link[PSP_PACKET_LEN];  // F-08: the newest station packet
static bool s_link_have = false;
static uint8_t s_wallet[PSP_PUB_LEN];   // F-09: the paired wallet's X25519 key
static bool s_wallet_have = false;

// ---- tasks ----------------------------------------------------------------------------------------------

static bool adc_start() {
    adc_digi_init_config_t init = {};
    init.max_store_buf_size = 8 * READ_SAMPLES * sizeof(adc_digi_output_data_t);
    init.conv_num_each_intr = READ_SAMPLES * sizeof(adc_digi_output_data_t);
    init.adc1_chan_mask = 1u << ADC_CHANNEL;
    if (adc_digi_initialize(&init) != ESP_OK) return false;

    adc_digi_pattern_config_t pattern = {};
    pattern.atten = ADC_ATTEN_DB_12;
    pattern.channel = ADC_CHANNEL;
    pattern.unit = 0;  // zero-based ADC1 in ESP-IDF 4.4's DMA pattern
    pattern.bit_width = 12;
    adc_digi_configuration_t cfg = {};
    cfg.pattern_num = 1;
    cfg.adc_pattern = &pattern;
    cfg.sample_freq_hz = PSP_NOISE_FS;
    cfg.conv_mode = ADC_CONV_SINGLE_UNIT_1;
    cfg.format = ADC_DIGI_OUTPUT_FORMAT_TYPE2;  // ESP32-S3: 4 bytes per result
    // Characterize the ADC before the continuous driver acquires its ADC1 lock.
    esp_adc_cal_characterize(ADC_UNIT_1, ADC_ATTEN_DB_12, ADC_WIDTH_BIT_12, 1100, &s_adc_cal);
    if (adc_digi_controller_configure(&cfg) != ESP_OK || adc_digi_start() != ESP_OK) {
        adc_digi_deinitialize();
        return false;
    }
    return true;
}

static void adc_stop() {
    adc_digi_stop();
    adc_digi_deinitialize();
}

static esp_err_t adc_read(int32_t *out, uint32_t &n, AdcWindow &block) {
    static adc_digi_output_data_t dma[READ_SAMPLES];
    uint32_t got = 0;
    esp_err_t result = adc_digi_read_bytes(reinterpret_cast<uint8_t *>(dma), sizeof dma, &got, 100);
    if (result != ESP_OK) return result;
    if (!got || got > sizeof dma || got % sizeof dma[0]) return ESP_ERR_INVALID_SIZE;
    n = got / sizeof dma[0];
    for (uint32_t i = 0; i < n; ++i) {
        const auto &sample = dma[i].type2;
        if (sample.unit != 0 || sample.channel != ADC_CHANNEL) return ESP_ERR_INVALID_RESPONSE;
        block.add(sample.data);
        out[i] = adc_to_pcm24(sample.data);
    }
    return ESP_OK;
}

static void audio_task(void *) {
    esp_task_wdt_add(nullptr);
    static int32_t buf[READ_SAMPLES];
    bool installed = false, partial_second = true;
    AdcWindow window;
    bool open = false, partial_interval = true;
    uint32_t skipped = 0, second = now_unix(), cur_k = 0, cur_gen = time_generation();
    uint16_t cur_interval = 0;
    psp_noise_init(&s_meter);
    for (;;) {
        esp_task_wdt_reset();
        if (!installed) {
            installed = adc_start();
            if (!installed) {
                s_mic_err = true;
                LOGE("audio", "ADC1 DMA start failed; retrying");
                vTaskDelay(pdMS_TO_TICKS(1000));
                continue;
            }
            psp_noise_init(&s_meter);
            skipped = 0;
            window = {};
            partial_second = true;
            open = false;
        }
        uint32_t n = 0;
        AdcWindow block;
        esp_err_t result = adc_read(buf, n, block);
        if (result != ESP_OK) {
            if (!s_mic_err) LOGW("audio", "invalid ADC DMA read (%d); restarting", int(result));
            s_mic_err = true;
            sound_update(NAN, {}, false, 0, false);
            adc_stop();
            installed = false;
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        if (skipped < WARMUP_SAMPLES) {
            skipped += n;
            second = now_unix();
            continue;
        }
        uint32_t now = now_unix(), gen = time_generation();
        if (now != second || gen != cur_gen) {
            bool consecutive = now == second + 1 && gen == cur_gen;
            if (!consecutive) {
                // A clock step invalidates both the open second and the open packet interval.
                psp_noise_init(&s_meter);
                open = false;
                partial_second = true;
                cur_gen = gen;
            } else {
                float dbfs = NAN;
                bool clipped = s_meter.window_sat > s_meter.window_n / 100;
                bool good = psp_noise_end_second(&s_meter, !partial_second && window.usable(), &dbfs);
                if (!partial_second) {
                    if (!good && !s_mic_err) LOGW("audio", "invalid sound window: check bias, wiring and ADC DMA");
                    s_mic_err = !good;
                    sound_update(dbfs, window, good, second, clipped);
                }
                if (good && s_rawdb) serial_reply("RAW %lu %.2f", (unsigned long)(time_valid() ? second : 0), dbfs);
                partial_second = false;
            }
            uint16_t interval = g_id.has_cert ? g_id.cf.interval_s : 0;
            if (time_valid() && interval && g_state == ST_RUN) {
                uint32_t k = now / interval;
                if (!open || cur_interval != interval) {
                    psp_noise_take(&s_meter);
                    open = true;
                    partial_interval = true;
                    cur_k = k;
                    cur_interval = interval;
                } else if (k > cur_k) {
                    Closed c = {cur_k, gen, interval, psp_noise_take(&s_meter)};
                    if (!partial_interval && xQueueSend(s_closed, &c, 0) != pdTRUE)
                        LOGW("audio", "packet task backlog: completed interval dropped");
                    partial_interval = k != cur_k + 1;
                    cur_k = k;
                }
            } else {
                open = false;
                psp_noise_take(&s_meter); // bound counters during unprovisioned RAWDB operation
            }
            second = now;
            window = {};
        }
        window.merge(block);
        psp_noise_feed(&s_meter, buf, n);
    }
}

static void packet_task(void *) {
    esp_task_wdt_add(nullptr);
    Closed c;
    bool warned_cal = false;
    for (;;) {
        esp_task_wdt_reset();
        if (xQueueReceive(s_closed, &c, pdMS_TO_TICKS(1000)) != pdTRUE) continue;
        uint16_t interval = c.interval;
        if (!g_id.has_cert || !interval || g_state != ST_RUN ||
            interval != g_id.cf.interval_s || c.gen != time_generation()) continue;
        const int16_t certified_cal = g_id.cf.cal_offset_cdb;
        const bool calibrated = sound_calibration_usable(
            store_get_str("dfr0034_cal", "") == String(certified_cal),
            (g_id.cf.flags & PSP_FLAG_UNCALIBRATED) != 0, g_id.cal, certified_cal);
        psp_noise_values v = psp_noise_values_of(&c.sums, certified_cal / 100.0f, interval);
        if (!calibrated) {
            // The INMP441's nominal offset has no meaning for an analog amplifier and ADC.
            v.laeq = v.lafmax = NAN;
            v.valid_s = 0;
            if (!warned_cal) LOGW("audio", "DFR0034 needs reference calibration; SPL unavailable");
        }
        warned_cal = !calibrated;
        psp_packet_fields f = {};
        f.time = c.k * interval;
        f.values[0] = v.laeq;
        f.values[1] = v.lafmax;
        f.values[2] = v.valid_s;
        f.values[3] = v.sat_frac;
        uint8_t link[PSP_PACKET_LEN];
        portENTER_CRITICAL(&s_link_mux);
        bool have = s_link_have;
        if (have) memcpy(link, s_link, sizeof link);
        portEXIT_CRITICAL(&s_link_mux);
        bool linked = psp_link_hash(have ? link : nullptr, f.time, interval, f.linked_hash);  // zeros if none (D-01)
        uint8_t p[PSP_PACKET_LEN];
        if (!sign_packet(f, p)) continue;
        q_push(p);
        // badge values are never logged (AGENTS.md rule 3)
        LOGI("packet", "t=%lu signed, %s (%u queued)", (unsigned long)f.time, linked ? "linked" : "no station link",
             (unsigned)q_count());
    }
}

static void set_wallet(const uint8_t *pub) {  // nullptr: no paired wallet
    portENTER_CRITICAL(&s_link_mux);
    s_wallet_have = pub != nullptr;
    if (pub) memcpy(s_wallet, pub, PSP_PUB_LEN);
    portEXIT_CRITICAL(&s_link_mux);
}

// F-09 (§4.6): the key the relay stored at pairing. 404 = not paired (or unpaired): hold the packets. A new pairing
// shows up here within an interval; other errors keep the key we have.
static void recipient_refresh() {
    static int last_code = 0;
    String body;
    int code = net_get(String("/v1/relay/badges/") + g_id.id_hex + "/recipient", &body);
    if (code == 200) {
        JsonDocument doc;
        uint8_t pub[PSP_PUB_LEN];
        if (deserializeJson(doc, body) != DeserializationError::Ok || !parse_hex(String(doc["recipient_pub"] | ""), pub, sizeof pub)) {
            code = -3;
        } else {
            bool changed;
            portENTER_CRITICAL(&s_link_mux);
            changed = !s_wallet_have || memcmp(pub, s_wallet, sizeof pub) != 0;
            portEXIT_CRITICAL(&s_link_mux);
            if (changed && store_set_str("wallet_pub", doc["recipient_pub"] | "")) {
                set_wallet(pub);
                LOGI("seal", "sealing for the paired wallet");
            }
        }
    } else if (code == 404) {
        set_wallet(nullptr);
        if (!store_get_str("wallet_pub", "").isEmpty()) store_set_str("wallet_pub", "");
    }
    if (code != last_code) {
        if (code == 404) LOGI("seal", "no paired wallet: packets wait in the queue");
        else if (code != 200) LOGW("seal", "GET recipient failed (%d)", code);
        last_code = code;
    }
}

// F-08 (§7.3): GET latest.bin of the station once per interval; checks length and type and keeps the packet.
// No station set, no answer or a stale packet only means zeros in linked_hash (W-04 in the check).
static void link_task(void *) {
    esp_task_wdt_add(nullptr);
    int last_code = 0;  // the first answer is always logged
    for (;;) {
        esp_task_wdt_reset();
        if (PSP_SEAL && g_state == ST_RUN && net_wifi_up()) recipient_refresh();
        esp_task_wdt_reset();
        String station = store_get_str("station", STATION_ID);
        if (station.length() == 2 * PSP_DEVICE_ID_LEN && g_state == ST_RUN && net_wifi_up()) {
            uint8_t p[PSP_PACKET_LEN];
            psp_packet_fields f;
            int code = net_get_bin("/v1/site/stations/" + station + "/latest.bin", p, sizeof p);
            if (code == 200 && (psp_packet_parse(p, &f) != PSP_OK || f.type != PSP_TYPE_STATION)) code = -3;
            if (code == 200 && station == store_get_str("station", STATION_ID)) {
                portENTER_CRITICAL(&s_link_mux);
                memcpy(s_link, p, sizeof p);
                s_link_have = true;
                portEXIT_CRITICAL(&s_link_mux);
            }
            if (code != last_code) {  // log changes only: 404 = the station has sent nothing yet
                if (code == 200) LOGI("link", "station %s: latest packet received", station.c_str());
                else LOGW("link", "station %s: GET latest.bin failed (%d)", station.c_str(), code);
                last_code = code;
            }
        }
        uint32_t wait_s = g_id.has_cert ? g_id.cf.interval_s : 10;
        for (uint32_t i = 0; i < wait_s * 10; i++) {
            esp_task_wdt_reset();
            vTaskDelay(pdMS_TO_TICKS(100));
        }
    }
}

// ---- hooks ----------------------------------------------------------------------------------------------

const uint8_t *device_wire(const uint8_t *packets, size_t n, size_t *len) {
#if PSP_SEAL
    static uint8_t sealed[PSP_BATCH_MAX * PSP_ENVELOPE_LEN];
    uint8_t wallet[PSP_PUB_LEN];
    portENTER_CRITICAL(&s_link_mux);
    bool have = s_wallet_have;
    if (have) memcpy(wallet, s_wallet, sizeof wallet);
    portEXIT_CRITICAL(&s_link_mux);
    if (!have || n > PSP_BATCH_MAX) return nullptr;
    for (size_t i = 0; i < n; i++) {
        uint8_t eph_sk[32], nonce[24];
        esp_fill_random(eph_sk, sizeof eph_sk);  // fresh for every packet, with Wi-Fi on (§4.6)
        esp_fill_random(nonce, sizeof nonce);
        psp_seal(packets + i * PSP_PACKET_LEN, wallet, eph_sk, nonce, sealed + i * PSP_ENVELOPE_LEN);
        psp_wipe(eph_sk, sizeof eph_sk);
    }
    *len = n * PSP_ENVELOPE_LEN;
    return sealed;
#else
    *len = n * PSP_PACKET_LEN;
    return packets;
#endif
}

#if PSP_USE_MQTT && PSP_SEAL
// Called only by the network task, like device_wire; its shared envelope buffer is copied before returning.
bool badge_sound_envelope(uint8_t out[PSP_ENVELOPE_LEN]) {
    portENTER_CRITICAL(&s_sound_mux);
    SoundReading reading = s_sound;
    portEXIT_CRITICAL(&s_sound_mux);
    portENTER_CRITICAL(&s_link_mux);
    bool paired = s_wallet_have;
    portEXIT_CRITICAL(&s_link_mux);
    uint8_t frame[PSP_PACKET_LEN];
    if (!paired || !reading.valid || millis() - reading.sample_ms > 3000 ||
        !sign_sound_preview(reading.second, reading.dbfs, reading.clipped, frame)) return false;
    size_t size = 0;
    const uint8_t *sealed = device_wire(frame, 1, &size);
    if (!sealed || size != PSP_ENVELOPE_LEN) return false;
    memcpy(out, sealed, size);
    return true;
}
#endif

const char *device_topic_branch() { return "relay/badges"; }

const char *device_http_path() {
    static String path;
    path = String("/v1/relay/badges/") + g_id.id_hex + "/packets";
    return path.c_str();
}

bool device_sensor_error() { return s_mic_err; }

bool device_command(const String &cmd, const String &args) {
    if (cmd == "SETCAL") {
        char *end = nullptr;
        long cdb = strtol(args.c_str(), &end, 10);
        if (args.isEmpty() || *end != '\0' || cdb < -32768 || cdb > 32767) {
            serial_reply("ERR usage: SETCAL <hundredths of a dB>");
            return true;
        }
        bool recertify = g_id.has_cert && g_id.cf.cal_offset_cdb != cdb;
        if (!store_set_cal((int16_t)cdb) || !store_set_str("dfr0034_cal", String(cdb).c_str())) {
            serial_reply("ERR storage");
            return true;
        }
        if (recertify) {
            LOGW("store", "calibration changed: SETCERT with a new certificate needed");
        }
        serial_reply("OK cal=%ld", cdb);
        return true;
    }
    if (cmd == "SETSTATION") {  // F-08: the station to link to; without an argument the link is cleared
        bool ok = args.isEmpty() || args.length() == 2 * PSP_DEVICE_ID_LEN;
        for (size_t i = 0; ok && i < args.length(); i++) ok = isxdigit((unsigned char)args[i]);
        if (!ok) {
            serial_reply("ERR usage: SETSTATION <station device_id, 16 hex>");
            return true;
        }
        String id = args;
        id.toLowerCase();
        if (!store_set_str("station", id.c_str())) { serial_reply("ERR storage"); return true; }
        portENTER_CRITICAL(&s_link_mux);
        s_link_have = false;
        portEXIT_CRITICAL(&s_link_mux);
        serial_reply("OK station=%s", id.isEmpty() ? "none" : id.c_str());
        return true;
    }
    if (cmd == "SOUND") {
        portENTER_CRITICAL(&s_sound_mux);
        SoundReading reading = s_sound;
        portEXIT_CRITICAL(&s_sound_mux);
        if (millis() - reading.sample_ms > 3000 || !reading.sample_ms) {
            serial_reply("ERR sound: no recent ADC window");
        } else if (!reading.valid) {
            serial_reply("ERR sound: invalid ADC window adc_min=%u adc_max=%u bias_mv=%u",
                         reading.minimum, reading.maximum, reading.bias_mv);
        } else {
            serial_reply("OK raw_dbfs=%.2f adc_min=%u adc_max=%u bias_mv=%u",
                         reading.dbfs, reading.minimum, reading.maximum, reading.bias_mv);
        }
        return true;
    }
    if (cmd == "ENV") {
        EnvironmentReading reading;
        if (!environment_latest(reading)) serial_reply("ERR env: no valid BMP180 reading");
        else serial_reply("OK temperature_c=%.1f pressure_hpa=%.2f", reading.temperature_c, reading.pressure_hpa);
        return true;
    }
    if (cmd == "SETI2S") {
        serial_reply("ERR DFR0034 uses ADC1");
        return true;
    }
    if (cmd == "RAWDB") {
        s_rawdb = true;  // RAW <unix> <LAeq dBFS> every second, without calibration, until STOP
        serial_reply("OK rawdb");
        return true;
    }
    if (cmd == "STOP") {
        s_rawdb = false;
        serial_reply("OK stop");
        return true;
    }
    if (cmd == "SETWL") {
        serial_reply("ERR station only");
        return true;
    }
    return false;
}

void device_indicate(uint32_t ms) {
    static uint32_t seen = 0, blink_until = 0;
    uint32_t sent = net_sent_records();
    if (sent != seen) {
        seen = sent;
        blink_until = ms + 100;  // a short blink for every answered batch
    }
    bool on;
    if (g_state == ST_PROVISION) on = true;
    else if (!net_wifi_up()) on = (ms / 500) % 2 == 0;
    else if (!time_valid()) on = (ms / 125) % 2 == 0;
    else if (s_mic_err) {
        uint32_t t = ms % 2000;  // double blink every 2 s
        on = t < 100 || (t >= 200 && t < 300);
    } else on = ms < blink_until;
    static bool lit = false;
    if (lit != on) {
        neopixelWrite(PIN_RGB, on ? 12 : 0, on ? 8 : 0, 0);
        lit = on;
    }
}

void device_setup() {
    neopixelWrite(PIN_RGB, 0, 0, 0);
    s_closed = xQueueCreate(4, sizeof(Closed));
    configASSERT(s_closed);
    uint8_t pub[PSP_PUB_LEN];
    if (PSP_SEAL && parse_hex(store_get_str("wallet_pub", ""), pub, sizeof pub)) set_wallet(pub);
    LOGI("sensor", "DFR0034 ADC GPIO%d; BMP180 SDA GPIO%d SCL GPIO%d",
         PIN_SOUND_ADC, PIN_ENV_SDA, PIN_ENV_SCL);
    xTaskCreatePinnedToCore(audio_task, "audio", 6144, nullptr, 5, nullptr, 1);
    xTaskCreatePinnedToCore(packet_task, "packet", 6144, nullptr, 3, nullptr, 1);
    xTaskCreatePinnedToCore(link_task, "link", 8192, nullptr, 1, nullptr, 0);
    environment_start();
}
