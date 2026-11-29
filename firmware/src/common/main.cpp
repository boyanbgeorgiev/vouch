// SPDX-License-Identifier: AGPL-3.0-or-later
// Boot, log, serial commands (SPEC §5.2) and the indication task. The Arduino loop() reads the serial port,
// so the commands work in every state (§7.2).
#include <WiFi.h>
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <stdarg.h>

#include "app.h"
#include <ArduinoJson.h>

volatile AppState g_state = ST_BOOT;
static SemaphoreHandle_t s_out_lock;

const char *state_name(AppState s) {
    switch (s) {
        case ST_BOOT: return "BOOT";
        case ST_PROVISION: return "PROVISION";
        case ST_WIFI: return "WIFI";
        case ST_TIME: return "TIME";
        case ST_RUN: return "RUN";
    }
    return "?";
}

static void out_line(const char *prefix, const char *fmt, va_list ap) {
    char buf[320];
    vsnprintf(buf, sizeof buf, fmt, ap);
    if (s_out_lock) xSemaphoreTake(s_out_lock, portMAX_DELAY);
    if (prefix) Serial.print(prefix);
    Serial.println(buf);
    if (s_out_lock) xSemaphoreGive(s_out_lock);
}

void plog(const char *level, const char *module, const char *fmt, ...) {
    char prefix[48];
    snprintf(prefix, sizeof prefix, "[%lu] %s %s: ", (unsigned long)(time_valid() ? now_unix() : 0), level, module);
    va_list ap;
    va_start(ap, fmt);
    out_line(prefix, fmt, ap);
    va_end(ap);
}

void serial_reply(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    out_line(nullptr, fmt, ap);
    va_end(ap);
}

// ---- serial commands -------------------------------------------------------------------------------------

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool parse_hex(const String &s, uint8_t *out, size_t len) {
    if (s.length() != len * 2) return false;
    for (size_t i = 0; i < len; i++) {
        int hi = hex_nibble(s[2 * i]), lo = hex_nibble(s[2 * i + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)(hi << 4 | lo);
    }
    return true;
}

static void cmd_info() {
    char pub[65] = "";
    if (g_id.has_seed)
        for (int i = 0; i < 32; i++) sprintf(pub + 2 * i, "%02x", g_id.pub[i]);
    serial_reply("OK type=%d id=%s pub=%s cert=%d ctr=%lu url=%s fw=%s storage=%s", PSP_DEVICE_TYPE,
                 g_id.has_seed ? g_id.id_hex : "", pub, g_id.has_cert ? 1 : 0, (unsigned long)counter_last(),
                 server_url().c_str(), FW_VERSION, store_healthy() ? "ok" : "error");
}

static void handle_command(String line) {
    line.trim();
    if (line.isEmpty()) return;
    int sp = line.indexOf(' ');
    String cmd = sp < 0 ? line : line.substring(0, sp);
    String args = sp < 0 ? String() : line.substring(sp + 1);
    args.trim();
    cmd.toUpperCase();

    if (cmd == "INFO") {
        cmd_info();
    } else if (cmd == "MQTTDIAG") {
        net_mqtt_diag();
    } else if (cmd == "KEYGEN") {
        bool force = args.equalsIgnoreCase("FORCE");
        if (!args.isEmpty() && !force) return serial_reply("ERR usage: KEYGEN [FORCE]");
        if (!store_keygen(force)) return serial_reply(store_healthy() ? "ERR exists" : "ERR storage");
        g_state = ST_PROVISION;  // a new identity has no certificate
        serial_reply("OK id=%s", g_id.id_hex);
    } else if (cmd == "SETCERT") {
        uint8_t cert[PSP_CERT_LEN];
        if (!g_id.has_seed) return serial_reply("ERR no key: KEYGEN first");
        if (!parse_hex(args, cert, sizeof cert)) return serial_reply("ERR cert must be 260 hex characters");
        psp_result r;
        bool stored = store_setcert(cert, r);
        if (r == PSP_ERR_CAL_MISMATCH) return serial_reply("ERR cal: cal_offset_cdb differs from SETCAL");
        if (r != PSP_OK) return serial_reply("ERR E-%02d", (int)r);
        if (!stored) return serial_reply("ERR storage");
        if (g_state == ST_PROVISION) g_state = ST_WIFI;
        serial_reply("OK cert interval=%u scale=%u", g_id.cf.interval_s, g_id.cf.time_scale);
    } else if (cmd == "SETURL") {
        if (!args.startsWith("https://") || args.length() <= 8 || args.length() > 120)
            return serial_reply("ERR url must start with https://");
        while (args.endsWith("/")) args.remove(args.length() - 1);
        if (!store_set_str("url", args.c_str())) return serial_reply("ERR storage");
        serial_reply("OK url=%s (REBOOT to reconnect)", args.c_str());
    } else if (cmd == "SETWIFI") {
        String ssid, pass;
        if (args.startsWith("{")) {
            JsonDocument doc;
            if (deserializeJson(doc, args) != DeserializationError::Ok || !doc["ssid"].is<const char *>() || !doc["pass"].is<const char *>())
                return serial_reply("ERR SETWIFI JSON needs ssid and pass strings");
            ssid = doc["ssid"].as<const char *>();
            pass = doc["pass"].as<const char *>();
        } else {
            int s2 = args.indexOf(' ');
            if (s2 <= 0) return serial_reply("ERR usage: SETWIFI <ssid> <pass> or JSON");
            ssid = args.substring(0, s2);
            pass = args.substring(s2 + 1);
        }
        if (ssid.isEmpty() || ssid.length() > 32 || pass.length() > 64) return serial_reply("ERR invalid Wi-Fi lengths");
        if (!store_set_str("ssid", ssid.c_str()) || !store_set_str("pass", pass.c_str())) return serial_reply("ERR storage");
        WiFi.disconnect();  // the state machine reconnects with the new network
        serial_reply("OK wifi");
    } else if (cmd == "SETMQTT") {
        if (args.isEmpty() || args.length() > 128) return serial_reply("ERR usage: SETMQTT <password>");
        if (!store_set_str("mqtt_pass", args.c_str())) return serial_reply("ERR storage");
        serial_reply("OK mqtt (REBOOT to reconnect)");
    } else if (cmd == "REBOOT") {
        serial_reply("OK reboot");
        Serial.flush();
        delay(100);
        ESP.restart();
    } else if (!device_command(cmd, args)) {
        serial_reply("ERR unknown command %s", cmd.c_str());
    }
}

// ---- indication task -------------------------------------------------------------------------------------

static void indication_task(void *) {
    for (;;) {
        device_indicate(millis());
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

void setup() {
    s_out_lock = xSemaphoreCreateMutex();
    Serial.begin(115200);
    Serial.setTimeout(50);
    delay(200);
    // Wi-Fi on before anything else: esp_fill_random is a true RNG only with the radio running (KEYGEN, §5.1)
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(false);
    // task watchdog (§7.3): a blocked task restarts the device; the counter continues from a new block
    esp_task_wdt_init(30, true);

    q_init();
    store_begin();
    g_state = (g_id.has_seed && g_id.has_cert) ? ST_WIFI : ST_PROVISION;
    LOGI("boot", "fw %s type %d id %s state %s", FW_VERSION, PSP_DEVICE_TYPE, g_id.has_seed ? g_id.id_hex : "-",
         state_name(g_state));

    device_setup();
    xTaskCreatePinnedToCore(indication_task, "ind", 3072, nullptr, 1, nullptr, 1);
    net_start();
}

void loop() {
    static String line;
    while (Serial.available()) {
        char c = (char)Serial.read();
        if (c == '\n' || c == '\r') {
            if (!line.isEmpty()) handle_command(line);
            line = "";
        } else if (line.length() < 400) {
            line += c;
        }
    }
    delay(5);
}
