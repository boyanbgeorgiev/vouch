// SPDX-License-Identifier: AGPL-3.0-or-later
// The station "Black Ball" (SPEC §3.2, §7.3, F-01..F-04): Tg and Tnwb on two DS18B20 buses, Ta and RH from the
// DHT22, a mean per interval, one signed type-1 packet per interval, local status on 3 LEDs + buzzer (A-04 with
// the NVS defaults wl/cl/ac) and an optional OLED. Only the OLED uses I2C, from sensor_task.
#include <DHT.h>
#include <Adafruit_SSD1306.h>
#include <DallasTemperature.h>
#include <OneWire.h>
#include <Wire.h>
#include <esp_task_wdt.h>
#include <esp_timer.h>
#include <math.h>
#include <sys/time.h>

#include "app.h"
#include "dust.h"
#include "interval.h"
#include "psp_wbgt.h"

static OneWire s_ow_tg(PIN_OW_TG), s_ow_tnwb(PIN_OW_TNWB);  // separate buses: Tg and Tnwb cannot swap (§3.2)
static DallasTemperature s_ds_tg(&s_ow_tg), s_ds_tnwb(&s_ow_tnwb);
static DHT s_dht(PIN_DHT, DHT22);
static Adafruit_SSD1306 s_oled(128, 64, &Wire, -1);
static bool s_has_oled = false;
static volatile uint32_t s_test_until = 0;
static volatile uint8_t s_test_outputs = 0;

// ---- the interval accumulator ----------------------------------------------------------------------------

static StationIntervals s_intervals;
static DustReading s_dust = {0, -1, 0};
static DustDiagnostics s_dust_diag;
static SemaphoreHandle_t s_lock;

// ---- local status (A-04 with the NVS defaults, §3.8) -----------------------------------------------------

static psp_w5 s_w5;
static volatile psp_state s_status = PSP_ST_GREY;
static volatile int s_work_min = 0;
static double s_w5_value = NAN;
static volatile uint32_t s_last_valid = 0;
static volatile uint32_t s_status_gen = 0;
static volatile bool s_sensor_err = false;
static float s_now[4] = {NAN, NAN, NAN, NAN};  // the last 2-s readings, for the OLED
static volatile uint32_t s_show_id_until = 0;

// Status and averaging are reset when leaving RUN or after a clock resynchronization.
static void reset_status() {
    psp_w5_reset(&s_w5);
    s_status = PSP_ST_GREY;
    s_work_min = 0;
    s_w5_value = NAN;
    s_last_valid = 0;
    s_sensor_err = false;
}

static bool status_fresh(uint32_t now) {
    const uint32_t last_valid = s_last_valid;
    return s_status_gen == time_generation() && now >= last_valid &&
           psp_is_fresh(now, last_valid, g_id.cf.interval_s);
}

static void update_status(double wbgt, uint32_t now) {
    psp_w5_add(&s_w5, wbgt);
    if (!isnan(wbgt)) s_last_valid = now;
    s_w5_value = psp_w5_value(&s_w5);
    int wl = store_get_u8("wl", PSP_WL_MODERATE), cl = store_get_u8("cl", PSP_CL_WORK), ac = store_get_u8("ac", 0);
    psp_status st = psp_status_eval(s_w5_value, (psp_workload)wl, (psp_clothing)cl, ac, 0.0,
                                    psp_is_fresh(now, s_last_valid, g_id.cf.interval_s), s_status);
    if (st.state != s_status) LOGI("status", "%s -> %s (W5 %.1f)", psp_state_name(s_status), psp_state_name(st.state), s_w5_value);
    s_status = st.state;
    s_work_min = st.work_min;
}

// ---- tasks ----------------------------------------------------------------------------------------------

static float read_ds(DallasTemperature &ds, int16_t offset_cdeg) {
    // Only read after a completed conversion. 85 C is also a legitimate measured temperature.
    if (!ds.isConversionComplete()) return NAN;
    float t = ds.getTempCByIndex(0);
    if (t == DEVICE_DISCONNECTED_C || !isfinite(t) || t < -55.0f || t > 125.0f) return NAN;
    return t + offset_cdeg / 100.0f;
}

static void oled_draw() {
    if (!s_has_oled) return;
    char line[24];
    s_oled.clearDisplay();
    s_oled.setTextColor(SSD1306_WHITE);
    s_oled.setCursor(0, 0);
    if (millis() < s_show_id_until) {
        s_oled.setTextSize(1);
        s_oled.println("STATION");
        s_oled.println(g_id.has_seed ? g_id.id_hex : "no key");
        s_oled.println(server_url().substring(0, 21));
        s_oled.display();
        return;
    }
    s_oled.setTextSize(2);  // Latin only, no Cyrillic font (§7.7)
    if (isnan(s_w5_value)) snprintf(line, sizeof line, "WBGT --");
    else snprintf(line, sizeof line, "WBGT %.1fC", s_w5_value);
    s_oled.println(line);
    if (s_status == PSP_ST_RED) snprintf(line, sizeof line, "RED %d/%d", s_work_min, 60 - s_work_min);
    else if (s_status == PSP_ST_BLACK) snprintf(line, sizeof line, "STOP");
    else snprintf(line, sizeof line, "%s", psp_state_name(s_status));
    s_oled.println(line);
    s_oled.setTextSize(1);
    snprintf(line, sizeof line, "Tg %.1f Tnwb %.1f", s_now[0], s_now[1]);
    s_oled.println(line);
    snprintf(line, sizeof line, "Ta %.1f RH %.0f%%", s_now[2], s_now[3]);
    s_oled.println(line);
    snprintf(line, sizeof line, "%s q%u%s", state_name(g_state), (unsigned)q_count(), net_link_up() ? " net" : "");
    s_oled.println(line);
    s_oled.display();
}

static void sensor_task(void *) {
    esp_task_wdt_add(nullptr);
    int16_t off_tg = store_get_i16("off_tg", 0), off_tnwb = store_get_i16("off_tnwb", 0);
    vTaskDelay(pdMS_TO_TICKS(2100));  // bare DHT22 power-on settling
    uint32_t last_dht = millis() - 2000;
    for (;;) {
        esp_task_wdt_reset();
        // on the 2-s grid, so the conversion never crosses an interval boundary (multiples of 10 s)
        struct timeval tv;
        gettimeofday(&tv, nullptr);
        uint32_t wait_ms = (uint32_t)((2 - tv.tv_sec % 2) * 1000 - tv.tv_usec / 1000);
        // Round up and cross the wall-clock boundary, even when the tick quantum is larger than 1 ms.
        vTaskDelay(pdMS_TO_TICKS(wait_ms) + 1);
        uint32_t t = now_unix(), gen = time_generation();
        uint16_t duration = g_id.has_cert && time_valid() && g_state == ST_RUN ? g_id.cf.interval_s : 0;
        // Only attempt a conversion on a bus that responds at its start.
        const bool tg_present = s_ow_tg.reset(), tnwb_present = s_ow_tnwb.reset();
        if (tg_present) s_ds_tg.requestTemperatures();  // non-blocking (setWaitForConversion(false))
        if (tnwb_present) s_ds_tnwb.requestTemperatures();
        vTaskDelay(pdMS_TO_TICKS(800));  // 12-bit conversion: up to 750 ms
        float v[4] = {tg_present ? read_ds(s_ds_tg, off_tg) : NAN,
                      tnwb_present ? read_ds(s_ds_tnwb, off_tnwb) : NAN, NAN, NAN};
        // Keep at least 2 s between actual DHT transactions even if the wall-clock grid jitters.
        uint32_t elapsed = millis() - last_dht;
        if (elapsed < 2000) vTaskDelay(pdMS_TO_TICKS(2000 - elapsed) + 1);
        last_dht = millis();
        if (s_dht.read(true)) {
            // Both values come from this same checked transaction.
            float ta = s_dht.readTemperature(), rh = s_dht.readHumidity();
            if (isfinite(ta) && ta >= -40 && ta <= 80) v[2] = ta;
            if (isfinite(rh) && rh >= 0 && rh <= 100) v[3] = rh;
        }
        DustDiagnostics dust_diag;
        int dust_mv = dust_read_mv(dust_diag);
        uint32_t dust_time = time_valid() ? now_unix() : 0;
        xSemaphoreTake(s_lock, portMAX_DELAY);
        memcpy(s_now, v, sizeof v);
        s_dust.mv = dust_mv;
        s_dust.time = dust_time;
        s_dust_diag = dust_diag;
        // Take the timing snapshot while holding the same mutex as packet_task. A late conversion
        // cannot leak into a newer interval, even if packet_task rolled the accumulator first.
        uint32_t now = now_unix(), current_gen = time_generation();
        uint16_t interval = g_id.cf.interval_s;
        if (time_valid() && g_id.has_cert && g_state == ST_RUN && interval) {
            s_intervals.roll(now / interval, current_gen, interval);
            if (duration == interval && gen == current_gen && now >= t && now - t < 2)
                s_intervals.add(t / interval, gen, duration, v);
        }
        xSemaphoreGive(s_lock);
        oled_draw();
    }
}

static void packet_task(void *) {
    esp_task_wdt_add(nullptr);
    static const char *const names[4] = {"Tg", "Tnwb", "Ta", "RH"};
    uint16_t running_interval = 0;
    for (;;) {
        esp_task_wdt_reset();
        vTaskDelay(pdMS_TO_TICKS(100));
        xSemaphoreTake(s_lock, portMAX_DELAY);
        uint32_t now = now_unix(), gen = time_generation();
        uint16_t interval = g_id.cf.interval_s;
        if (!time_valid() || !g_id.has_cert || g_state != ST_RUN || !interval) {
            if (running_interval) {
                s_intervals.reset();
                reset_status();
            }
            running_interval = 0;
            xSemaphoreGive(s_lock);
            continue;
        }
        if (running_interval != interval || s_status_gen != gen) {
            reset_status();
            s_status_gen = gen;
        }
        running_interval = interval;
        s_intervals.roll(now / interval, gen, interval);
        StationInterval c;
        bool ready = s_intervals.take(c);
        xSemaphoreGive(s_lock);
        if (!ready || c.gen != time_generation() || c.duration != g_id.cf.interval_s) continue;

        psp_packet_fields f = {};
        f.time = c.k * c.duration;
        bool err = false;
        for (int i = 0; i < 4; i++) {
            f.values[i] = c.n[i] ? (float)(c.sum[i] / c.n[i]) : NAN;  // NaN with 0 samples
            if (c.n[i] == 0) {
                err = true;
                LOGW("sensor", "%s: no valid reading in the interval", names[i]);
            }
        }
        s_sensor_err = err;
        double w = err ? NAN : psp_wbgt(f.values[0], f.values[1], f.values[2], (g_id.cf.flags & PSP_FLAG_OUTDOOR) != 0);
        update_status(w, now);
        uint8_t p[PSP_PACKET_LEN];
        if (!sign_packet(f, p)) {
            LOGW("packet", "cannot sign completed interval");
            continue;
        }
        q_push(p);
        LOGI("packet", "t=%lu Tg %.2f Tnwb %.2f Ta %.2f RH %.1f WBGT %.2f (%u queued)", (unsigned long)f.time,
             f.values[0], f.values[1], f.values[2], f.values[3], w, (unsigned)q_count());
    }
}

// ---- hooks ----------------------------------------------------------------------------------------------

const char *device_topic_branch() { return "site/stations"; }
const char *device_http_path() { return "/v1/site/packets"; }

const uint8_t *device_wire(const uint8_t *packets, size_t n, size_t *len) {
    *len = n * PSP_PACKET_LEN;  // the station stream is public: always plain D-01
    return packets;
}
bool device_sensor_error() { return s_sensor_err; }

DustReading station_dust_latest() {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    DustReading latest = s_dust;
    xSemaphoreGive(s_lock);
    return latest;
}

bool device_command(const String &cmd, const String &args) {
    if (cmd == "DUSTDIAG") {
        xSemaphoreTake(s_lock, portMAX_DELAY);
        DustDiagnostics d = s_dust_diag;
        int vo_mv = s_dust.mv;
        xSemaphoreGive(s_lock);
        serial_reply("OK init=%s code=%d phase_min=%d phase_max=%u attempts=%u late=%u rail=%u range=%u "
                     "raw=%d adc_mv=%d before=%u after=%u us=%lu vo_mv=%d",
                     d.init_stage, d.init_error, d.phase_min == UINT32_MAX ? -1 : (int)d.phase_min,
                     (unsigned)d.phase_max, d.attempts, d.late, d.rail, d.range, d.raw, d.adc_mv,
                     d.before, d.after, (unsigned long)d.elapsed_us, vo_mv);
        return true;
    }
    if (cmd == "DUST") {
        DustReading d = station_dust_latest();
        if (d.mv < 0) serial_reply("ERR dust: no valid optical sample");
        else serial_reply("OK vo_mv=%d zero_mv=%d", d.mv, d.zero_mv);
        return true;
    }
    if (cmd == "SETDUSTZERO") {
        int zero = 0;
        if (args != "CLEAR") {
            char *end;
            long value = strtol(args.c_str(), &end, 10);
            if (*end || value < 300 || value > 1500) {
                serial_reply("ERR usage: SETDUSTZERO <300..1500 mV>|CLEAR");
                return true;
            }
            zero = (int)value;
        }
        if (!store_set_str("dust_zero", String(zero).c_str())) { serial_reply("ERR storage"); return true; }
        xSemaphoreTake(s_lock, portMAX_DELAY);
        s_dust.zero_mv = zero;
        xSemaphoreGive(s_lock);
        serial_reply("OK zero_mv=%d", zero);
        return true;
    }
    if (cmd == "SENSORS") {
        float v[4];
        xSemaphoreTake(s_lock, portMAX_DELAY);
        memcpy(v, s_now, sizeof v);
        xSemaphoreGive(s_lock);
        serial_reply("OK Tg=%.2f Tnwb=%.2f Ta=%.2f RH=%.1f", v[0], v[1], v[2], v[3]);
        return true;
    }
    if (cmd == "TEST") {
        uint8_t mask = args == "GREEN" ? 1 : args == "YELLOW" ? 2 : args == "RED" ? 4 : args == "BUZZER" ? 8 : 0;
        if (!mask) { serial_reply("ERR usage: TEST GREEN|YELLOW|RED|BUZZER"); return true; }
        s_test_outputs = mask;
        s_test_until = millis() + (mask == 8 ? 200 : 1000);
        serial_reply("OK test");
        return true;
    }
    if (cmd == "SETWL") {
        char wl[16] = "", cl[16] = "";
        int ac = -1;
        if (sscanf(args.c_str(), "%15s %15s %d", wl, cl, &ac) != 3 || (ac != 0 && ac != 1)) {
            serial_reply("ERR usage: SETWL <workload> <clothing> <0|1>");
            return true;
        }
        int w = psp_workload_parse(wl), c = psp_clothing_parse(cl);
        if (w < 0 || c < 0) {
            serial_reply("ERR unknown workload or clothing");
            return true;
        }
        if (!store_set_u8("wl", (uint8_t)w) || !store_set_u8("cl", (uint8_t)c) || !store_set_u8("ac", (uint8_t)ac)) {
            serial_reply("ERR storage");
            return true;
        }
        serial_reply("OK wl=%s cl=%s ac=%d", wl, cl, ac);
        return true;
    }
    if (cmd == "SETCAL" || cmd == "RAWDB" || cmd == "STOP") {
        serial_reply("ERR badge only");
        return true;
    }
    return false;
}

static void leds(bool g, bool y, bool r) {
    digitalWrite(PIN_LED_GREEN, g);
    digitalWrite(PIN_LED_YELLOW, y);
    digitalWrite(PIN_LED_RED, r);
}

void device_indicate(uint32_t ms) {
    if ((int32_t)(millis() - s_test_until) < 0) {
        leds(s_test_outputs & 1, s_test_outputs & 2, s_test_outputs & 4);
        digitalWrite(PIN_BUZZER, (s_test_outputs & 8) != 0);
        return;
    }
    if (s_test_outputs) { s_test_outputs = 0; digitalWrite(PIN_BUZZER, LOW); }
    // Only this task owns the buzzer pattern. A newly selected pattern always starts at bit zero.
    static uint32_t pattern = 0, last_minute = 0;
    static uint8_t steps = 0, step = 0;
    static psp_state previous = PSP_ST_GREY;
    const uint32_t now = now_unix();
    const bool fresh = g_state == ST_RUN && time_valid() && status_fresh(now);
    const psp_state status = fresh && !s_sensor_err ? s_status : PSP_ST_GREY;
    if (status != previous) {
        steps = step = 0;
        if (status == PSP_ST_RED) { pattern = 0b10101; steps = 10; }
        if (status == PSP_ST_BLACK) { pattern = 0x3FF; steps = 20; last_minute = now / 60; }
        previous = status;
    }
    if (status == PSP_ST_BLACK && now / 60 != last_minute) {
        last_minute = now / 60;
        pattern = 0x3FF;
        steps = 20;
        step = 0;
    }
    digitalWrite(PIN_BUZZER, step < steps && ((pattern >> (step / 2)) & 1));
    if (step < steps) ++step;
    // BOOT held for 3 s shows device_id and url (§3.2)
    static uint32_t pressed_ms = 0;
    if (digitalRead(PIN_BUTTON) == LOW) {
        pressed_ms += 50;
        if (pressed_ms == 3000) {
            s_show_id_until = millis() + 5000;
            LOGI("button", "id %s url %s", g_id.has_seed ? g_id.id_hex : "-", server_url().c_str());
        }
    } else {
        pressed_ms = 0;
    }

    bool on1 = (ms / 500) % 2 == 0, on4 = (ms / 125) % 2 == 0, on2 = (ms / 250) % 2 == 0;
    if (g_state == ST_PROVISION) return leds(on1, on1, on1);
    if (!net_wifi_up()) return leds(false, on1, false);
    if (!time_valid()) return leds(false, on4, false);
    if (s_sensor_err) return leds(false, true, true);
    switch (status) {
        case PSP_ST_GREEN: return leds(true, false, false);
        case PSP_ST_YELLOW: return leds(false, true, false);
        case PSP_ST_RED: return leds(false, false, true);
        case PSP_ST_BLACK: return leds(false, false, on2);
        default: return leds(false, false, false);  // GREY: no data yet
    }
}

void device_setup() {
    s_lock = xSemaphoreCreateMutex();
    configASSERT(s_lock);
    psp_w5_reset(&s_w5);
    for (int pin : {PIN_LED_GREEN, PIN_LED_YELLOW, PIN_LED_RED, PIN_BUZZER}) {
        pinMode(pin, OUTPUT);
        digitalWrite(pin, LOW);
    }
    pinMode(PIN_BUTTON, INPUT_PULLUP);
    int zero = store_get_str("dust_zero", "0").toInt();
    s_dust.zero_mv = zero >= 300 && zero <= 1500 ? zero : 0;
    if (!dust_begin()) LOGW("dust", "ADC/PWM init failed");
    for (DallasTemperature *ds : {&s_ds_tg, &s_ds_tnwb}) {
        ds->begin();
        ds->setResolution(12);
        ds->setWaitForConversion(false);
    }
    s_dht.begin();
    if (PSP_HAS_OLED) {
        Wire.begin(PIN_SDA, PIN_SCL);
        Wire.beginTransmission(OLED_ADDR);
        s_has_oled = Wire.endTransmission() == 0 && s_oled.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR, true, false);
    }
    LOGI("sensor", "DS18B20 Tg GPIO%d (%d), Tnwb GPIO%d (%d), DHT22 GPIO%d, OLED %s",
         PIN_OW_TG, s_ds_tg.getDeviceCount(), PIN_OW_TNWB, s_ds_tnwb.getDeviceCount(),
         PIN_DHT, s_has_oled ? "ok" : "disabled/missing");
    xTaskCreatePinnedToCore(sensor_task, "sensor", 4096, nullptr, 3, nullptr, 1);
    xTaskCreatePinnedToCore(packet_task, "packet", 6144, nullptr, 3, nullptr, 1);
}
