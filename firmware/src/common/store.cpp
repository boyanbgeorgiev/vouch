// SPDX-License-Identifier: AGPL-3.0-or-later
// NVS (namespace `psp`, SPEC §7.4), the device identity, the counter reservation and signing.
#include <Preferences.h>
#include <esp_system.h>

#include "app.h"
#include "psp_counter.h"

Identity g_id;
static Preferences s_nvs;
static SemaphoreHandle_t s_lock;
static uint8_t s_sk[PSP_SECRET_KEY_LEN];  // seed ‖ pub, in RAM only while the device runs
static psp_counter s_ctr;
static bool s_ctr_ready = false;

static void load_key(const uint8_t seed[PSP_SEED_LEN]) {
    psp_key_from_seed(seed, s_sk, g_id.pub);
    for (int i = 0; i < PSP_DEVICE_ID_LEN; i++) sprintf(g_id.id_hex + 2 * i, "%02x", g_id.pub[i]);
    g_id.has_seed = true;
}

static void boot_counter() {
    psp_counter_boot(&s_ctr, s_nvs.getUInt("ctr_res", 0));
    s_nvs.putUInt("ctr_res", s_ctr.res);
    s_ctr_ready = true;
}

void store_begin() {
    s_lock = xSemaphoreCreateMutex();
    s_nvs.begin("psp", false);
    g_id.cal = s_nvs.getShort("cal", 0);
    uint8_t seed[PSP_SEED_LEN];
    if (s_nvs.getBytes("seed", seed, sizeof seed) == sizeof seed) {
        load_key(seed);
        boot_counter();
    }
    psp_wipe(seed, sizeof seed);
    if (g_id.has_seed && s_nvs.getBytes("cert", g_id.cert, PSP_CERT_LEN) == PSP_CERT_LEN) {
        psp_result r = psp_cert_check_own(g_id.cert, ROOT_PUB, g_id.pub, PSP_DEVICE_TYPE, g_id.cal);
        if (r == PSP_OK) {
            psp_cert_parse(g_id.cert, &g_id.cf);
            g_id.has_cert = true;
        } else {
            LOGW("store", "stored certificate rejected (%d): provisioning needed", (int)r);
        }
    }
}

bool store_keygen(bool force) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (g_id.has_seed && !force) {
        xSemaphoreGive(s_lock);
        return false;
    }
    uint8_t seed[PSP_SEED_LEN];
    esp_fill_random(seed, sizeof seed);  // true random: Wi-Fi is on since setup()
    s_nvs.putBytes("seed", seed, sizeof seed);
    s_nvs.remove("cert");
    s_nvs.putUInt("ctr_res", 0);  // KEYGEN FORCE: ctr_res = 0 (§7.4)
    g_id.has_cert = false;
    memset(g_id.cert, 0, sizeof g_id.cert);
    load_key(seed);
    psp_wipe(seed, sizeof seed);
    boot_counter();
    xSemaphoreGive(s_lock);
    LOGI("store", "new identity %s", g_id.id_hex);
    return true;
}

psp_result store_setcert(const uint8_t cert[PSP_CERT_LEN]) {
    psp_result r = psp_cert_check_own(cert, ROOT_PUB, g_id.pub, PSP_DEVICE_TYPE, g_id.cal);
    if (r != PSP_OK) return r;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_nvs.putBytes("cert", cert, PSP_CERT_LEN);
    memcpy(g_id.cert, cert, PSP_CERT_LEN);
    psp_cert_parse(g_id.cert, &g_id.cf);
    g_id.has_cert = true;
    xSemaphoreGive(s_lock);
    LOGI("store", "certificate stored: interval %u s, scale %u, flags 0x%04x", g_id.cf.interval_s,
         g_id.cf.time_scale, g_id.cf.flags);
    return PSP_OK;
}

void store_set_cal(int16_t cdb) {
    s_nvs.putShort("cal", cdb);
    g_id.cal = cdb;
}

void store_set_str(const char *key, const char *value) { s_nvs.putString(key, value); }

String store_get_str(const char *key, const char *fallback) {
    String v = s_nvs.isKey(key) ? s_nvs.getString(key, fallback) : String(fallback);
    return v.isEmpty() ? String(fallback) : v;
}

uint8_t store_get_u8(const char *key, uint8_t fallback) { return s_nvs.isKey(key) ? s_nvs.getUChar(key, fallback) : fallback; }
void store_set_u8(const char *key, uint8_t value) { s_nvs.putUChar(key, value); }
int16_t store_get_i16(const char *key, int16_t fallback) { return s_nvs.isKey(key) ? s_nvs.getShort(key, fallback) : fallback; }

uint32_t counter_last() { return s_ctr_ready && s_ctr.next > 0 ? s_ctr.next - 1 : 0; }

String server_url() { return store_get_str("url", PSP_DEFAULT_URL); }

bool sign_packet(psp_packet_fields &f, uint8_t out[PSP_PACKET_LEN]) {
    if (!g_id.has_cert || !time_valid()) return false;  // N-11: no signature without a certificate and time
    if (g_id.cf.interval_s == 0 || f.time % g_id.cf.interval_s != 0) return false;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (!g_id.has_cert) {  // KEYGEN FORCE in between
        xSemaphoreGive(s_lock);
        return false;
    }
    f.type = PSP_DEVICE_TYPE;
    memcpy(f.device_id, g_id.pub, PSP_DEVICE_ID_LEN);
    if (psp_counter_take(&s_ctr, &f.counter)) s_nvs.putUInt("ctr_res", s_ctr.res);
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
