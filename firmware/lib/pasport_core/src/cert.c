// SPDX-License-Identifier: AGPL-3.0-or-later
// D-02 device certificate (SPEC §4.2): reading and checking against the embedded root.
#include "pasport_core.h"
#include "psp_internal.h"

static const char CTX_CERT[8] = {'P', 'S', 'P', 'R', 'T', 'C', 'R', 'T'};

psp_result psp_cert_parse(const uint8_t cert[PSP_CERT_LEN], psp_cert_fields *f) {
    if (cert[0] != PSP_CERT_VERSION) return PSP_E03;
    f->device_type = cert[1];
    f->flags = psp_load_u16(cert + PSP_OFF_CERT_FLAGS);
    memcpy(f->device_pub, cert + PSP_OFF_CERT_PUB, PSP_PUB_LEN);
    memcpy(f->site_code, cert + PSP_OFF_CERT_SITE, PSP_SITE_CODE_LEN);
    f->issued_at = psp_load_u32(cert + PSP_OFF_CERT_ISSUED);
    f->interval_s = psp_load_u16(cert + PSP_OFF_CERT_INTERVAL);
    f->time_scale = psp_load_u16(cert + PSP_OFF_CERT_SCALE);
    f->cal_offset_cdb = (int16_t)psp_load_u16(cert + PSP_OFF_CERT_CAL);
    memcpy(f->root_key_id, cert + PSP_OFF_CERT_KEY_ID, PSP_KEY_ID_LEN);
    return PSP_OK;
}

psp_result psp_cert_verify(const uint8_t cert[PSP_CERT_LEN], const uint8_t root_pub[PSP_PUB_LEN]) {
    // TODO(SPEC): K-02 does not check reserved flag bits, OUTDOOR on a badge or UNCALIBRATED on a station.
    if (cert[0] != PSP_CERT_VERSION) return PSP_E03;
    uint8_t root_hash[PSP_HASH_LEN];
    psp_sha256(root_pub, PSP_PUB_LEN, root_hash);
    if (memcmp(root_hash, cert + PSP_OFF_CERT_KEY_ID, PSP_KEY_ID_LEN) != 0) return PSP_E03;
    if (psp_ctx_check(CTX_CERT, cert, cert + PSP_OFF_SIG, root_pub) != 0) return PSP_E03;

    uint16_t demo = psp_load_u16(cert + PSP_OFF_CERT_FLAGS) & PSP_FLAG_DEMO;
    uint16_t interval = psp_load_u16(cert + PSP_OFF_CERT_INTERVAL);
    uint16_t scale = psp_load_u16(cert + PSP_OFF_CERT_SCALE);
    int real = !demo && scale == 1 && interval == 60;
    int demo_ok = demo && scale == 60 && interval == 10;
    if (!real && !demo_ok) return PSP_E04;
    return PSP_OK;
}

psp_result psp_cert_check_own(const uint8_t cert[PSP_CERT_LEN], const uint8_t root_pub[PSP_PUB_LEN],
                              const uint8_t own_pub[PSP_PUB_LEN], uint8_t own_type, int16_t nvs_cal) {
    psp_result r = psp_cert_verify(cert, root_pub);
    if (r == PSP_E03) return PSP_E03;
    if (memcmp(cert + PSP_OFF_CERT_PUB, own_pub, PSP_PUB_LEN) != 0) return PSP_E03;
    if (r == PSP_E04 || cert[1] != own_type) return PSP_E04;
    if ((int16_t)psp_load_u16(cert + PSP_OFF_CERT_CAL) != nvs_cal) return PSP_ERR_CAL_MISMATCH;
    return PSP_OK;
}
