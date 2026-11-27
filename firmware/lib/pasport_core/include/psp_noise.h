// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A-07 noise numbers on the badge (SPEC §6.7): DC blocker, A-filter (a_weight.h from tools/gen_aweight.py),
// LAeq, LAFmax (≈, from 125 ms blocks), valid_s and sat_frac for one interval. Only these sums leave the
// meter: samples are filtered in place and never stored. Pure C99, no Arduino, no heap.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PSP_NOISE_FS 48000
#define PSP_NOISE_BLOCK 6000                // 125 ms
#define PSP_NOISE_VALID_PER_S 47520         // a 1-second window with at least this many samples counts
#define PSP_NOISE_SAT_LEVEL 8304721         // |s| >= 0.99 FS of 24 bits
#define PSP_NOISE_FULL_SCALE 8388608.0f     // 2^23

// Sums of one interval, handed from the audio task to the packet task (double buffer).
typedef struct {
    double sum_sq;        // Σ a² over the interval
    uint32_t n;           // samples received
    uint32_t saturated;   // samples with |s| >= PSP_NOISE_SAT_LEVEL
    float lmax_db;        // max L_b without cal, -INFINITY when no full block
} psp_noise_sums;

typedef struct {
    float z[3][2];        // biquad states
    float dc_x, dc_y;
    psp_noise_sums cur;
    float block_sum;
    uint32_t block_n;
    double sec_sum;       // RAWDB: Σ a² of the current second
    uint32_t sec_n;
} psp_noise;

void psp_noise_init(psp_noise *m);

// Feeds 24-bit signed samples: s = (int32 from I2S) >> 8 (arithmetic), SPEC §6.7.
void psp_noise_feed(psp_noise *m, const int32_t *s, uint32_t count);

// Takes the interval's sums and starts a new interval. Filter state is kept (the signal is continuous).
psp_noise_sums psp_noise_take(psp_noise *m);

// RAWDB: if at least `min_samples` arrived since the last call, writes the uncalibrated LAeq dBFS of that
// stretch into *dbfs, restarts it and returns 1; else returns 0.
int psp_noise_take_second(psp_noise *m, uint32_t min_samples, float *dbfs);

typedef struct {
    float laeq;       // dB(A); NaN when valid_s = 0
    float lafmax;     // dB(A), ≈; NaN when valid_s = 0
    float valid_s;
    float sat_frac;
} psp_noise_values;

// The four values of a D-01 badge packet. cal_db = cal_offset_cdb / 100.
psp_noise_values psp_noise_values_of(const psp_noise_sums *s, float cal_db, uint16_t interval_s);

#ifdef __cplusplus
}
#endif
