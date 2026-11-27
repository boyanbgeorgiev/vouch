// SPDX-License-Identifier: AGPL-3.0-or-later
// T-01 (native) and T-02 (ESP32): the crypto core against spec/vectors.json (via kat_vectors.h).
// Also the C half of T-07 (D-06 KAT), SHA-256 around block boundaries and the F-08 linked_hash window.
#include <string.h>
#include <unity.h>

#include "kat_vectors.h"
#include "pasport_core.h"
#include "psp_link.h"

void setUp(void) {}
void tearDown(void) {}

static psp_packet_fields fields(uint8_t type, const uint8_t pub[32], uint32_t counter, uint32_t time,
                                float v0, float v1, float v2, float v3) {
    psp_packet_fields f;
    memset(&f, 0, sizeof f);
    f.type = type;
    memcpy(f.device_id, pub, PSP_DEVICE_ID_LEN);
    f.counter = counter;
    f.time = time;
    f.values[0] = v0; f.values[1] = v1; f.values[2] = v2; f.values[3] = v3;
    return f;
}

static void sign_with(const uint8_t seed[32], uint8_t packet[PSP_PACKET_LEN]) {
    uint8_t sk[PSP_SECRET_KEY_LEN], pub[PSP_PUB_LEN];
    psp_key_from_seed(seed, sk, pub);
    psp_packet_sign(packet, sk);
    psp_wipe(sk, sizeof sk);
}

static void test_keys_from_seed(void) {
    uint8_t sk[PSP_SECRET_KEY_LEN], pub[PSP_PUB_LEN];
    psp_key_from_seed(KAT_ROOT_SEED, sk, pub);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_ROOT_PUB, pub, 32);
    psp_key_from_seed(KAT_STATION_SEED, sk, pub);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_STATION_PUB, pub, 32);
    psp_key_from_seed(KAT_BADGE_SEED, sk, pub);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_BADGE_PUB, pub, 32);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_BADGE_SEED, sk, 32);  // the seed argument is left untouched
}

static void test_sha256(void) {
    uint8_t out[32];
    for (size_t i = 0; i < sizeof KAT_SHA256_CASES / sizeof KAT_SHA256_CASES[0]; i++) {
        psp_sha256(KAT_P1, KAT_SHA256_CASES[i].len, out);
        TEST_ASSERT_EQUAL_HEX8_ARRAY_MESSAGE(KAT_SHA256_CASES[i].digest, out, 32, "sha256 prefix length");
    }
    psp_packet_hash(KAT_P1, out);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_SHA256_P1, out, 32);
    psp_packet_hash(KAT_B1, out);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_SHA256_B1, out, 32);
}

static void test_sign_p1_p2_b1(void) {
    uint8_t p[PSP_PACKET_LEN];
    psp_packet_fields f = fields(PSP_TYPE_STATION, KAT_STATION_PUB, 1, KAT_T0, 40.0f, 27.0f, 33.0f, 60.0f);
    psp_packet_build(&f, p);
    sign_with(KAT_STATION_SEED, p);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_P1, p, PSP_PACKET_LEN);

    f = fields(PSP_TYPE_STATION, KAT_STATION_PUB, 2, KAT_T0 + 10, 40.5f, 27.25f, 33.0f, 60.0f);
    psp_packet_build(&f, p);
    sign_with(KAT_STATION_SEED, p);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_P2, p, PSP_PACKET_LEN);

    f = fields(PSP_TYPE_BADGE, KAT_BADGE_PUB, 1, KAT_T0, 94.0f, 101.5f, 10.0f, 0.0f);
    psp_packet_hash(KAT_P1, f.linked_hash);
    psp_packet_build(&f, p);
    sign_with(KAT_BADGE_SEED, p);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_B1, p, PSP_PACKET_LEN);
}

static void test_parse_round_trip(void) {
    psp_packet_fields f;
    TEST_ASSERT_EQUAL(PSP_OK, psp_packet_parse(KAT_B1, &f));
    TEST_ASSERT_EQUAL_UINT8(PSP_TYPE_BADGE, f.type);
    TEST_ASSERT_EQUAL_UINT32(1, f.counter);
    TEST_ASSERT_EQUAL_UINT32(KAT_T0, f.time);
    TEST_ASSERT_EQUAL_FLOAT(94.0f, f.values[0]);
    TEST_ASSERT_EQUAL_FLOAT(101.5f, f.values[1]);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_SHA256_P1, f.linked_hash, 32);
}

static void test_nan_is_canonical(void) {
    uint8_t p[PSP_PACKET_LEN];
    float nan_value;
    uint32_t odd_nan = 0xffc00001u;  // negative NaN with payload
    memcpy(&nan_value, &odd_nan, sizeof nan_value);
    psp_packet_fields f = fields(PSP_TYPE_STATION, KAT_STATION_PUB, 3, KAT_T0, nan_value, 27.0f, 33.0f, 60.0f);
    psp_packet_build(&f, p);
    const uint8_t canonical[4] = {0x00, 0x00, 0xc0, 0x7f};
    TEST_ASSERT_EQUAL_HEX8_ARRAY(canonical, p + 18, 4);
}

static void test_verify_cases(void) {
    for (size_t i = 0; i < sizeof KAT_VERIFY_CASES / sizeof KAT_VERIFY_CASES[0]; i++) {
        const kat_verify_case *c = &KAT_VERIFY_CASES[i];
        psp_result got = psp_packet_verify(c->packet, c->len, c->has_cert ? c->cert : NULL, KAT_ROOT_PUB);
        TEST_ASSERT_EQUAL_INT_MESSAGE(c->expect, got, c->name);
    }
}

static void test_tampered_b1_rejected(void) {
    TEST_ASSERT_EQUAL(PSP_OK, psp_packet_verify(KAT_B1, PSP_PACKET_LEN, KAT_BADGE_CERT, KAT_ROOT_PUB));
    TEST_ASSERT_EQUAL(PSP_E05, psp_packet_verify(KAT_B1_TAMPERED, PSP_PACKET_LEN, KAT_BADGE_CERT, KAT_ROOT_PUB));
}

static void test_certs(void) {
    psp_cert_fields f;
    TEST_ASSERT_EQUAL(PSP_OK, psp_cert_verify(KAT_STATION_CERT, KAT_ROOT_PUB));
    TEST_ASSERT_EQUAL(PSP_OK, psp_cert_verify(KAT_BADGE_CERT, KAT_ROOT_PUB));
    TEST_ASSERT_EQUAL(PSP_E03, psp_cert_verify(KAT_STATION_CERT, KAT_STATION_PUB));  // another root
    TEST_ASSERT_EQUAL(PSP_OK, psp_cert_parse(KAT_BADGE_CERT, &f));
    TEST_ASSERT_EQUAL_INT16(12000, f.cal_offset_cdb);
    TEST_ASSERT_EQUAL_UINT16(10, f.interval_s);
    TEST_ASSERT_EQUAL_UINT16(60, f.time_scale);
    TEST_ASSERT_EQUAL_UINT32(KAT_ISSUED_AT, f.issued_at);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_ROOT_KEY_ID, f.root_key_id, 8);
    TEST_ASSERT_EQUAL(PSP_OK, psp_cert_parse(KAT_STATION_CERT, &f));
    TEST_ASSERT_EQUAL_MEMORY("BURGAS01", f.site_code, 8);
}

static void test_setcert_checks(void) {
    TEST_ASSERT_EQUAL(PSP_OK, psp_cert_check_own(KAT_BADGE_CERT, KAT_ROOT_PUB, KAT_BADGE_PUB, PSP_TYPE_BADGE, 12000));
    TEST_ASSERT_EQUAL(PSP_ERR_CAL_MISMATCH,
                      psp_cert_check_own(KAT_BADGE_CERT, KAT_ROOT_PUB, KAT_BADGE_PUB, PSP_TYPE_BADGE, 0));
    TEST_ASSERT_EQUAL(PSP_E03, psp_cert_check_own(KAT_BADGE_CERT, KAT_ROOT_PUB, KAT_STATION_PUB, PSP_TYPE_BADGE, 12000));
    TEST_ASSERT_EQUAL(PSP_E04, psp_cert_check_own(KAT_BADGE_CERT, KAT_ROOT_PUB, KAT_BADGE_PUB, PSP_TYPE_STATION, 12000));
    TEST_ASSERT_EQUAL(PSP_OK, psp_cert_check_own(KAT_STATION_CERT, KAT_ROOT_PUB, KAT_STATION_PUB, PSP_TYPE_STATION, 0));
}

static void test_seal_b1(void) {
    uint8_t envelope[PSP_ENVELOPE_LEN];
    psp_seal(KAT_B1, KAT_D06_WALLET_PUB, KAT_D06_EPH_SK, KAT_D06_NONCE, envelope);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_D06_ENVELOPE, envelope, PSP_ENVELOPE_LEN);
}

// F-08: B1 is linked to P1 (same interval), so the link of P1 for B1's time is B1's linked_hash.
static void test_link_b1_to_p1(void) {
    psp_packet_fields b1;
    uint8_t out[PSP_HASH_LEN];
    TEST_ASSERT_EQUAL(PSP_OK, psp_packet_parse(KAT_B1, &b1));
    TEST_ASSERT_EQUAL(1, psp_link_hash(KAT_P1, b1.time, 10, out));
    TEST_ASSERT_EQUAL_HEX8_ARRAY(b1.linked_hash, out, PSP_HASH_LEN);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(KAT_SHA256_P1, out, PSP_HASH_LEN);
}

// The window [t − 3 · interval_s, t]; anything else is 32 zero bytes.
static void test_link_window(void) {
    const uint32_t t = 1795860000;
    const uint8_t zeros[PSP_HASH_LEN] = {0};
    uint8_t station[PSP_PACKET_LEN], out[PSP_HASH_LEN];
    psp_packet_fields f = fields(PSP_TYPE_STATION, KAT_STATION_PUB, 7, t, 30.0f, 25.0f, 28.0f, 50.0f);
    psp_packet_build(&f, station);
    TEST_ASSERT_EQUAL(1, psp_link_hash(station, t, 10, out));       // same interval
    TEST_ASSERT_EQUAL(1, psp_link_hash(station, t + 30, 10, out));  // 3 intervals later: still linked
    TEST_ASSERT_EQUAL(0, psp_link_hash(station, t + 40, 10, out));  // too old
    TEST_ASSERT_EQUAL_HEX8_ARRAY(zeros, out, PSP_HASH_LEN);
    TEST_ASSERT_EQUAL(1, psp_link_hash(station, t + 180, 60, out)); // real mode, 3 × 60 s
    TEST_ASSERT_EQUAL(0, psp_link_hash(station, t - 10, 10, out));  // newer than the badge interval
    TEST_ASSERT_EQUAL(0, psp_link_hash(KAT_B1, t, 10, out));        // a badge packet is not a station packet
    TEST_ASSERT_EQUAL_HEX8_ARRAY(zeros, out, PSP_HASH_LEN);
    TEST_ASSERT_EQUAL(0, psp_link_hash(NULL, t, 10, out));
    station[0] = 2;                                                 // wrong version
    TEST_ASSERT_EQUAL(0, psp_link_hash(station, t, 10, out));
}

static int run_all(void) {
    UNITY_BEGIN();
    RUN_TEST(test_keys_from_seed);
    RUN_TEST(test_sha256);
    RUN_TEST(test_sign_p1_p2_b1);
    RUN_TEST(test_parse_round_trip);
    RUN_TEST(test_nan_is_canonical);
    RUN_TEST(test_verify_cases);
    RUN_TEST(test_tampered_b1_rejected);
    RUN_TEST(test_certs);
    RUN_TEST(test_setcert_checks);
    RUN_TEST(test_seal_b1);
    RUN_TEST(test_link_b1_to_p1);
    RUN_TEST(test_link_window);
    return UNITY_END();
}

#ifdef ARDUINO
#include <Arduino.h>
void setup() {
    delay(2000);  // let the serial monitor attach
    run_all();
}
void loop() {}
#else
int main(void) { return run_all(); }
#endif
