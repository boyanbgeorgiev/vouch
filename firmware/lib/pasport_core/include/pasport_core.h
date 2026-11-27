// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pasport_core: the C API of the device crypto core (SPEC §4.1–4.3, §4.6, §5.2–5.3, §7.1).
//
// FROZEN at H+3 (2026-11-27 21:00, docs/decisions.md D-05). The device application builds, signs and
// checks packets and certificates ONLY through these functions; it never assembles D-01 or D-02 bytes
// by hand. A change to this header needs Boyan, a spec version bump and new vectors.
//
// Pure C99, no Arduino, no heap. Little-endian wire format regardless of the host.
// Secrets passed in (seed, secret_key, eph_sk) are never stored or printed by the core.
#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// ---- sizes and constants ------------------------------------------------------------------------

#define PSP_PACKET_LEN     130  // D-01
#define PSP_BODY_LEN        66  // signed part of D-01 and D-02: bytes 0..65
#define PSP_CERT_LEN       130  // D-02
#define PSP_ENVELOPE_LEN   214  // D-06
#define PSP_SEED_LEN        32
#define PSP_SECRET_KEY_LEN  64  // Monocypher Ed25519 secret key: seed ‖ public key
#define PSP_PUB_LEN         32
#define PSP_SIG_LEN         64
#define PSP_DEVICE_ID_LEN    8  // first 8 bytes of the device public key
#define PSP_HASH_LEN        32  // SHA-256
#define PSP_KEY_ID_LEN       8  // first 8 bytes of SHA-256(root public key)
#define PSP_SITE_CODE_LEN    8  // ASCII, zero padded, not NUL terminated when 8 characters long

#define PSP_PACKET_VERSION 1
#define PSP_CERT_VERSION   1
#define PSP_TYPE_STATION   1
#define PSP_TYPE_BADGE     2

#define PSP_FLAG_DEMO         0x0001u
#define PSP_FLAG_OUTDOOR      0x0002u  // station only
#define PSP_FLAG_UNCALIBRATED 0x0004u  // badge only

// Result of every check. PSP_E01..PSP_E05 are the reason codes E-01..E-05 of SPEC §5.8.
typedef enum {
    PSP_OK = 0,
    PSP_E01 = 1,              // damaged record: length, version, type or unaligned time
    PSP_E02 = 2,              // unknown device: no certificate (cert == NULL)
    PSP_E03 = 3,              // certificate not issued by the embedded root, or of another device
    PSP_E04 = 4,              // invalid certificate: type or DEMO timing combination
    PSP_E05 = 5,              // packet signature is not valid
    PSP_ERR_CAL_MISMATCH = 100  // SETCERT only: cert cal_offset_cdb differs from the one in NVS
} psp_result;

// ---- keys -------------------------------------------------------------------------------------------

// Derives the Ed25519 key pair from a 32-byte seed (the NVS `seed`). The seed itself is not modified.
// secret_key (64 bytes) is what psp_packet_sign needs; wipe it with psp_wipe when done.
void psp_key_from_seed(const uint8_t seed[PSP_SEED_LEN],
                       uint8_t secret_key[PSP_SECRET_KEY_LEN],
                       uint8_t pub[PSP_PUB_LEN]);

// Overwrites secrets in memory (crypto_wipe).
void psp_wipe(void *secret, size_t size);

// ---- SHA-256 ----------------------------------------------------------------------------------------

// mbedTLS on ESP32, a portable implementation in `native`.
void psp_sha256(const uint8_t *data, size_t len, uint8_t out[PSP_HASH_LEN]);

// ---- D-01 packet ------------------------------------------------------------------------------------

typedef struct {
    uint8_t  type;                            // PSP_TYPE_STATION or PSP_TYPE_BADGE
    uint8_t  device_id[PSP_DEVICE_ID_LEN];
    uint32_t counter;                         // from the NVS block reservation (SPEC §7.4)
    uint32_t time;                            // start of the interval, time % interval_s == 0
    float    values[4];                       // station: Tg, Tnwb, Ta, RH; badge: LAeq, LAFmax, valid_s, sat_frac
                                              // a missing value is NAN; it is written as 0x7fc00000
    uint8_t  linked_hash[PSP_HASH_LEN];       // station: zeros; badge: psp_packet_hash of a station packet or zeros
} psp_packet_fields;

// Writes bytes 0..65 of the packet from the fields and zeroes the signature bytes 66..129.
void psp_packet_build(const psp_packet_fields *fields, uint8_t packet[PSP_PACKET_LEN]);

// Signs "PASPORT1" ‖ packet[0..66) and writes the signature into packet[66..130).
void psp_packet_sign(uint8_t packet[PSP_PACKET_LEN], const uint8_t secret_key[PSP_SECRET_KEY_LEN]);

// Reads the fields back. Returns PSP_E01 if version or type is wrong, else PSP_OK.
psp_result psp_packet_parse(const uint8_t packet[PSP_PACKET_LEN], psp_packet_fields *fields);

// SHA-256 of the whole 130-byte packet (the badge's linked_hash of a station packet).
void psp_packet_hash(const uint8_t packet[PSP_PACKET_LEN], uint8_t out[PSP_HASH_LEN]);

// K-02 (SPEC §5.3) for a packet of `len` bytes against its certificate (NULL if unknown).
// Returns exactly one of PSP_OK, PSP_E01..PSP_E05, checked in SPEC order.
psp_result psp_packet_verify(const uint8_t *packet, size_t len,
                             const uint8_t *cert,  // PSP_CERT_LEN bytes or NULL
                             const uint8_t root_pub[PSP_PUB_LEN]);

// ---- D-02 certificate -------------------------------------------------------------------------------

typedef struct {
    uint8_t  device_type;
    uint16_t flags;
    uint8_t  device_pub[PSP_PUB_LEN];
    char     site_code[PSP_SITE_CODE_LEN];    // zero padded; not NUL terminated if 8 characters
    uint32_t issued_at;
    uint16_t interval_s;                      // 60 real, 10 demo
    uint16_t time_scale;                      // 1 real, 60 demo
    int16_t  cal_offset_cdb;                  // badge: hundredths of a dB; station: 0
    uint8_t  root_key_id[PSP_KEY_ID_LEN];
} psp_cert_fields;

// Reads the fields. Returns PSP_E03 if the version is wrong, else PSP_OK. Does not check the signature.
psp_result psp_cert_parse(const uint8_t cert[PSP_CERT_LEN], psp_cert_fields *fields);

// The certificate checks of K-02 that need no packet: PSP_E03 (version, root_key_id, root signature),
// then PSP_E04 (DEMO / time_scale / interval_s combination), else PSP_OK.
psp_result psp_cert_verify(const uint8_t cert[PSP_CERT_LEN], const uint8_t root_pub[PSP_PUB_LEN]);

// The SETCERT checks of SPEC §5.2: psp_cert_verify, then device_pub == own_pub (PSP_E03),
// device_type == own_type (PSP_E04), cal_offset_cdb == nvs_cal (PSP_ERR_CAL_MISMATCH).
psp_result psp_cert_check_own(const uint8_t cert[PSP_CERT_LEN], const uint8_t root_pub[PSP_PUB_LEN],
                              const uint8_t own_pub[PSP_PUB_LEN], uint8_t own_type, int16_t nvs_cal);

// ---- D-06 sealed envelope (SHOULD, F-09) ------------------------------------------------------------

// Seals a signed packet for the paired wallet: "PSE1" ‖ device_id ‖ eph_pub ‖ nonce ‖
// XChaCha20-Poly1305(key, nonce, aad = bytes 0..11, packet) with
// key = BLAKE2b-256(X25519(eph_sk, wallet_pub) ‖ eph_pub ‖ wallet_pub).
// eph_sk (32) and nonce (24) must be fresh random bytes for every packet (esp_fill_random).
void psp_seal(const uint8_t packet[PSP_PACKET_LEN], const uint8_t wallet_pub[PSP_PUB_LEN],
              const uint8_t eph_sk[32], const uint8_t nonce[24], uint8_t envelope[PSP_ENVELOPE_LEN]);

#ifdef __cplusplus
}
#endif
