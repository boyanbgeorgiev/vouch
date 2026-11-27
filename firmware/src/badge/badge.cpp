// SPDX-License-Identifier: AGPL-3.0-or-later
// The badge (SPEC §3.3, §6.7, §7.3, F-06, F-07): INMP441 over I2S at 48 kHz, A-07 in audio_task, one signed
// type-2 packet per interval. Audio lives only in the DMA buffers and the 1024-sample read buffer, which is
// overwritten on every read: nothing is recorded, stored or sent except the four A-07 numbers.
// Not in v0.1: link_task (F-08, linked_hash stays zero) and the sealed envelope (F-09).
#include <driver/i2s.h>
#include <esp_task_wdt.h>
#include <math.h>

#include "app.h"
#include "psp_noise.h"

#define I2S_PORT I2S_NUM_0
#define READ_SAMPLES 1024
#define WARMUP_SAMPLES (PSP_NOISE_FS / 2)  // the first 0.5 s after the I2S start are dropped (§6.7)

struct Closed {
    uint32_t k;
    psp_noise_sums sums;
};

static psp_noise s_meter;
static QueueHandle_t s_closed;
static volatile bool s_rawdb = false, s_mic_err = false;

// ---- tasks ----------------------------------------------------------------------------------------------

static bool i2s_start() {
    i2s_config_t cfg = {};
    cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
    cfg.sample_rate = PSP_NOISE_FS;
    cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT;
    cfg.channel_format = store_get_u8("i2s_ch", I2S_CHANNEL_DEFAULT) ? I2S_CHANNEL_FMT_ONLY_RIGHT : I2S_CHANNEL_FMT_ONLY_LEFT;
    cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
    cfg.intr_alloc_flags = ESP_INTR_FLAG_LEVEL1;
    cfg.dma_buf_count = 8;  // 8 × 512 × 4 B = 16 KB (§7.7)
    cfg.dma_buf_len = 512;
    cfg.use_apll = false;
    i2s_pin_config_t pins = {};
    pins.mck_io_num = I2S_PIN_NO_CHANGE;
    pins.bck_io_num = PIN_I2S_SCK;
    pins.ws_io_num = PIN_I2S_WS;
    pins.data_out_num = I2S_PIN_NO_CHANGE;
    pins.data_in_num = PIN_I2S_SD;
    if (i2s_driver_install(I2S_PORT, &cfg, 0, nullptr) != ESP_OK) return false;
    if (i2s_set_pin(I2S_PORT, &pins) != ESP_OK) return false;
    i2s_zero_dma_buffer(I2S_PORT);
    return true;
}

static void audio_task(void *) {
    esp_task_wdt_add(nullptr);
    static int32_t buf[READ_SAMPLES];
    if (!i2s_start()) {
        LOGE("audio", "I2S start failed");
        s_mic_err = true;
    }
    psp_noise_init(&s_meter);
    uint32_t skipped = 0, zero_samples = 0;
    bool open = false, partial = true;
    uint32_t cur_k = 0, cur_gen = 0;
    for (;;) {
        esp_task_wdt_reset();
        size_t got = 0;
        if (i2s_read(I2S_PORT, buf, sizeof buf, &got, pdMS_TO_TICKS(1000)) != ESP_OK || got == 0) {
            s_mic_err = true;
            continue;
        }
        uint32_t n = got / sizeof(int32_t);
        bool all_zero = true;
        for (uint32_t i = 0; i < n; i++) {
            buf[i] >>= 8;  // 24 bits with sign (arithmetic shift)
            if (buf[i] != 0) all_zero = false;
        }
        // only zeros for 2 s: wiring, or left/right swapped (§3.3, NVS i2s_ch / I2S_CHANNEL_DEFAULT)
        zero_samples = all_zero ? zero_samples + n : 0;
        bool err = zero_samples > 2 * PSP_NOISE_FS;
        if (err && !s_mic_err) LOGW("audio", "the microphone gives only zeros: check SD/WS/SCK and the I2S channel");
        s_mic_err = err;
        if (skipped < WARMUP_SAMPLES) {
            skipped += n;
            continue;
        }

        if (time_valid() && g_id.has_cert && g_state == ST_RUN) {
            uint32_t interval = g_id.cf.interval_s, k = now_unix() / interval, gen = time_generation();
            if (!open || gen != cur_gen) {
                psp_noise_take(&s_meter);  // what came before the boundary is not a full interval
                open = true;
                partial = true;
                cur_k = k;
                cur_gen = gen;
            } else if (k > cur_k) {
                Closed c = {cur_k, psp_noise_take(&s_meter)};
                if (!partial) xQueueSend(s_closed, &c, 0);  // double buffer: never wait for the packet task
                partial = k != cur_k + 1;
                cur_k = k;
            }
        } else {
            open = false;
        }
        psp_noise_feed(&s_meter, buf, n);

        float dbfs;
        if (psp_noise_take_second(&s_meter, PSP_NOISE_FS, &dbfs) && s_rawdb)
            serial_reply("RAW %lu %.2f", (unsigned long)(time_valid() ? now_unix() : 0), dbfs);
    }
}

static void packet_task(void *) {
    esp_task_wdt_add(nullptr);
    Closed c;
    for (;;) {
        esp_task_wdt_reset();
        if (xQueueReceive(s_closed, &c, pdMS_TO_TICKS(1000)) != pdTRUE) continue;
        uint16_t interval = g_id.cf.interval_s;
        psp_noise_values v = psp_noise_values_of(&c.sums, g_id.cf.cal_offset_cdb / 100.0f, interval);
        psp_packet_fields f = {};
        f.time = c.k * interval;
        f.values[0] = v.laeq;
        f.values[1] = v.lafmax;
        f.values[2] = v.valid_s;
        f.values[3] = v.sat_frac;
        // linked_hash: zeros until link_task (F-08)
        uint8_t p[PSP_PACKET_LEN];
        if (!sign_packet(f, p)) continue;
        q_push(p);
        // badge values are never logged (AGENTS.md rule 3)
        LOGI("packet", "t=%lu signed (%u queued)", (unsigned long)f.time, (unsigned)q_count());
    }
}

// ---- hooks ----------------------------------------------------------------------------------------------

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
        store_set_cal((int16_t)cdb);
        if (g_id.has_cert && g_id.cf.cal_offset_cdb != cdb) {  // the certificate carries the old calibration
            g_id.has_cert = false;
            g_state = ST_PROVISION;
            LOGW("store", "calibration changed: SETCERT with a new certificate needed");
        }
        serial_reply("OK cal=%ld", cdb);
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
    digitalWrite(PIN_LED, on);
}

void device_setup() {
    pinMode(PIN_LED, OUTPUT);
    pinMode(PIN_BUTTON, INPUT_PULLUP);
    s_closed = xQueueCreate(4, sizeof(Closed));
    xTaskCreatePinnedToCore(audio_task, "audio", 4096, nullptr, 5, nullptr, 1);
    xTaskCreatePinnedToCore(packet_task, "packet", 6144, nullptr, 3, nullptr, 1);
}
