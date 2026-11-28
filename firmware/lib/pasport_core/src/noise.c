// SPDX-License-Identifier: AGPL-3.0-or-later
#include "psp_noise.h"
#include <math.h>
#include <string.h>
#include "a_weight.h"
#define DC_POLE 0.9995f

static void clear_window(psp_noise *m) {
    m->window_sum = 0;
    m->window_n = m->window_sat = m->block_n = 0;
    m->window_nonzero = 0;
    m->block_sum = 0;
    m->window_max = -INFINITY;
}
void psp_noise_init(psp_noise *m) {
    memset(m, 0, sizeof *m);
    m->cur.lmax_db = -INFINITY;
    clear_window(m);
}
void psp_noise_feed(psp_noise *m, const int32_t *s, uint32_t count) {
    float dc_x = m->dc_x, dc_y = m->dc_y;
    float z00 = m->z[0][0], z01 = m->z[0][1], z10 = m->z[1][0], z11 = m->z[1][1], z20 = m->z[2][0], z21 = m->z[2][1];
    const float *s0 = PSP_AW_SOS[0], *s1 = PSP_AW_SOS[1], *s2 = PSP_AW_SOS[2];
    float block_sum = m->block_sum;
    uint32_t block_n = m->block_n, sat = 0;
    double sum = 0;
    for (uint32_t i = 0; i < count; i++) {
        int32_t v = s[i];
        if (v) m->window_nonzero = 1;
        if (v >= PSP_NOISE_SAT_LEVEL || v <= -PSP_NOISE_SAT_LEVEL) sat++;
        float x = (float)v / PSP_NOISE_FULL_SCALE;
        dc_y = x - dc_x + DC_POLE * dc_y;
        dc_x = x;
        float y = s0[0] * dc_y + z00;
        z00 = s0[1] * dc_y - s0[3] * y + z01;
        z01 = s0[2] * dc_y - s0[4] * y;
        float u = s1[0] * y + z10;
        z10 = s1[1] * y - s1[3] * u + z11;
        z11 = s1[2] * y - s1[4] * u;
        float a = s2[0] * u + z20;
        z20 = s2[1] * u - s2[3] * a + z21;
        z21 = s2[2] * u - s2[4] * a;
        block_sum += a * a;
        if (++block_n == PSP_NOISE_BLOCK) {
            float ms = 2.0f * block_sum / PSP_NOISE_BLOCK;
            float lb = 10.0f * log10f(ms > 1e-30f ? ms : 1e-30f);
            if (lb > m->window_max) m->window_max = lb;
            sum += block_sum;
            block_sum = 0;
            block_n = 0;
        }
    }
    m->dc_x = dc_x; m->dc_y = dc_y;
    m->z[0][0] = z00; m->z[0][1] = z01; m->z[1][0] = z10; m->z[1][1] = z11; m->z[2][0] = z20; m->z[2][1] = z21;
    m->block_sum = block_sum;
    m->block_n = block_n;
    m->window_sum += sum;
    m->window_n += count;
    m->window_sat += sat;
}
int psp_noise_end_second(psp_noise *m, int healthy, float *dbfs) {
    int valid = healthy && m->window_nonzero && m->window_n >= PSP_NOISE_VALID_PER_S;
    m->cur.received += m->window_n;
    m->cur.saturated += m->window_sat;
    if (valid) {
        double sum = m->window_sum + m->block_sum;
        double ms = 2.0 * sum / m->window_n;
        float level = (float)(10.0 * log10(ms > 1e-30 ? ms : 1e-30));
        if (dbfs) *dbfs = level;
        m->cur.sum_sq += sum;
        m->cur.n += m->window_n;
        m->cur.valid_s++;
        float peak = isfinite(m->window_max) ? m->window_max : level;
        if (peak > m->cur.lmax_db) m->cur.lmax_db = peak;
    } else if (dbfs) *dbfs = NAN;
    clear_window(m);
    return valid;
}
psp_noise_sums psp_noise_take(psp_noise *m) {
    psp_noise_sums out = m->cur;
    memset(&m->cur, 0, sizeof m->cur);
    m->cur.lmax_db = -INFINITY;
    clear_window(m);
    return out;
}
psp_noise_values psp_noise_values_of(const psp_noise_sums *s, float cal_db, uint16_t interval_s) {
    psp_noise_values v;
    v.valid_s = s->valid_s > interval_s ? interval_s : s->valid_s;
    v.sat_frac = s->received ? (float)s->saturated / s->received : 0;
    if (!s->n || !v.valid_s) { v.laeq = v.lafmax = NAN; return v; }
    double ms = 2.0 * s->sum_sq / s->n;
    v.laeq = (float)(10.0 * log10(ms > 1e-30 ? ms : 1e-30)) + cal_db;
    v.lafmax = isfinite(s->lmax_db) ? s->lmax_db + cal_db : v.laeq;
    return v;
}
