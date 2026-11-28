// SPDX-License-Identifier: AGPL-3.0-or-later
// A-07. The caller closes actual wall-clock seconds, including missing/invalid ones.
#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
#define PSP_NOISE_FS 48000
#define PSP_NOISE_BLOCK 6000
#define PSP_NOISE_VALID_PER_S 47520
#define PSP_NOISE_SAT_LEVEL 8304721
#define PSP_NOISE_FULL_SCALE 8388608.0f

typedef struct {
    double sum_sq;
    uint32_t n;           // samples in accepted one-second windows
    uint32_t saturated;
    float lmax_db;
    uint32_t received;    // all received samples, including incomplete windows, for sat_frac
    uint16_t valid_s;
} psp_noise_sums;
typedef struct {
    float z[3][2], dc_x, dc_y;
    psp_noise_sums cur;
    double window_sum;
    uint32_t window_n, window_sat;
    float window_max, block_sum;
    uint32_t block_n;
    uint8_t window_nonzero;
} psp_noise;
typedef struct {
    float laeq, lafmax, valid_s, sat_frac;
} psp_noise_values;
void psp_noise_init(psp_noise *m);
void psp_noise_feed(psp_noise *m, const int32_t *samples, uint32_t count);
// Complete ONE actual second. Faulty, partial and all-zero windows never count as coverage.
// Returns 1 and writes uncalibrated A-weighted dBFS only when this window is valid.
int psp_noise_end_second(psp_noise *m, int healthy, float *dbfs);
// Take complete seconds of the interval; discard an unfinished window, preserve the filter history.
psp_noise_sums psp_noise_take(psp_noise *m);
psp_noise_values psp_noise_values_of(const psp_noise_sums *s, float cal_db, uint16_t interval_s);
#ifdef __cplusplus
}
#endif
