// SPDX-License-Identifier: AGPL-3.0-or-later
// The state machine of SPEC §7.2 and the network: Wi-Fi with backoff, time (SNTP, then GET /v1/time), and
// packet batches over MQTT/WSS (spec/mqtt.md, stop-and-wait) or HTTPS POST (the fallback, PSP_USE_MQTT 0).
// Measurement never waits for this task: packets wait in the queue.
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_task_wdt.h>
#include <esp_timer.h>
#include <esp_sntp.h>
#include <mqtt_client.h>
#include <sys/time.h>

#include "app.h"
#include "isrg_root_x1.h"
#if PSP_DEVICE_TYPE == 1 && PSP_USE_MQTT
#include "../station/dust.h"
#endif

#if __has_include("secrets.h")
#include "secrets.h"
#else
#warning "include/secrets.h is missing: built with the placeholders of secrets.h.example"
#include "secrets.h.example"
#endif

#define VALID_UNIX 1767225600u  // 2026-01-01
#define BATCH_MAX PSP_BATCH_MAX
#define ACK_TIMEOUT_MS 10000
#define SEND_PERIOD_MS 2000

// ---- time -----------------------------------------------------------------------------------------------

static volatile uint32_t s_time_gen = 0;
static volatile bool s_time_synced = false;
static bool s_tracking = false;
static int64_t s_base_mono_us = 0, s_base_unix_us = 0;

bool time_valid() { return s_time_synced && (uint32_t)time(nullptr) > VALID_UNIX; }
uint32_t now_unix() { return (uint32_t)time(nullptr); }
uint32_t time_generation() { return s_time_gen; }

static int64_t unix_us() {
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    return (int64_t)tv.tv_sec * 1000000 + tv.tv_usec;
}

// Called about once a second: the first valid time and every jump of more than 2 s start a new generation,
// so the interval that is open is dropped (§7.5).
static void time_track() {
    if (!time_valid()) return;
    int64_t mono = esp_timer_get_time(), now = unix_us();
    if (!s_tracking) {
        s_tracking = true;
        s_time_gen++;
        LOGI("time", "synced; measuring from the next interval boundary");
    } else {
        int64_t diff = now - (s_base_unix_us + (mono - s_base_mono_us));
        if (diff > 2000000 || diff < -2000000) {
            s_time_gen++;
            LOGW("time", "jump of %lld ms: the open interval is dropped", (long long)(diff / 1000));
        }
    }
    s_base_mono_us = mono;
    s_base_unix_us = now;
}

// ---- HTTPS (§7.6) ---------------------------------------------------------------------------------------

static bool http_begin(HTTPClient &http, WiFiClientSecure &secure, const String &path) {
    String url = server_url() + path;
    if (!url.startsWith("https://")) return false;
    secure.setCACert(ISRG_ROOT_X1_PEM);
    secure.setHandshakeTimeout(10);  // seconds; the default 120 s would outlast the 30-s task watchdog
    http.setConnectTimeout(5000);
    http.setTimeout(5000);
    if (!http.begin(secure, url)) return false;
    http.addHeader("X-Pasport-Fw", FW_VERSION);
    return true;
}

static int http_request(const String &path, const uint8_t *body, size_t len, String *response) {
    WiFiClientSecure secure;
    HTTPClient http;
    if (!http_begin(http, secure, path)) return -1;
    int code;
    if (body) {
        http.addHeader("Content-Type", "application/octet-stream");
        code = http.POST(const_cast<uint8_t *>(body), len);
    } else {
        code = http.GET();
    }
    if (response && code > 0) *response = http.getString();
    http.end();
    return code;
}

int net_get(const String &path, String *body) { return http_request(path, nullptr, 0, body); }

int net_get_bin(const String &path, uint8_t *out, size_t len) {
    WiFiClientSecure secure;
    HTTPClient http;
    if (!http_begin(http, secure, path)) return -1;
    int code = http.GET();
    if (code == 200 && (http.getSize() != (int)len || http.getStreamPtr()->readBytes(out, len) != len)) code = -2;
    http.end();
    return code;
}

// Certificate validation needs a plausible clock even when UDP/SNTP is blocked.
// The build date is only a TLS bootstrap, NEVER permission to sign measurement packets.
// configTime(0, 0, ...) sets TZ to UTC before this function is called.
static void tls_clock_bootstrap() {
    if ((uint32_t)time(nullptr) > VALID_UNIX) return;
    const char *months = "JanFebMarAprMayJunJulAugSepOctNovDec";
    char month[4] = {};
    int day, year, hour, minute, second;
    if (sscanf(__DATE__, "%3s %d %d", month, &day, &year) != 3 ||
        sscanf(__TIME__, "%d:%d:%d", &hour, &minute, &second) != 3) return;
    const char *m = strstr(months, month);
    if (!m) return;
    struct tm built = {};
    built.tm_year = year - 1900;
    built.tm_mon = (m - months) / 3;
    built.tm_mday = day;
    built.tm_hour = hour;
    built.tm_min = minute;
    built.tm_sec = second;
    struct timeval tv = {mktime(&built), 0};
    settimeofday(&tv, nullptr);
}

static void on_sntp_sync(struct timeval *tv) {
    s_time_synced = tv && tv->tv_sec > VALID_UNIX;
}

static bool time_from_server() {
    tls_clock_bootstrap();
    String body;
    int code = http_request("/v1/time", nullptr, 0, &body);
    if (code != 200) {
        LOGW("time", "GET /v1/time failed (%d)", code);
        return false;
    }
    JsonDocument doc;
    if (deserializeJson(doc, body) != DeserializationError::Ok) return false;
    uint32_t unix = doc["unix"] | 0u;
    if (unix <= VALID_UNIX) return false;
    struct timeval tv = {(time_t)unix, 0};
    settimeofday(&tv, nullptr);
    s_time_synced = true;
    LOGI("time", "set from GET /v1/time");
    return true;
}

// ---- MQTT (spec/mqtt.md) ---------------------------------------------------------------------------------

struct Ack {
    uint32_t batch;
    int status, n, accepted, duplicates, rejected;
};

static esp_mqtt_client_handle_t s_mqtt = nullptr;
static volatile bool s_connected = false, s_subscribed = false;
static QueueHandle_t s_acks;
static String s_topic_base, s_topic_ack, s_topic_status, s_mqtt_uri, s_mqtt_pass;
static char s_mqtt_id[17] = "";
static volatile uint32_t s_sent_records = 0;

static char s_last_mqtt_error[96] = "last=none";
static portMUX_TYPE s_mqtt_error_lock = portMUX_INITIALIZER_UNLOCKED;

void net_mqtt_diag() {
#if PSP_USE_MQTT
    char detail[sizeof s_last_mqtt_error];
    portENTER_CRITICAL(&s_mqtt_error_lock);
    memcpy(detail, s_last_mqtt_error, sizeof detail);
    portEXIT_CRITICAL(&s_mqtt_error_lock);
    serial_reply("OK connected=%d %s", (int)s_connected, detail);
#else
    serial_reply("OK transport=https");
#endif
}

static void mqtt_error(const esp_mqtt_error_codes_t *err) {
    char detail[sizeof s_last_mqtt_error] = "last=unknown";
    if (err && err->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED) {
        snprintf(detail, sizeof detail, "last=refused connack=%d", (int)err->connect_return_code);
    } else if (err && err->error_type == MQTT_ERROR_TYPE_TCP_TRANSPORT) {
        snprintf(detail, sizeof detail, "last=transport esp=0x%x tls=%d verify=0x%x errno=%d",
                 (unsigned)err->esp_tls_last_esp_err, err->esp_tls_stack_err,
                 (unsigned)err->esp_tls_cert_verify_flags, err->esp_transport_sock_errno);
    }
    portENTER_CRITICAL(&s_mqtt_error_lock);
    memcpy(s_last_mqtt_error, detail, sizeof detail);
    portEXIT_CRITICAL(&s_mqtt_error_lock);
    LOGW("mqtt", "%s", detail);
}

static void mqtt_event(void *, esp_event_base_t, int32_t event_id, void *event_data) {
    esp_mqtt_event_handle_t ev = (esp_mqtt_event_handle_t)event_data;
    switch ((esp_mqtt_event_id_t)event_id) {
        case MQTT_EVENT_CONNECTED: {
            s_connected = true;
            s_subscribed = false;
            esp_mqtt_client_subscribe(s_mqtt, s_topic_ack.c_str(), 1);
            char status[64];
            snprintf(status, sizeof status, "{\"online\":true,\"type\":%d,\"fw\":\"%s\"}", PSP_DEVICE_TYPE, FW_VERSION);
            esp_mqtt_client_publish(s_mqtt, s_topic_status.c_str(), status, 0, 1, 1);
            LOGI("mqtt", "connected");
            break;
        }
        case MQTT_EVENT_SUBSCRIBED:
            s_subscribed = true;  // batches only after this (spec/mqtt.md §5, step 2)
            break;
        case MQTT_EVENT_DISCONNECTED:
            if (s_connected) LOGW("mqtt", "disconnected");
            s_connected = s_subscribed = false;
            break;
        case MQTT_EVENT_DATA: {
            // event->data is not NUL terminated: parse with data_len (step 5)
            if (ev->topic_len != (int)s_topic_ack.length() || memcmp(ev->topic, s_topic_ack.c_str(), ev->topic_len) != 0)
                break;
            JsonDocument doc;
            if (deserializeJson(doc, ev->data, ev->data_len) != DeserializationError::Ok) break;
            const char *batch = doc["batch"] | "";
            if (strlen(batch) != 8) break;
            uint8_t batch_bytes[4];
            if (!parse_hex(String(batch), batch_bytes, sizeof batch_bytes)) break;
            Ack a;
            a.batch = strtoul(batch, nullptr, 16);
            a.status = doc["status"] | 0;
            a.n = doc["n"] | -1;
            a.accepted = doc["accepted"] | 0;
            a.duplicates = doc["duplicates"] | 0;
            a.rejected = doc["rejected"].is<JsonArray>() ? (int)doc["rejected"].size() : 0;
            xQueueSend(s_acks, &a, 0);
            break;
        }
        case MQTT_EVENT_ERROR:
            mqtt_error(ev->error_handle);
            break;
        default:
            break;
    }
}

static bool mqtt_start() {
    String url = server_url();
    s_mqtt_uri = "wss://" + url.substring(8) + PSP_MQTT_PATH;
    memcpy(s_mqtt_id, g_id.id_hex, sizeof s_mqtt_id);
    s_topic_base = String("pasport/v1/") + device_topic_branch() + "/" + g_id.id_hex;
    s_topic_ack = s_topic_base + "/ack";
    s_topic_status = s_topic_base + "/status";
    static const char lwt[] = "{\"online\":false}";

    esp_mqtt_client_config_t cfg = {};
    cfg.uri = s_mqtt_uri.c_str();
    cfg.cert_pem = ISRG_ROOT_X1_PEM;
    cfg.client_id = s_mqtt_id;
    cfg.username = PSP_MQTT_USER;
    s_mqtt_pass = store_get_str("mqtt_pass", PSP_MQTT_PASS);
    cfg.password = s_mqtt_pass.c_str();
    cfg.keepalive = 30;
    cfg.disable_clean_session = 0;
    cfg.buffer_size = 8192;
    cfg.reconnect_timeout_ms = 5000;
    cfg.lwt_topic = s_topic_status.c_str();
    cfg.lwt_msg = lwt;
    cfg.lwt_qos = 1;
    cfg.lwt_retain = 1;
    s_mqtt = esp_mqtt_client_init(&cfg);
    if (!s_mqtt) { LOGE("mqtt", "client allocation failed"); return false; }
    if (esp_mqtt_client_register_event(s_mqtt, (esp_mqtt_event_id_t)ESP_EVENT_ANY_ID, mqtt_event, nullptr) != ESP_OK ||
        esp_mqtt_client_start(s_mqtt) != ESP_OK) {
        esp_mqtt_client_destroy(s_mqtt);
        s_mqtt = nullptr;
        LOGE("mqtt", "client start failed");
        return false;
    }
    LOGI("mqtt", "connecting to %s", s_mqtt_uri.c_str());
    return true;
}

// ---- batches --------------------------------------------------------------------------------------------

static uint8_t s_batch_buf[BATCH_MAX * PSP_PACKET_LEN];
static struct {
    bool active;
    uint32_t batch, sent_ms;
    uint64_t through;
    size_t n;
} s_pending = {};
static uint32_t s_next_batch = 0, s_next_try_ms = 0, s_backoff_s = 0, s_last_send_ms = 0;

static void backoff(const char *why) {
    s_backoff_s = s_backoff_s ? (s_backoff_s * 2 > 60 ? 60 : s_backoff_s * 2) : 2;  // 2, 4, 8 … 60 s
    s_next_try_ms = millis() + s_backoff_s * 1000;
    LOGW("net", "%s; next try in %lu s (%u queued)", why, (unsigned long)s_backoff_s, (unsigned)q_count());
}

// Removes the records the server answered for. Records lost to queue overflow meanwhile were the oldest,
// i.e. the ones in flight.
static void done(size_t n) {
    q_ack(s_pending.through);
    s_sent_records += n;
    s_backoff_s = 0;
    s_next_try_ms = 0;
}

static void handle_status(int status, int n, int accepted, int duplicates, int rejected) {
    if (status == 200 && n == (int)s_pending.n) {
        LOGI("net", "batch %08lx: %d accepted, %d duplicates, %d rejected", (unsigned long)s_pending.batch, accepted,
             duplicates, rejected);
        done(s_pending.n);
    } else {
        char why[64];
        snprintf(why, sizeof why, "batch %08lx answered %d (n %d of %u)", (unsigned long)s_pending.batch, status, n,
                 (unsigned)s_pending.n);
        if (status == 400 || status == 413 || status == 200) LOGE("net", "%s: firmware bug?", why);
        backoff(why);
    }
    s_pending.active = false;
}

#if !PSP_USE_MQTT
static void send_https() {
    uint64_t through;
    size_t n = q_snapshot(s_batch_buf, BATCH_MAX, &through), len;
    if (!n) return;
    const uint8_t *wire = device_wire(s_batch_buf, n, &len);
    if (!wire) return;
    s_pending = {true, 0, millis(), through, n};
    String body;
    int code = http_request(device_http_path(), wire, len, &body);
    JsonDocument doc;
    int acc = 0, dup = 0, rej = 0;
    if (code == 200 && deserializeJson(doc, body) == DeserializationError::Ok) {
        acc = doc["accepted"] | 0;
        dup = doc["duplicates"] | 0;
        rej = doc["rejected"].is<JsonArray>() ? (int)doc["rejected"].size() : 0;
    }
    if (code < 0) {
        s_pending.active = false;
        backoff("HTTPS POST failed");
        return;
    }
    handle_status(code, code == 200 ? (int)n : -1, acc, dup, rej);
}
#endif

static void batches_tick() {
#if PSP_USE_MQTT
    Ack a;
    while (xQueueReceive(s_acks, &a, 0) == pdTRUE) {
        if (s_pending.active && a.batch == s_pending.batch) handle_status(a.status, a.n, a.accepted, a.duplicates, a.rejected);
        // any other batch is ignored (spec/mqtt.md §3)
    }
    if (s_pending.active && millis() - s_pending.sent_ms > ACK_TIMEOUT_MS) {
        s_pending.active = false;
        backoff("no ack within 10 s");
    }
    if (s_pending.active || !s_connected || !s_subscribed) return;
    if (millis() - s_last_send_ms < SEND_PERIOD_MS || (s_next_try_ms && (int32_t)(millis() - s_next_try_ms) < 0)) return;
    uint64_t through;
    size_t n = q_snapshot(s_batch_buf, BATCH_MAX, &through), len;
    if (!n) return;
    s_last_send_ms = millis();
    const uint8_t *wire = device_wire(s_batch_buf, n, &len);
    if (!wire) return;
    uint32_t batch = s_next_batch++;
    char topic[96];
    snprintf(topic, sizeof topic, "%s/packets/%08lx", s_topic_base.c_str(), (unsigned long)batch);
    s_pending = {true, batch, millis(), through, n};
    if (esp_mqtt_client_publish(s_mqtt, topic, (const char *)wire, len, 1, 0) < 0) {
        s_pending.active = false;
        backoff("publish failed");
    }
#else
    if (millis() - s_last_send_ms < SEND_PERIOD_MS || (s_next_try_ms && (int32_t)(millis() - s_next_try_ms) < 0)) return;
    s_last_send_ms = millis();
    send_https();
#endif
}

bool net_wifi_up() { return WiFi.status() == WL_CONNECTED; }
bool net_link_up() { return PSP_USE_MQTT ? (s_connected && s_subscribed) : net_wifi_up(); }
uint32_t net_sent_records() { return s_sent_records; }

// ---- the state machine (§7.2) ---------------------------------------------------------------------------

#if PSP_DEVICE_TYPE == 1 && PSP_USE_MQTT
// Live optical telemetry, independent of the signed D-01 batch queue.
static void publish_dust() {
    static uint32_t last_try = 0;
    if (!s_connected || !s_subscribed || !g_id.has_cert || g_state != ST_RUN ||
        !time_valid() || millis() - last_try < 10000) return;
    last_try = millis();
    DustReading d = station_dust_latest();
    uint32_t now = now_unix();
    if (!d.time || d.time > now || now - d.time > 5) return;
    JsonDocument doc;
    doc["time"] = d.time;
    if (d.mv < 0) doc["vo_mv"] = nullptr;
    else doc["vo_mv"] = d.mv;
    if (!d.zero_mv) doc["zero_mv"] = nullptr;
    else doc["zero_mv"] = d.zero_mv;
    char payload[96];
    size_t size = serializeJson(doc, payload, sizeof payload);
    String topic = s_topic_base + "/dust";
    if (esp_mqtt_client_publish(s_mqtt, topic.c_str(), payload, size, 0, 0) < 0)
        LOGW("dust", "MQTT publish failed");
}
#endif

#if PSP_DEVICE_TYPE == 2 && PSP_USE_MQTT && PSP_SEAL
static void publish_sound_preview() {
    static uint32_t last_try = 0;
    if (!net_link_up() || g_state != ST_RUN || millis() - last_try < 2000) return;
    last_try = millis();
    uint8_t envelope[PSP_ENVELOPE_LEN];
    if (!badge_sound_envelope(envelope)) return;
    static const char digits[] = "0123456789abcdef";
    char hex[2 * PSP_ENVELOPE_LEN + 1];
    for (size_t i = 0; i < sizeof envelope; ++i) {
        hex[2 * i] = digits[envelope[i] >> 4];
        hex[2 * i + 1] = digits[envelope[i] & 15];
    }
    hex[sizeof hex - 1] = 0;
    char body[sizeof hex + 64];
    int size = snprintf(body, sizeof body, "{\"online\":true,\"type\":2,\"fw\":\"%s\",\"sound\":\"%s\"}", FW_VERSION, hex);
    if (esp_mqtt_client_publish(s_mqtt, s_topic_status.c_str(), body, size, 0, 0) < 0)
        LOGW("mqtt", "sound preview publish failed");
}
#endif

static bool wifi_connect() {
    String ssid = store_get_str("ssid", WIFI_SSID), pass = store_get_str("pass", WIFI_PASS);
    WiFi.begin(ssid.c_str(), pass.c_str());
    for (int i = 0; i < 100 && WiFi.status() != WL_CONNECTED; i++) {
        esp_task_wdt_reset();
        vTaskDelay(pdMS_TO_TICKS(100));
    }
    return WiFi.status() == WL_CONNECTED;
}

static void net_task(void *) {
    esp_task_wdt_add(nullptr);
    uint32_t wifi_backoff = 1;
    bool sntp_started = false, mqtt_started = false;
    uint32_t last_track = 0;
    for (;;) {
        esp_task_wdt_reset();
        AppState st = g_state;
        if (st == ST_PROVISION || st == ST_BOOT) {
            vTaskDelay(pdMS_TO_TICKS(200));
            continue;
        }
        if (!net_wifi_up()) {
            if (st == ST_WIFI || st == ST_TIME) g_state = ST_WIFI;
            LOGI("wifi", "connecting");
            if (wifi_connect()) {
                LOGI("wifi", "connected");
                wifi_backoff = 1;
                if (!sntp_started) {
                    sntp_set_time_sync_notification_cb(on_sntp_sync);
                    configTime(0, 0, "pool.ntp.org", "time.google.com");  // re-syncs every hour by itself
                    sntp_started = true;
                }
                if (g_state == ST_WIFI) g_state = ST_TIME;
            } else {
                WiFi.disconnect();
                LOGW("wifi", "not connected; retry in %lu s", (unsigned long)wifi_backoff);
                for (uint32_t i = 0; i < wifi_backoff * 10; i++) {
                    esp_task_wdt_reset();
                    vTaskDelay(pdMS_TO_TICKS(100));
                }
                wifi_backoff = wifi_backoff * 2 > 30 ? 30 : wifi_backoff * 2;  // 1, 2, 4 … 30 s
                continue;
            }
        }
        if (g_state == ST_WIFI) g_state = ST_TIME;
        if (g_state == ST_TIME) {
            for (int i = 0; i < 150 && !time_valid(); i++) {  // SNTP up to 15 s
                esp_task_wdt_reset();
                vTaskDelay(pdMS_TO_TICKS(100));
            }
            if (!time_valid() && !time_from_server()) {
                vTaskDelay(pdMS_TO_TICKS(2000));
                continue;
            }
            time_track();
            g_state = ST_RUN;
            LOGI("state", "RUN");
        }
        // RUN
        if (millis() - last_track >= 1000) {
            last_track = millis();
            time_track();
        }
#if PSP_USE_MQTT
        if (mqtt_started && strcmp(s_mqtt_id, g_id.id_hex) != 0) {  // KEYGEN FORCE and a new certificate
            esp_mqtt_client_stop(s_mqtt);
            esp_mqtt_client_destroy(s_mqtt);
            s_connected = s_subscribed = false;
            s_pending.active = false;
            mqtt_started = false;
        }
        if (!mqtt_started) {
            mqtt_started = mqtt_start();
            if (!mqtt_started) { vTaskDelay(pdMS_TO_TICKS(2000)); continue; }
        }
#endif
        batches_tick();
#if PSP_DEVICE_TYPE == 1 && PSP_USE_MQTT
        publish_dust();
#elif PSP_DEVICE_TYPE == 2 && PSP_USE_MQTT && PSP_SEAL
        publish_sound_preview();
#endif
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

void net_start() {
    s_acks = xQueueCreate(8, sizeof(Ack));
    configASSERT(s_acks);
    s_next_batch = esp_random();  // a late ack from before a restart cannot delete new records
    xTaskCreatePinnedToCore(net_task, "net", 8192, nullptr, 2, nullptr, 0);
}
