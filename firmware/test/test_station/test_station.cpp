// SPDX-License-Identifier: AGPL-3.0-or-later
#include <unity.h>
#include "../../src/station/interval.h"

void setUp() {}
void tearDown() {}

static const float sample[4] = {24.0f, 18.0f, 22.0f, 50.0f};

static void test_partial_interval_is_discarded() {
    StationIntervals intervals;
    StationInterval result;
    intervals.roll(10, 1, 10);
    intervals.add(10, 1, 10, sample);
    intervals.roll(11, 1, 10);
    TEST_ASSERT_FALSE(intervals.take(result));
    intervals.add(11, 1, 10, sample);
    intervals.roll(12, 1, 10);
    TEST_ASSERT_TRUE(intervals.take(result));
    TEST_ASSERT_EQUAL(11, result.k);
    TEST_ASSERT_EQUAL(1, result.n[0]);
    TEST_ASSERT_EQUAL_DOUBLE(24.0, result.sum[0]);
    TEST_ASSERT_FALSE(intervals.take(result));
}

static void test_late_sample_cannot_contaminate_next_interval() {
    StationIntervals intervals;
    intervals.roll(20, 1, 10);
    intervals.roll(21, 1, 10);
    intervals.roll(22, 1, 10);
    intervals.add(21, 1, 10, sample);
    intervals.add(22, 0, 10, sample);
    intervals.add(22, 1, 60, sample);
    TEST_ASSERT_EQUAL(0, intervals.current.n[0]);
    const float partly_invalid[4] = {25.0f, NAN, INFINITY, 50.0f};
    intervals.add(22, 1, 10, partly_invalid);
    TEST_ASSERT_EQUAL(1, intervals.current.n[0]);
    TEST_ASSERT_EQUAL(0, intervals.current.n[1]);
    TEST_ASSERT_EQUAL(0, intervals.current.n[2]);
    TEST_ASSERT_EQUAL(1, intervals.current.n[3]);
}

static void test_clock_change_discards_pending_intervals() {
    StationIntervals intervals;
    StationInterval result;
    intervals.roll(5, 1, 10);
    intervals.roll(6, 1, 10);
    intervals.add(6, 1, 10, sample);
    intervals.roll(7, 1, 10);
    intervals.roll(3, 2, 10);
    TEST_ASSERT_FALSE(intervals.take(result));
    TEST_ASSERT_TRUE(intervals.current.partial);
    intervals.add(3, 1, 10, sample);
    TEST_ASSERT_EQUAL(0, intervals.current.n[0]);
    intervals.roll(4, 2, 10);
    TEST_ASSERT_FALSE(intervals.take(result));
}

static void test_duration_change_and_backward_time_reset() {
    StationIntervals intervals;
    intervals.roll(30, 1, 10);
    intervals.roll(31, 1, 10);
    intervals.add(31, 1, 10, sample);
    intervals.roll(31, 1, 60);
    TEST_ASSERT_TRUE(intervals.current.partial);
    TEST_ASSERT_EQUAL(0, intervals.current.n[0]);
    intervals.roll(32, 1, 60);
    intervals.add(32, 1, 60, sample);
    intervals.roll(31, 1, 60);
    TEST_ASSERT_TRUE(intervals.current.partial);
    TEST_ASSERT_EQUAL(0, intervals.current.n[0]);
}

static int run_all() {
    UNITY_BEGIN();
    RUN_TEST(test_partial_interval_is_discarded);
    RUN_TEST(test_late_sample_cannot_contaminate_next_interval);
    RUN_TEST(test_clock_change_discards_pending_intervals);
    RUN_TEST(test_duration_change_and_backward_time_reset);
    return UNITY_END();
}

#ifdef ARDUINO
#include <Arduino.h>
void setup() { delay(2000); run_all(); }
void loop() {}
#else
int main() { return run_all(); }
#endif
