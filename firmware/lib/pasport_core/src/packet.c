// SPDX-License-Identifier: AGPL-3.0-or-later
// D-01 packet (SPEC §4.1) and K-02 psp_packet_verify (SPEC §5.3).
#include "pasport_core.h"
#include "psp_internal.h"

#include "monocypher.h"
#include "optional/monocypher-ed25519.h"

static const char CTX_PACKET[8] = {'P', 'A', 'S', 'P', 'O', 'R', 'T', '1'};

static uint32_t f32_bits(float v) {
    uint32_t u;
    memcpy(&u, &v, sizeof u);
    if ((u & 0x7f800000u) == 0x7f800000u && (u & 0x007fffffu)) u = 0x7fc00000u;  // any NaN -> canonical
    return u;
}

void psp_packet_build(const psp_packet_fields *f, uint8_t packet[PSP_PACKET_LEN]) {
    packet[0] = PSP_PACKET_VERSION;
    packet[1] = f->type;
    memcpy(packet + PSP_OFF_PKT_DEVICE_ID, f->device_id, PSP_DEVICE_ID_LEN);
    psp_store_u32(packet + PSP_OFF_PKT_COUNTER, f->counter);
    psp_store_u32(packet + PSP_OFF_PKT_TIME, f->time);
    for (int i = 0; i < 4; i++) psp_store_u32(packet + PSP_OFF_PKT_VALUES + 4 * i, f32_bits(f->values[i]));
    memcpy(packet + PSP_OFF_PKT_LINKED, f->linked_hash, PSP_HASH_LEN);
    memset(packet + PSP_OFF_SIG, 0, PSP_SIG_LEN);
}

void psp_packet_sign(uint8_t packet[PSP_PACKET_LEN], const uint8_t secret_key[PSP_SECRET_KEY_LEN]) {
    uint8_t msg[8 + PSP_BODY_LEN];
    memcpy(msg, CTX_PACKET, 8);
    memcpy(msg + 8, packet, PSP_BODY_LEN);
    crypto_ed25519_sign(packet + PSP_OFF_SIG, secret_key, msg, sizeof msg);
}

psp_result psp_packet_parse(const uint8_t packet[PSP_PACKET_LEN], psp_packet_fields *f) {
    if (packet[0] != PSP_PACKET_VERSION || (packet[1] != PSP_TYPE_STATION && packet[1] != PSP_TYPE_BADGE)) {
        return PSP_E01;
    }
    f->type = packet[1];
    memcpy(f->device_id, packet + PSP_OFF_PKT_DEVICE_ID, PSP_DEVICE_ID_LEN);
    f->counter = psp_load_u32(packet + PSP_OFF_PKT_COUNTER);
    f->time = psp_load_u32(packet + PSP_OFF_PKT_TIME);
    for (int i = 0; i < 4; i++) {
        uint32_t u = psp_load_u32(packet + PSP_OFF_PKT_VALUES + 4 * i);
        memcpy(&f->values[i], &u, sizeof u);
    }
    memcpy(f->linked_hash, packet + PSP_OFF_PKT_LINKED, PSP_HASH_LEN);
    return PSP_OK;
}

void psp_packet_hash(const uint8_t packet[PSP_PACKET_LEN], uint8_t out[PSP_HASH_LEN]) {
    psp_sha256(packet, PSP_PACKET_LEN, out);
}

psp_result psp_packet_verify(const uint8_t *packet, size_t len, const uint8_t *cert,
                             const uint8_t root_pub[PSP_PUB_LEN]) {
    // 1. shape
    if (len != PSP_PACKET_LEN || packet[0] != PSP_PACKET_VERSION ||
        (packet[1] != PSP_TYPE_STATION && packet[1] != PSP_TYPE_BADGE)) {
        return PSP_E01;
    }
    // 2. certificate
    if (cert == NULL) return PSP_E02;
    // 3. certificate checks in SPEC order: every E-03 check, then every E-04 check
    psp_result cert_result = psp_cert_verify(cert, root_pub);
    if (cert_result == PSP_E03) return PSP_E03;
    if (memcmp(cert + PSP_OFF_CERT_PUB, packet + PSP_OFF_PKT_DEVICE_ID, PSP_DEVICE_ID_LEN) != 0) return PSP_E03;
    if (cert_result == PSP_E04 || cert[1] != packet[1]) return PSP_E04;
    // 4. device signature
    if (psp_ctx_check(CTX_PACKET, packet, packet + PSP_OFF_SIG, cert + PSP_OFF_CERT_PUB) != 0) return PSP_E05;
    // 5. aligned interval start
    if (psp_load_u32(packet + PSP_OFF_PKT_TIME) % psp_load_u16(cert + PSP_OFF_CERT_INTERVAL) != 0) return PSP_E01;
    return PSP_OK;
}
