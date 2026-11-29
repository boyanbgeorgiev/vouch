// SPDX-License-Identifier: AGPL-3.0-or-later
// The device application shared by station and badge (SPEC §7.2–7.7, spec/mqtt.md). One header for src/common;
// each device implements the hooks at the bottom.
#pragma once

#include <Arduino.h>

#include "config.h"
#include "pasport_core.h"

// ---- states (§7.2) ---------------------------------------------------------------------------------------
enum AppState : uint8_t { ST_BOOT, ST_PROVISION, ST_WIFI, ST_TIME, ST_RUN };
extern volatile AppState g_state;
const char *state_name(AppState s);

// ---- log (§7.7): "[unix] LEVEL module: message". Never seeds, passwords, claim codes or audio. -------------
void plog(const char *level, const char *module, const char *fmt, ...) __attribute__((format(printf, 3, 4)));
#define LOGI(mod, ...) plog("INFO", mod, __VA_ARGS__)
#define LOGW(mod, ...) plog("WARN", mod, __VA_ARGS__)
#define LOGE(mod, ...) plog("ERROR", mod, __VA_ARGS__)
void serial_reply(const char *fmt, ...) __attribute__((format(printf, 1, 2)));  // the OK/ERR answer line
bool parse_hex(const String &s, uint8_t *out, size_t len);  // exactly 2·len hex characters

// ---- identity and NVS (§7.4) -------------------------------------------------------------------------------
struct Identity {
    bool has_seed = false;
    bool has_cert = false;  // a certificate that passes psp_cert_check_own
    uint8_t pub[PSP_PUB_LEN] = {0};
    char id_hex[17] = {0};
    uint8_t cert[PSP_CERT_LEN] = {0};
    psp_cert_fields cf = {};
    int16_t cal = 0;  // cal_offset_cdb (badge)
};
extern Identity g_id;

void store_begin();                 // reads NVS, checks the stored certificate, boots the counter
bool store_keygen(bool force);      // false: a key exists and force is not set
bool store_healthy();
bool store_setcert(const uint8_t cert[PSP_CERT_LEN], psp_result &validation);
bool store_set_cal(int16_t cdb);
bool store_set_str(const char *key, const char *value);  // url, ssid, pass; includes empty strings
String store_get_str(const char *key, const char *fallback);
uint8_t store_get_u8(const char *key, uint8_t fallback);
bool store_set_u8(const char *key, uint8_t value);
int16_t store_get_i16(const char *key, int16_t fallback);
uint32_t counter_last();            // the last counter handed out (0 if none)
String server_url();

// Builds and signs a packet with the next counter. Refuses (returns false) without a certificate, without
// synced time (N-11) or when `fields.time` is not aligned to interval_s.
bool sign_packet(psp_packet_fields &fields, uint8_t out[PSP_PACKET_LEN]);

#if PSP_DEVICE_TYPE == 2 && PSP_USE_MQTT && PSP_SEAL
bool sign_sound_preview(uint32_t second, float dbfs, bool clipped, uint8_t out[PSP_PACKET_LEN]);
bool badge_sound_envelope(uint8_t out[PSP_ENVELOPE_LEN]);
#endif

// ---- packet queue (§7.3): a ring of 256 records; on overflow the oldest is lost and counted ----------------
#define PSP_QUEUE_LEN 256
#define PSP_BATCH_MAX 32  // records per batch (spec/mqtt.md §2)
void q_init();
void q_push(const uint8_t p[PSP_PACKET_LEN]);
size_t q_snapshot(uint8_t *out, size_t max_records, uint64_t *through);
void q_ack(uint64_t through);  // removes only records covered by this snapshot, atomically
void q_clear();                // preserves sequence tokens across identity changes
size_t q_count();

// ---- time (§7.2, §7.5) -----------------------------------------------------------------------------------
bool time_valid();               // unix > 1767225600 (2026-01-01)
uint32_t now_unix();
uint32_t time_generation();      // changes on the first sync and on every jump > 2 s: open intervals are dropped

// ---- network (§7.2, §7.6, spec/mqtt.md) ----------------------------------------------------------------
void net_start();                // the state machine task on core 0: WIFI → TIME → RUN, then batches
bool net_wifi_up();
bool net_link_up();              // MQTT connected and subscribed (or HTTPS mode with Wi-Fi)
void net_mqtt_diag();            // serial status and the last error reported by esp-mqtt
uint32_t net_sent_records();     // records the server has answered for (for the badge LED blink)
int net_get_bin(const String &path, uint8_t *out, size_t len);  // HTTPS GET of exactly len bytes: HTTP status, -1, or -2 for another length
int net_get(const String &path, String *body);                  // HTTPS GET: HTTP status or -1

// ---- device hooks -------------------------------------------------------------------------------------
void device_setup();                                       // pins, sensors, device tasks
bool device_command(const String &cmd, const String &args);  // device-only serial commands; true if handled
bool device_sensor_error();                                // for the indication (§3.8)
void device_indicate(uint32_t ms);                         // called every 50 ms by the indication task
const char *device_topic_branch();                          // "site/stations" or "relay/badges"
const char *device_http_path();                             // POST path for the HTTPS fallback
// What goes on the wire for n queued packets: the packets themselves, or (badge, F-09) n sealed envelopes.
// nullptr holds them in the queue (a badge without a paired wallet sends nothing, SPEC §4.6).
const uint8_t *device_wire(const uint8_t *packets, size_t n, size_t *len);
