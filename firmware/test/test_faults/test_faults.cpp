// SPDX-License-Identifier: AGPL-3.0-or-later
#include <unity.h>
#include <math.h>
#include <string.h>
#include "psp_queue.h"
#include "psp_noise.h"
#include "psp_counter.h"
void setUp() {}
void tearDown() {}
static psp_queue queue;
static uint8_t batch[32 * PSP_PACKET_LEN];
static void enqueue(uint32_t id) {
    uint8_t p[PSP_PACKET_LEN] = {};
    memcpy(p, &id, sizeof id);
    psp_queue_push(&queue, p);
}
static uint32_t first() {
    uint64_t token;
    uint32_t id = 0;
    if (psp_queue_snapshot(&queue, batch, 1, &token)) memcpy(&id, batch, sizeof id);
    return id;
}
static void test_overflow_during_publish() {
    psp_queue_init(&queue);
    for (uint32_t id = 1; id <= 256; id++) enqueue(id);
    uint64_t token;
    TEST_ASSERT_EQUAL(32, psp_queue_snapshot(&queue, batch, 32, &token));
    enqueue(257); // Overflow happens after the batch was copied, before its ACK.
    psp_queue_ack(&queue, token);
    TEST_ASSERT_EQUAL(33, first());
    TEST_ASSERT_EQUAL(225, queue.count);
    TEST_ASSERT_EQUAL(1, queue.dropped);
    psp_queue_ack(&queue, token); // Duplicate ACK cannot delete the next batch.
    TEST_ASSERT_EQUAL(33, first());
}
static void test_entire_inflight_batch_overwritten() {
    psp_queue_init(&queue);
    for (uint32_t id = 1; id <= 256; id++) enqueue(id);
    uint64_t token;
    psp_queue_snapshot(&queue, batch, 32, &token);
    for (uint32_t id = 257; id <= 300; id++) enqueue(id);
    psp_queue_ack(&queue, token);
    TEST_ASSERT_EQUAL(45, first());
    TEST_ASSERT_EQUAL(256, queue.count);
}
static void test_clear_and_late_ack() {
    psp_queue_init(&queue);
    enqueue(1); enqueue(2);
    uint64_t token;
    psp_queue_snapshot(&queue, batch, 32, &token);
    psp_queue_clear(&queue);
    enqueue(3);
    psp_queue_ack(&queue, token);
    TEST_ASSERT_EQUAL(3, first());
}
static void feed(psp_noise *m, uint32_t count, bool zeros = false) {
    int32_t s[480];
    for (uint32_t i = 0; i < count;) {
        uint32_t n = count - i < 480 ? count - i : 480;
        for (uint32_t j = 0; j < n; j++) s[j] = zeros ? 0 : (int32_t)lround(838860.8 * sin(2 * M_PI * 1000 * (i + j) / 48000));
        psp_noise_feed(m, s, n);
        i += n;
    }
}
static void test_zero_microphone_is_invalid() {
    psp_noise m; psp_noise_init(&m);
    for (int i = 0; i < 10; i++) { feed(&m, 48000, true); TEST_ASSERT_FALSE(psp_noise_end_second(&m, 1, nullptr)); }
    psp_noise_sums s = psp_noise_take(&m);
    psp_noise_values v = psp_noise_values_of(&s, 120, 10);
    TEST_ASSERT_EQUAL_FLOAT(0, v.valid_s);
    TEST_ASSERT_TRUE(isnan(v.laeq));
    TEST_ASSERT_TRUE(isnan(v.lafmax));
}
static void test_each_second_must_have_99_percent_coverage() {
    psp_noise m; psp_noise_init(&m);
    for (int i = 0; i < 10; i++) { feed(&m, 47000); TEST_ASSERT_FALSE(psp_noise_end_second(&m, 1, nullptr)); }
    psp_noise_sums s = psp_noise_take(&m);
    TEST_ASSERT_EQUAL(0, s.valid_s); // The old aggregate division incorrectly returned 9.
    feed(&m, 47519); TEST_ASSERT_FALSE(psp_noise_end_second(&m, 1, nullptr));
    feed(&m, 47520); TEST_ASSERT_TRUE(psp_noise_end_second(&m, 1, nullptr));
    s = psp_noise_take(&m);
    TEST_ASSERT_EQUAL(1, s.valid_s);
}
static void test_faults_and_partial_windows_do_not_dilute_audio() {
    psp_noise m; psp_noise_init(&m);
    feed(&m, 48000); psp_noise_end_second(&m, 1, nullptr);
    feed(&m, 48000); TEST_ASSERT_FALSE(psp_noise_end_second(&m, 0, nullptr)); // DMA error
    feed(&m, 48000, true); psp_noise_end_second(&m, 1, nullptr);
    psp_noise_end_second(&m, 1, nullptr); // missing second
    feed(&m, 24000); // incomplete final second is discarded
    psp_noise_sums s = psp_noise_take(&m);
    psp_noise_values v = psp_noise_values_of(&s, 120, 10);
    TEST_ASSERT_EQUAL_FLOAT(1, v.valid_s);
    TEST_ASSERT_FLOAT_WITHIN(.05, 100, v.laeq);
    TEST_ASSERT_EQUAL(48000, s.n);
}
struct Storage { bool fail; uint32_t res, calls; };
static int save(uint32_t res, void *ctx) {
    Storage *s = (Storage *)ctx;
    s->calls++;
    if (s->fail) return 0;
    s->res = res;
    return 1;
}
static void test_counter_refuses_uncommitted_reservation() {
    Storage storage = {true, 64, 0};
    psp_counter c = {65, 64};
    uint32_t value = 999;
    TEST_ASSERT_FALSE(psp_counter_take_persist(&c, &value, save, &storage));
    TEST_ASSERT_EQUAL(65, c.next);
    TEST_ASSERT_EQUAL(64, c.res);
    TEST_ASSERT_EQUAL(999, value);
    storage.fail = false;
    TEST_ASSERT_TRUE(psp_counter_take_persist(&c, &value, save, &storage));
    TEST_ASSERT_EQUAL(65, value);
    TEST_ASSERT_EQUAL(128, storage.res);
    psp_counter reboot = {};
    TEST_ASSERT_TRUE(psp_counter_boot_persist(&reboot, storage.res, save, &storage));
    TEST_ASSERT_TRUE(psp_counter_take_persist(&reboot, &value, save, &storage));
    TEST_ASSERT_EQUAL(129, value);
}
static void test_counter_boot_failure_and_exhaustion() {
    Storage storage = {true, 64, 0};
    psp_counter c = {7, 64};
    TEST_ASSERT_FALSE(psp_counter_boot_persist(&c, 64, save, &storage));
    TEST_ASSERT_EQUAL(7, c.next);
    storage.fail = false;
    TEST_ASSERT_FALSE(psp_counter_boot_persist(&c, UINT32_MAX - 63, save, &storage));
    TEST_ASSERT_EQUAL(7, c.next);
}
static int run() {
    UNITY_BEGIN();
    RUN_TEST(test_overflow_during_publish);
    RUN_TEST(test_entire_inflight_batch_overwritten);
    RUN_TEST(test_clear_and_late_ack);
    RUN_TEST(test_zero_microphone_is_invalid);
    RUN_TEST(test_each_second_must_have_99_percent_coverage);
    RUN_TEST(test_faults_and_partial_windows_do_not_dilute_audio);
    RUN_TEST(test_counter_refuses_uncommitted_reservation);
    RUN_TEST(test_counter_boot_failure_and_exhaustion);
    return UNITY_END();
}
#ifdef ARDUINO
#include <Arduino.h>
void setup() { delay(2000); run(); }
void loop() {}
#else
int main() { return run(); }
#endif
