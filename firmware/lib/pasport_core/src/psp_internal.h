// SPDX-License-Identifier: AGPL-3.0-or-later
// Internal helpers of pasport_core. Not part of the frozen API.
#pragma once

#include <stdint.h>
#include <string.h>

static inline void psp_store_u16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }

static inline void psp_store_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}

static inline uint16_t psp_load_u16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }

static inline uint32_t psp_load_u32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

// Packet and certificate offsets (SPEC §4.1, §4.2)
#define PSP_OFF_PKT_DEVICE_ID   2
#define PSP_OFF_PKT_COUNTER    10
#define PSP_OFF_PKT_TIME       14
#define PSP_OFF_PKT_VALUES     18
#define PSP_OFF_PKT_LINKED     34
#define PSP_OFF_CERT_FLAGS      2
#define PSP_OFF_CERT_PUB        4
#define PSP_OFF_CERT_SITE      36
#define PSP_OFF_CERT_ISSUED    44
#define PSP_OFF_CERT_INTERVAL  48
#define PSP_OFF_CERT_SCALE     50
#define PSP_OFF_CERT_CAL       52
#define PSP_OFF_CERT_KEY_ID    54
#define PSP_OFF_SIG            66  // same offset in D-01 and D-02

// Ed25519 over ctx(8) ‖ body(66), as in SPEC §4.3
int psp_ctx_check(const char ctx[8], const uint8_t body[66], const uint8_t sig[64], const uint8_t pub[32]);
