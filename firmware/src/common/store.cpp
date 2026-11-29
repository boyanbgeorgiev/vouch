// SPDX-License-Identifier: AGPL-3.0-or-later
// NVS writes are checked before publishing RAM state or signing a reserved counter.
#include <Preferences.h>
#include <esp_system.h>
#include <nvs.h>
#include "app.h"
#include "psp_counter.h"

Identity g_id;
static Preferences s_nvs;
static SemaphoreHandle_t s_lock;
static uint8_t s_sk[PSP_SECRET_KEY_LEN];
static psp_counter s_ctr;
static bool s_ctr_ready = false;
static volatile bool s_ok = false;

static bool storage_error() {
    s_ok = false;
    g_id.has_cert = false;
    g_state = ST_PROVISION;
    LOGE("store", "NVS/counter failure: signing disabled; check storage and reboot");
    return false;
}
bool store_healthy() { return s_ok; }
static int persist_counter(uint32_t res, void *) { return s_nvs.putUInt("ctr_res", res) == sizeof res; }
static bool boot_counter(uint32_t stored) {
    s_ctr_ready = psp_counter_boot_persist(&s_ctr, stored, persist_counter, nullptr);
    return s_ctr_ready || storage_error();
}
static void load_key(const uint8_t seed[PSP_SEED_LEN]) {
    psp_key_from_seed(seed, s_sk, g_id.pub);
    for (int i = 0; i < PSP_DEVICE_ID_LEN; i++) sprintf(g_id.id_hex + 2 * i, "%02x", g_id.pub[i]);
    g_id.has_seed = true;
}
void store_begin() {
    s_lock = xSemaphoreCreateMutex();
    configASSERT(s_lock);
    if (!s_nvs.begin("psp", false)) { storage_error(); return; }
    s_ok = true;
    g_id.cal = s_nvs.getShort("cal", 0);
    uint8_t seed[PSP_SEED_LEN];
    if (s_nvs.getBytes("seed", seed, sizeof seed) == sizeof seed) {
        load_key(seed);
        // A provisioned identity must not silently restart at counter 1 after a missing/corrupt key.
        uint32_t stored = s_nvs.getUInt("ctr_res", UINT32_MAX);
        if (stored == UINT32_MAX && s_nvs.isKey("cert")) storage_error();
        else boot_counter(stored == UINT32_MAX ? 0 : stored);
    }
    psp_wipe(seed, sizeof seed);
    if (s_ok && g_id.has_seed && s_nvs.getBytes("cert", g_id.cert, PSP_CERT_LEN) == PSP_CERT_LEN) {
        psp_result r = psp_cert_check_own(g_id.cert, ROOT_PUB, g_id.pub, PSP_DEVICE_TYPE, g_id.cal);
        if (r == PSP_OK) {
            psp_cert_parse(g_id.cert, &g_id.cf);
            g_id.has_cert = true;
        } else LOGW("store", "stored certificate rejected (%d): provisioning needed", (int)r);
    }
}
bool store_keygen(bool force) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (!s_ok || (g_id.has_seed && !force)) { xSemaphoreGive(s_lock); return false; }
    // Invalidate the old certificate BEFORE resetting a counter or replacing its key.
    g_id.has_cert = false;
    g_state = ST_PROVISION;
    bool ok = !s_nvs.isKey("cert") || s_nvs.remove("cert");
    uint8_t seed[PSP_SEED_LEN];
    esp_fill_random(seed, sizeof seed);
    if (ok) ok = s_nvs.putBytes("seed", seed, sizeof seed) == sizeof seed;
    if (ok) ok = boot_counter(0);
    if (ok) {
        load_key(seed);
        memset(g_id.cert, 0, sizeof g_id.cert);
        q_clear();
    } else storage_error();
    psp_wipe(seed, sizeof seed);
    xSemaphoreGive(s_lock);
    if (ok) LOGI("store", "new identity %s", g_id.id_hex);
    return ok;
}
bool store_setcert(const uint8_t cert[PSP_CERT_LEN], psp_result &validation) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    validation = psp_cert_check_own(cert, ROOT_PUB, g_id.pub, PSP_DEVICE_TYPE, g_id.cal);
    bool ok = s_ok && validation == PSP_OK;
    if (ok && s_nvs.putBytes("cert", cert, PSP_CERT_LEN) != PSP_CERT_LEN) ok = storage_error();
    if (ok) {
        memcpy(g_id.cert, cert, PSP_CERT_LEN);
        psp_cert_parse(g_id.cert, &g_id.cf);
        g_id.has_cert = true;
    }
    xSemaphoreGive(s_lock);
    if (ok) LOGI("store", "certificate stored: interval %u s, scale %u", g_id.cf.interval_s, g_id.cf.time_scale);
    return ok;
}
bool store_set_cal(int16_t cdb) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool ok = s_ok;
    if (ok && s_nvs.putShort("cal", cdb) != sizeof cdb) ok = storage_error();
    if (ok) {
        g_id.cal = cdb;
        if (g_id.has_cert && g_id.cf.cal_offset_cdb != cdb) { g_id.has_cert = false; g_state = ST_PROVISION; }
    }
    xSemaphoreGive(s_lock);
    return ok;
}
bool store_set_str(const char *key, const char *value) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool ok = s_ok;
    nvs_handle_t handle;
    // Preferences::putString returns 0 for BOTH successful empty writes and errors. Use checked NVS calls.
    if (ok) {
        esp_err_t r = nvs_open("psp", NVS_READWRITE, &handle);
        if (r == ESP_OK) {
            r = nvs_set_str(handle, key, value);
            if (r == ESP_OK) r = nvs_commit(handle);
            nvs_close(handle);
        }
        if (r != ESP_OK) ok = storage_error();
    }
    xSemaphoreGive(s_lock);
    return ok;
}
String store_get_str(const char *key, const char *fallback) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    String v = s_nvs.isKey(key) ? s_nvs.getString(key, fallback) : String(fallback);
    xSemaphoreGive(s_lock);
    return v; // An explicitly empty station/pass/wallet is not a request to restore a compiled default.
}
uint8_t store_get_u8(const char *key, uint8_t fallback) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    uint8_t v = s_nvs.getUChar(key, fallback);
    xSemaphoreGive(s_lock);
    return v;
}
bool store_set_u8(const char *key, uint8_t value) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool ok = s_ok;
    if (ok && s_nvs.putUChar(key, value) != sizeof value) ok = storage_error();
    xSemaphoreGive(s_lock);
    return ok;
}
int16_t store_get_i16(const char *key, int16_t fallback) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    int16_t v = s_nvs.getShort(key, fallback);
    xSemaphoreGive(s_lock);
    return v;
}
uint32_t counter_last() {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    uint32_t v = s_ctr_ready && s_ctr.next > 0 ? s_ctr.next - 1 : 0;
    xSemaphoreGive(s_lock);
    return v;
}
String server_url() {
    String url = store_get_str("url", PSP_DEFAULT_URL);
    return url.startsWith("https://") ? url : String(PSP_DEFAULT_URL);
}
bool sign_packet(psp_packet_fields &f, uint8_t out[PSP_PACKET_LEN]) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (!s_ok || !s_ctr_ready || !g_id.has_cert || !time_valid() || !g_id.cf.interval_s || f.time % g_id.cf.interval_s) {
        xSemaphoreGive(s_lock);
        return false;
    }
    if (!psp_counter_take_persist(&s_ctr, &f.counter, persist_counter, nullptr)) {
        storage_error();
        xSemaphoreGive(s_lock);
        return false;
    }
    f.type = PSP_DEVICE_TYPE;
    memcpy(f.device_id, g_id.pub, PSP_DEVICE_ID_LEN);
    psp_packet_build(&f, out);
    psp_packet_sign(out, s_sk);
    xSemaphoreGive(s_lock);
#ifdef PSP_DEBUG
    char hex[2 * PSP_PACKET_LEN + 1];
    for (int i = 0; i < PSP_PACKET_LEN; i++) sprintf(hex + 2 * i, "%02x", out[i]);
    LOGI("packet", "%s", hex);
#endif
    return true;
}

#if PSP_DEVICE_TYPE == 2 && PSP_USE_MQTT && PSP_SEAL
// A private live display frame. Type 0x82 is deliberately outside the signed exposure packet types.
// It uses the existing serializer and signer, and consumes no exposure counter or flash writes.
bool sign_sound_preview(uint32_t second, float dbfs, bool clipped, uint8_t out[PSP_PACKET_LEN]) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    constexpr uint16_t flags = PSP_FLAG_DEMO | PSP_FLAG_UNCALIBRATED;
    uint32_t now = now_unix();
    bool ok = s_ok && g_id.has_cert && (g_id.cf.flags & flags) == flags && time_valid() &&
              second >= g_id.cf.issued_at && second <= now && now - second <= 3 && isfinite(dbfs);
    if (ok) {
        psp_packet_fields fields = {};
        fields.type = 0x82;
        fields.time = second;
        memcpy(fields.device_id, g_id.pub, PSP_DEVICE_ID_LEN);
        fields.values[0] = dbfs;
        fields.values[1] = PSP_SOUND_PHONE_PROFILE;
        fields.values[2] = clipped ? 1.0f : 0.0f;
        fields.values[3] = NAN;
        psp_packet_build(&fields, out);
        psp_packet_sign(out, s_sk);
    }
    xSemaphoreGive(s_lock);
    return ok;
}
#endif
