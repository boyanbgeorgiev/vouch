// SPDX-License-Identifier: AGPL-3.0-or-later
// A-07 (SPEC §6.7). Same arithmetic as tools/a07.py (the laptop-microphone fallback), with float32 filters
// and a double accumulator per interval.
#include "psp_noise.h"

#include <math.h>
#include <string.h>

#include "a_weight.h"

#define DC_POLE 0.9995f

void psp_noise_init(psp_noise *m) {
    memset(m, 0, sizeof *m);
    m->cur.lmax_db = -INFINITY;
}

void psp_noise_feed(psp_noise *m, const int32_t *s, uint32_t count) {
    float dc_x = m->dc_x, dc_y = m->dc_y;
    float z00 = m->z[0][0], z01 = m->z[0][1], z10 = m->z[1][0], z11 = m->z[1][1], z20 = m->z[2][0], z21 = m->z[2][1];
    const float *s0 = PSP_AW_SOS[0], *s1 = PSP_AW_SOS[1], *s2 = PSP_AW_SOS[2];
    float block_sum = m->block_sum;
    uint32_t block_n = m->block_n, sat = 0;
    double sum = 0.0, sec = 0.0;

    for (uint32_t i = 0; i < count; i++) {
        int32_t v = s[i];
        if (v >= PSP_NOISE_SAT_LEVEL || v <= -PSP_NOISE_SAT_LEVEL) sat++;
        float x = (float)v / PSP_NOISE_FULL_SCALE;
        dc_y = x - dc_x + DC_POLE * dc_y;
        dc_x = x;
        // transposed direct form II, three sections
        float y = s0[0] * dc_y + z00;
        z00 = s0[1] * dc_y - s0[3] * y + z01;
        z01 = s0[2] * dc_y - s0[4] * y;
        float u = s1[0] * y + z10;
        z10 = s1[1] * y - s1[3] * u + z11;
        z11 = s1[2] * y - s1[4] * u;
        float a = s2[0] * u + z20;
        z20 = s2[1] * u - s2[3] * a + z21;
        z21 = s2[2] * u - s2[4] * a;
        float e = a * a;
        block_sum += e;
        if (++block_n == PSP_NOISE_BLOCK) {
            float ms = 2.0f * block_sum / PSP_NOISE_BLOCK;
            float lb = 10.0f * log10f(ms > 1e-30f ? ms : 1e-30f);
            if (lb > m->cur.lmax_db) m->cur.lmax_db = lb;
            sum += block_sum;
            sec += block_sum;
            block_sum = 0.0f;
            block_n = 0;
        }
    }
    m->dc_x = dc_x; m->dc_y = dc_y;
    m->z[0][0] = z00; m->z[0][1] = z01; m->z[1][0] = z10; m->z[1][1] = z11; m->z[2][0] = z20; m->z[2][1] = z21;
    m->block_sum = block_sum;
    m->block_n = block_n;
    m->cur.sum_sq += sum;
    m->cur.n += count;
    m->cur.saturated += sat;
    m->sec_sum += sec;
    m->sec_n += count;
}

psp_noise_sums psp_noise_take(psp_noise *m) {
    psp_noise_sums out = m->cur;
    // the open 125 ms block belongs to the interval that is closing
    out.sum_sq += m->block_sum;
    m->sec_sum += m->block_sum;
    m->block_sum = 0.0f;
    m->block_n = 0;
    memset(&m->cur, 0, sizeof m->cur);
    m->cur.lmax_db = -INFINITY;
    return out;
}

int psp_noise_take_second(psp_noise *m, uint32_t min_samples, float *dbfs) {
    if (m->sec_n < min_samples || m->sec_n == 0) return 0;
    double total = m->sec_sum + m->block_sum;  // the open block is counted, not taken
    double ms = 2.0 * total / m->sec_n;
    *dbfs = (float)(10.0 * log10(ms > 1e-30 ? ms : 1e-30));
    m->sec_sum = -m->block_sum;  // the open block is added to sec_sum again when it closes
    m->sec_n = 0;
    return 1;
}

psp_noise_values psp_noise_values_of(const psp_noise_sums *s, float cal_db, uint16_t interval_s) {
    psp_noise_values v;
    uint32_t valid = s->n / PSP_NOISE_VALID_PER_S;
    if (valid > interval_s) valid = interval_s;
    v.valid_s = (float)valid;
    v.sat_frac = s->n ? (float)s->saturated / (float)s->n : 0.0f;
    if (valid == 0) {
        v.laeq = v.lafmax = NAN;
        return v;
    }
    double ms = 2.0 * s->sum_sq / s->n;
    v.laeq = (float)(10.0 * log10(ms > 1e-30 ? ms : 1e-30)) + cal_db;
    v.lafmax = isinf(s->lmax_db) ? v.laeq : s->lmax_db + cal_db;
    return v;
}
