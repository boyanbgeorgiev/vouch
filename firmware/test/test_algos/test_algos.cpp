// SPDX-License-Identifier: AGPL-3.0-or-later
// T-08 (C), T-09 and T-19 in `native`: the rows A-01…A-04 and A-07 of SPEC §12.2, the tables of §6.2 and §6.3,
// and the counter reservation of §7.4. Signals are synthesized; there is no audio file.
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <unity.h>

#include "a_weight.h"
#include "psp_counter.h"
#include "psp_noise.h"
#include "psp_wbgt.h"

void setUp(void) {}
void tearDown(void) {}

// ---- A-01 .. A-04 -------------------------------------------------------------------------------------

static void test_a01_p1(void) {
    TEST_ASSERT_DOUBLE_WITHIN(0.005, 30.90, psp_wbgt(40.0, 27.0, 33.0, 0));
    TEST_ASSERT_DOUBLE_WITHIN(0.005, 30.20, psp_wbgt(40.0, 27.0, 33.0, 1));
    TEST_ASSERT_TRUE(isnan(psp_wbgt(NAN, 27.0, 33.0, 0)));
    TEST_ASSERT_TRUE(isnan(psp_wbgt(40.0, 27.0, NAN, 1)));
    TEST_ASSERT_TRUE(isnan(psp_wbgt(40.0, 27.0, NAN, 0)));
}

static void test_a02_limits(void) {
    const struct { psp_workload w; double oal, oel; } rows[] = {
        {PSP_WL_REST, 30.84, 33.00}, {PSP_WL_LIGHT, 28.10, 30.76}, {PSP_WL_MODERATE, 24.97, 28.21},
        {PSP_WL_HEAVY, 22.99, 26.59}, {PSP_WL_VERY_HEAVY, 21.60, 25.47},
    };
    for (unsigned i = 0; i < sizeof rows / sizeof rows[0]; i++) {
        double m = psp_workload_m(rows[i].w);
        TEST_ASSERT_DOUBLE_WITHIN(0.01, rows[i].oal, psp_wbgt_limit(m, 0));
        TEST_ASSERT_DOUBLE_WITHIN(0.01, rows[i].oel, psp_wbgt_limit(m, 1));
    }
    const double cav[] = {0, 0, 0.5, 1, 3, 11};
    for (int c = 0; c < PSP_CL_COUNT; c++) TEST_ASSERT_EQUAL_DOUBLE(cav[c], psp_clothing_cav((psp_clothing)c));
}

#define NEG (-1.0)   // f printed as "< 0"
#define SKIP NAN     // f not printed
#define STOP (-1)    // minutes: BLACK

static void test_a03_table(void) {
    const struct { psp_workload w; int acc; } cols[6] = {
        {PSP_WL_LIGHT, 0}, {PSP_WL_LIGHT, 1}, {PSP_WL_MODERATE, 0}, {PSP_WL_MODERATE, 1}, {PSP_WL_HEAVY, 0}, {PSP_WL_HEAVY, 1},
    };
    const struct { double w_eff; double f[6]; int min[6]; } rows[] = {
        {28.0, {1.046, 3.047, 0.367, 1.071, 0.227, 0.660}, {60, 60, 20, 60, 10, 35}},
        {29.0, {0.622, 2.173, 0.218, 0.764, 0.135, 0.471}, {35, 60, 10, 45, 5, 25}},
        {30.0, {0.262, 1.458, 0.092, 0.512, 0.057, 0.316}, {15, 60, 5, 30, STOP, 15}},
        {30.9, {NEG, 0.926, NEG, 0.325, NEG, 0.201}, {STOP, 55, STOP, 15, STOP, 10}},
        {33.0, {SKIP, 0.001, SKIP, 0.000, SKIP, 0.000}, {STOP, STOP, STOP, STOP, STOP, STOP}},
    };
    char msg[64];
    for (unsigned r = 0; r < sizeof rows / sizeof rows[0]; r++) {
        for (int c = 0; c < 6; c++) {
            snprintf(msg, sizeof msg, "W_eff %.1f column %d", rows[r].w_eff, c);
            double m = psp_workload_m(cols[c].w);
            double f = psp_work_fraction(rows[r].w_eff, m, cols[c].acc);
            if (rows[r].f[c] == NEG) TEST_ASSERT_TRUE_MESSAGE(f < 0, msg);
            else if (!isnan(rows[r].f[c])) TEST_ASSERT_DOUBLE_WITHIN_MESSAGE(0.001, rows[r].f[c], f, msg);
            psp_status s = psp_status_eval(rows[r].w_eff, cols[c].w, PSP_CL_WORK, cols[c].acc, 0.0, 1, PSP_ST_GREY);
            if (rows[r].min[c] == STOP) {
                TEST_ASSERT_EQUAL_MESSAGE(PSP_ST_BLACK, s.state, msg);
            } else {
                TEST_ASSERT_EQUAL_INT_MESSAGE(rows[r].min[c], psp_work_minutes(f), msg);
                TEST_ASSERT_NOT_EQUAL_MESSAGE(PSP_ST_BLACK, s.state, msg);
            }
        }
    }
}

static psp_status st(double w5, psp_workload w, int acc, psp_clothing c, psp_state prev) {
    return psp_status_eval(w5, w, c, acc, 0.0, 1, prev);
}

static void test_a04_rows(void) {
    psp_status s = st(30.9, PSP_WL_HEAVY, 1, PSP_CL_WORK, PSP_ST_GREY);
    TEST_ASSERT_EQUAL(PSP_ST_RED, s.state);
    TEST_ASSERT_EQUAL_INT(10, s.work_min);
    s = st(30.9, PSP_WL_LIGHT, 1, PSP_CL_WORK, PSP_ST_GREY);
    TEST_ASSERT_EQUAL(PSP_ST_RED, s.state);
    TEST_ASSERT_EQUAL_INT(55, s.work_min);
    TEST_ASSERT_EQUAL(PSP_ST_BLACK, st(30.9, PSP_WL_HEAVY, 0, PSP_CL_WORK, PSP_ST_GREY).state);
    TEST_ASSERT_EQUAL(PSP_ST_BLACK, st(30.9, PSP_WL_HEAVY, 1, PSP_CL_VAPOR, PSP_ST_GREY).state);
    // the three demo teams at 16.2 °C
    TEST_ASSERT_EQUAL(PSP_ST_GREEN, st(16.2, PSP_WL_LIGHT, 1, PSP_CL_WORK, PSP_ST_GREY).state);
    TEST_ASSERT_EQUAL(PSP_ST_GREEN, st(16.2, PSP_WL_HEAVY, 1, PSP_CL_WORK, PSP_ST_GREY).state);
    TEST_ASSERT_EQUAL(PSP_ST_GREEN, st(16.2, PSP_WL_HEAVY, 0, PSP_CL_WORK, PSP_ST_GREY).state);
}

static void test_a04_grey(void) {
    // last packet 31 s ago with interval_s = 10: no data, never GREEN
    const uint32_t now = 1795860100;
    TEST_ASSERT_FALSE(psp_is_fresh(now, now - 31, 10));
    TEST_ASSERT_TRUE(psp_is_fresh(now, now - 30, 10));
    TEST_ASSERT_FALSE(psp_is_fresh(now, 0, 10));
    psp_status s = psp_status_eval(16.2, PSP_WL_LIGHT, PSP_CL_WORK, 1, 0.0, psp_is_fresh(now, now - 31, 10), PSP_ST_GREEN);
    TEST_ASSERT_EQUAL(PSP_ST_GREY, s.state);
    TEST_ASSERT_EQUAL(PSP_ST_GREY, psp_status_eval(NAN, PSP_WL_LIGHT, PSP_CL_WORK, 1, 0.0, 1, PSP_ST_GREY).state);
}

static void test_a04_hysteresis(void) {
    // heavy, acclimatized (L = 26.59): from RED to W_eff 26.40 stays RED, then 26.20 is YELLOW
    psp_status s = st(26.40, PSP_WL_HEAVY, 1, PSP_CL_WORK, PSP_ST_RED);
    TEST_ASSERT_EQUAL(PSP_ST_RED, s.state);
    s = st(26.20, PSP_WL_HEAVY, 1, PSP_CL_WORK, s.state);
    TEST_ASSERT_EQUAL(PSP_ST_YELLOW, s.state);
    // without a previous RED, 26.40 is already YELLOW
    TEST_ASSERT_EQUAL(PSP_ST_YELLOW, st(26.40, PSP_WL_HEAVY, 1, PSP_CL_WORK, PSP_ST_GREY).state);
}

static void test_names_and_w5(void) {
    TEST_ASSERT_EQUAL(PSP_WL_MODERATE, psp_workload_parse("moderate"));
    TEST_ASSERT_EQUAL(-1, psp_workload_parse("medium"));
    TEST_ASSERT_EQUAL(PSP_CL_VAPOR, psp_clothing_parse("vapor"));
    TEST_ASSERT_EQUAL_STRING("BLACK", psp_state_name(PSP_ST_BLACK));
    psp_w5 w;
    psp_w5_reset(&w);
    TEST_ASSERT_TRUE(isnan(psp_w5_value(&w)));
    psp_w5_add(&w, 30.0);
    psp_w5_add(&w, NAN);  // ignored
    TEST_ASSERT_EQUAL_DOUBLE(30.0, psp_w5_value(&w));
    for (int i = 1; i <= 6; i++) psp_w5_add(&w, 30.0 + i);  // keeps 32..36
    TEST_ASSERT_DOUBLE_WITHIN(1e-9, 34.0, psp_w5_value(&w));
}

// ---- A-07 -----------------------------------------------------------------------------------------------

static double response_db(double f_hz) {
    const double w = 2.0 * M_PI * f_hz / PSP_AW_FS;
    double re = 1, im = 0;
    for (int k = 0; k < PSP_AW_SECTIONS; k++) {
        const float *c = PSP_AW_SOS[k];
        // H = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2), z^-1 = e^{-jw}
        double nr = c[0] + c[1] * cos(w) + c[2] * cos(2 * w), ni = -c[1] * sin(w) - c[2] * sin(2 * w);
        double dr = 1 + c[3] * cos(w) + c[4] * cos(2 * w), di = -c[3] * sin(w) - c[4] * sin(2 * w);
        double d = dr * dr + di * di;
        double hr = (nr * dr + ni * di) / d, hi = (ni * dr - nr * di) / d;
        double r2 = re * hr - im * hi, i2 = re * hi + im * hr;
        re = r2;
        im = i2;
    }
    return 20.0 * log10(sqrt(re * re + im * im));
}

static void test_a07_filter_response(void) {
    TEST_ASSERT_DOUBLE_WITHIN(0.05, -39.52, response_db(31.5));
    TEST_ASSERT_DOUBLE_WITHIN(0.05, -19.14, response_db(100));
    TEST_ASSERT_DOUBLE_WITHIN(0.05, 0.00, response_db(1000));
    TEST_ASSERT_DOUBLE_WITHIN(0.05, 0.93, response_db(4000));
    TEST_ASSERT_DOUBLE_WITHIN(0.05, -1.69, response_db(8000));
}

// Feeds `seconds` of a sine (peak in FS, optionally clipped) in 1024-sample reads, like the I2S task.
static psp_noise_values measure(double f_hz, double peak, double seconds, double clip, float cal, uint16_t interval_s) {
    static psp_noise m;
    psp_noise_init(&m);
    const uint32_t n = (uint32_t)(PSP_NOISE_FS * seconds);
    int32_t buf[1024];
    for (uint32_t i = 0; i < n;) {
        uint32_t k = 0;
        uint32_t stop = i + (PSP_NOISE_FS - i % PSP_NOISE_FS);
        for (; k < 1024 && i < n && i < stop; k++, i++) {
            double x = peak * sin(2.0 * M_PI * f_hz * i / PSP_NOISE_FS);
            if (clip > 0) x = x > clip ? clip : (x < -clip ? -clip : x);
            double s = x * 8388608.0;
            if (s > 8388607.0) s = 8388607.0;
            buf[k] = (int32_t)lround(s);
        }
        psp_noise_feed(&m, buf, k);
        if (i % PSP_NOISE_FS == 0) psp_noise_end_second(&m, 1, nullptr);
    }
    psp_noise_sums sums = psp_noise_take(&m);
    return psp_noise_values_of(&sums, cal, interval_s);
}

static void test_a07_1khz_is_100_db(void) {
    psp_noise_values v = measure(1000, 0.1, 2.0, 0, 120.0f, 10);
    TEST_ASSERT_FLOAT_WITHIN(0.05f, 100.00f, v.laeq);
    TEST_ASSERT_FLOAT_WITHIN(0.1f, 100.00f, v.lafmax);
    TEST_ASSERT_EQUAL_FLOAT(2.0f, v.valid_s);
    TEST_ASSERT_EQUAL_FLOAT(0.0f, v.sat_frac);
}

static void test_a07_100hz(void) {
    psp_noise_values v = measure(100, 0.1, 2.0, 0, 120.0f, 10);
    TEST_ASSERT_FLOAT_WITHIN(0.1f, 80.86f, v.laeq);
}

static void test_a07_clipped_saturates(void) {
    psp_noise_values v = measure(1000, 1.5, 1.0, 1.0, 120.0f, 10);
    TEST_ASSERT_TRUE(v.sat_frac > 0.001f);
}

static void test_a07_empty_and_short(void) {
    psp_noise m;
    psp_noise_init(&m);
    psp_noise_sums s = psp_noise_take(&m);
    psp_noise_values v = psp_noise_values_of(&s, 120.0f, 10);
    TEST_ASSERT_TRUE(isnan(v.laeq));
    TEST_ASSERT_TRUE(isnan(v.lafmax));
    TEST_ASSERT_EQUAL_FLOAT(0.0f, v.valid_s);
    // 1.5 s of samples: one valid second
    v = measure(1000, 0.1, 1.5, 0, 120.0f, 10);
    TEST_ASSERT_EQUAL_FLOAT(1.0f, v.valid_s);
    // valid_s never exceeds interval_s
    v = measure(1000, 0.1, 3.0, 0, 120.0f, 2);
    TEST_ASSERT_EQUAL_FLOAT(2.0f, v.valid_s);
}

static void test_a07_rawdb_second(void) {
    static psp_noise m;
    psp_noise_init(&m);
    int32_t buf[1000];
    float dbfs = 0;
    int got = 0;
    for (uint32_t i = 0; i < 2 * PSP_NOISE_FS; i += 1000) {
        for (int k = 0; k < 1000; k++) buf[k] = (int32_t)lround(0.1 * sin(2.0 * M_PI * 1000 * (i + k) / PSP_NOISE_FS) * 8388608.0);
        psp_noise_feed(&m, buf, 1000);
        if ((i + 1000) % PSP_NOISE_FS == 0 && psp_noise_end_second(&m, 1, &dbfs)) {
            got++;
            TEST_ASSERT_FLOAT_WITHIN(0.1f, -20.0f, dbfs);  // 0.1 FS sine = −20 dBFS, no cal
        }
    }
    TEST_ASSERT_EQUAL_INT(2, got);
}

// ---- T-19 counter -----------------------------------------------------------------------------------

static void test_t19_counter(void) {
    psp_counter c;
    uint32_t stored = 0, writes = 0, v = 0;
    if (psp_counter_boot(&c, stored)) { stored = c.res; writes++; }
    psp_counter_take(&c, &v);
    TEST_ASSERT_EQUAL_UINT32(1, v);  // a fresh device starts at 1
    for (int i = 0; i < 200; i++)
        if (psp_counter_take(&c, &v)) { stored = c.res; writes++; }
    TEST_ASSERT_EQUAL_UINT32(201, v);
    TEST_ASSERT_EQUAL_UINT32(4, writes);  // boot + one per 64 packets (65, 129, 193)
    // restart in the middle of a block: the first counter after it is ≡ 1 (mod 64) and above all used ones
    for (int r = 0; r < 3; r++) {
        if (psp_counter_boot(&c, stored)) stored = c.res;
        psp_counter_take(&c, &v);
        TEST_ASSERT_EQUAL_UINT32(1, v % 64);
        TEST_ASSERT_TRUE(v > 201);
    }
    // KEYGEN FORCE: ctr_res = 0
    psp_counter_boot(&c, 0);
    psp_counter_take(&c, &v);
    TEST_ASSERT_EQUAL_UINT32(1, v);
}

static int run_all(void) {
    UNITY_BEGIN();
    RUN_TEST(test_a01_p1);
    RUN_TEST(test_a02_limits);
    RUN_TEST(test_a03_table);
    RUN_TEST(test_a04_rows);
    RUN_TEST(test_a04_grey);
    RUN_TEST(test_a04_hysteresis);
    RUN_TEST(test_names_and_w5);
    RUN_TEST(test_a07_filter_response);
    RUN_TEST(test_a07_1khz_is_100_db);
    RUN_TEST(test_a07_100hz);
    RUN_TEST(test_a07_clipped_saturates);
    RUN_TEST(test_a07_empty_and_short);
    RUN_TEST(test_a07_rawdb_second);
    RUN_TEST(test_t19_counter);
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
