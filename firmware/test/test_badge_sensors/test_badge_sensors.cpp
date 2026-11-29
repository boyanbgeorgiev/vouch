// SPDX-License-Identifier: AGPL-3.0-or-later
#include <unity.h>
#include <math.h>
#include "psp_noise.h"
#include "../../src/badge/analog_sound.h"
#include "../../src/badge/bmp180_math.h"

void setUp() {}
void tearDown() {}

static void test_adc_conversion() {
    TEST_ASSERT_EQUAL_INT32(-8388608, adc_to_pcm24(0));
    TEST_ASSERT_EQUAL_INT32(0, adc_to_pcm24(2048));
    TEST_ASSERT_EQUAL_INT32(8384512, adc_to_pcm24(4095));
    TEST_ASSERT_EQUAL_INT32(4096, adc_to_pcm24(2049));
}

static void test_sound_window() {
    AdcWindow first, second;
    TEST_ASSERT_FALSE(first.usable());
    first.add(1900);
    first.add(1900);
    TEST_ASSERT_FALSE(first.usable());
    second.add(1800);
    second.add(2000);
    first.merge(second);
    TEST_ASSERT_TRUE(first.usable());
    TEST_ASSERT_EQUAL(1800, first.minimum);
    TEST_ASSERT_EQUAL(2000, first.maximum);
    TEST_ASSERT_EQUAL(1900, first.mean());
    AdcWindow rail;
    rail.add(0);
    rail.add(2);
    TEST_ASSERT_FALSE(rail.usable());
}

// Exercise the actual ADC normalization and the existing DSP at its native sample rate.
static float read_relative_level(int amplitude) {
    psp_noise meter;
    psp_noise_init(&meter);
    int32_t samples[48];  // one 1 kHz cycle at 48 kHz, centered on a biased ADC input
    for (int i = 0; i < 48; ++i)
        samples[i] = adc_to_pcm24(uint16_t(lround(1800 + amplitude * sin(2.0 * M_PI * i / 48))));
    for (int i = 0; i < 500; ++i) psp_noise_feed(&meter, samples, 48);
    psp_noise_take(&meter);  // discard warmup and keep filter history
    for (int i = 0; i < 1000; ++i) psp_noise_feed(&meter, samples, 48);
    float level;
    TEST_ASSERT_TRUE(psp_noise_end_second(&meter, 1, &level));
    return level;
}

static void test_adc_sound_level_doubles_by_six_db() {
    float quiet = read_relative_level(100);
    float loud = read_relative_level(200);
    TEST_ASSERT_FLOAT_WITHIN(0.10f, 6.0206f, loud - quiet);
}

static void test_bmp180_bosch_example() {
    Bmp180Calibration c = {408, -72, -14383, 32741, 32757, 23153, 6190, 4, -32768, -8711, 2868};
    EnvironmentReading r;
    TEST_ASSERT_TRUE(bmp180_compensate(c, 27898, 23843, r));
    TEST_ASSERT_FLOAT_WITHIN(0.01f, 15.0f, r.temperature_c);
    TEST_ASSERT_FLOAT_WITHIN(0.011f, 699.64f, r.pressure_hpa);
}

static void test_bmp180_invalid_data() {
    Bmp180Calibration c = {};
    EnvironmentReading r;
    TEST_ASSERT_FALSE(bmp180_compensate(c, 27898, 23843, r));
    c = {408, -72, -14383, 32741, 32757, 23153, 6190, 4, -32768, -8711, 2868};
    TEST_ASSERT_FALSE(bmp180_compensate(c, 0, 23843, r));
    TEST_ASSERT_FALSE(bmp180_compensate(c, 27898, 0, r));
    c.md = 0;
    TEST_ASSERT_FALSE(bmp180_compensate(c, c.ac6, 23843, r));  // zero divisor
    c.ac4 = 0;
    TEST_ASSERT_FALSE(bmp180_compensate(c, 27898, 23843, r));
}

static void test_analog_calibration_gate() {
    TEST_ASSERT_FALSE(sound_calibration_usable(false, false, 12000, 12000));
    TEST_ASSERT_FALSE(sound_calibration_usable(true, true, 12000, 12000));
    TEST_ASSERT_FALSE(sound_calibration_usable(true, false, 11000, 10000));
    TEST_ASSERT_TRUE(sound_calibration_usable(true, false, 11000, 11000));
}

// Two valid seconds at -20 dBFS, a -8 dBFS fast maximum and 1% clipping over all received samples.
static psp_noise_sums partial_interval() {
    psp_noise_sums sums = {};
    sums.n = 96000;
    sums.sum_sq = sums.n * 0.005;
    sums.lmax_db = -8.0f;
    sums.valid_s = 2;
    sums.received = 100000;
    sums.saturated = 1000;
    return sums;
}

static void test_uncalibrated_certificate_sends_relative_levels() {
    const auto v = sound_packet_values(partial_interval(), 10, true, false, 12000);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, -20.0f, v.laeq);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, -8.0f, v.lafmax);
    TEST_ASSERT_EQUAL_FLOAT(2.0f, v.valid_s);
    TEST_ASSERT_FLOAT_WITHIN(0.00001f, 0.01f, v.sat_frac);
}

static void test_unusable_calibration_with_calibrated_certificate_masks_levels() {
    const auto v = sound_packet_values(partial_interval(), 10, false, false, 12000);
    TEST_ASSERT_TRUE(isnan(v.laeq));
    TEST_ASSERT_TRUE(isnan(v.lafmax));
    TEST_ASSERT_EQUAL_FLOAT(0.0f, v.valid_s);
    TEST_ASSERT_FLOAT_WITHIN(0.00001f, 0.01f, v.sat_frac);
}

static void test_calibrated_certificate_applies_reference_offset() {
    const auto v = sound_packet_values(partial_interval(), 10, false, true, 9035);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 70.35f, v.laeq);
    TEST_ASSERT_FLOAT_WITHIN(0.001f, 82.35f, v.lafmax);
    TEST_ASSERT_EQUAL_FLOAT(2.0f, v.valid_s);
    TEST_ASSERT_FLOAT_WITHIN(0.00001f, 0.01f, v.sat_frac);
}

static void test_invalid_uncalibrated_interval_keeps_only_saturation() {
    psp_noise_sums sums = {};
    sums.received = 200;
    sums.saturated = 1;
    const auto v = sound_packet_values(sums, 10, true, false, 12000);
    TEST_ASSERT_TRUE(isnan(v.laeq));
    TEST_ASSERT_TRUE(isnan(v.lafmax));
    TEST_ASSERT_EQUAL_FLOAT(0.0f, v.valid_s);
    TEST_ASSERT_FLOAT_WITHIN(0.00001f, 0.005f, v.sat_frac);
}

static int run_all() {
    UNITY_BEGIN();
    RUN_TEST(test_adc_conversion);
    RUN_TEST(test_sound_window);
    RUN_TEST(test_adc_sound_level_doubles_by_six_db);
    RUN_TEST(test_bmp180_bosch_example);
    RUN_TEST(test_bmp180_invalid_data);
    RUN_TEST(test_analog_calibration_gate);
    RUN_TEST(test_uncalibrated_certificate_sends_relative_levels);
    RUN_TEST(test_unusable_calibration_with_calibrated_certificate_masks_levels);
    RUN_TEST(test_calibrated_certificate_applies_reference_offset);
    RUN_TEST(test_invalid_uncalibrated_interval_keeps_only_saturation);
    return UNITY_END();
}

#ifdef ARDUINO
#include <Arduino.h>
void setup() { delay(2000); run_all(); }
void loop() {}
#else
int main() { return run_all(); }
#endif
