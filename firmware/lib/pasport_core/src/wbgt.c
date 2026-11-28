// SPDX-License-Identifier: AGPL-3.0-or-later
// A-01..A-04 (SPEC §6.1–6.4). Mirrors server/pasport_server/core/wbgt.py; the numeric vectors of §12.2 are in
// firmware/test/test_algos.
#include "psp_wbgt.h"

#include <math.h>
#include <string.h>

#define REST_M 115.0
#define YELLOW_BAND_C 1.0  // our choice, not a standard (§6.4)
#define HYSTERESIS_C 0.3

static const char *const WL_NAMES[PSP_WL_COUNT] = {"rest", "light", "moderate", "heavy", "very_heavy"};
static const double WL_M[PSP_WL_COUNT] = {115, 180, 300, 415, 520};
static const char *const CL_NAMES[PSP_CL_COUNT] = {"work", "coveralls", "sms", "polyolefin", "double", "vapor"};
static const double CL_CAV[PSP_CL_COUNT] = {0.0, 0.0, 0.5, 1.0, 3.0, 11.0};
static const char *const ST_NAMES[] = {"GREY", "GREEN", "YELLOW", "RED", "BLACK"};

int psp_workload_parse(const char *name) {
    for (int i = 0; i < PSP_WL_COUNT; i++)
        if (name && strcmp(name, WL_NAMES[i]) == 0) return i;
    return -1;
}

int psp_clothing_parse(const char *name) {
    for (int i = 0; i < PSP_CL_COUNT; i++)
        if (name && strcmp(name, CL_NAMES[i]) == 0) return i;
    return -1;
}

const char *psp_workload_name(psp_workload w) { return (unsigned)w < PSP_WL_COUNT ? WL_NAMES[w] : "?"; }
const char *psp_clothing_name(psp_clothing c) { return (unsigned)c < PSP_CL_COUNT ? CL_NAMES[c] : "?"; }
const char *psp_state_name(psp_state s) { return (unsigned)s <= PSP_ST_BLACK ? ST_NAMES[s] : "?"; }
double psp_workload_m(psp_workload w) { return (unsigned)w < PSP_WL_COUNT ? WL_M[w] : NAN; }
double psp_clothing_cav(psp_clothing c) { return (unsigned)c < PSP_CL_COUNT ? CL_CAV[c] : NAN; }

double psp_wbgt(double tg, double tnwb, double ta, int outdoor) {
    if (!isfinite(tg) || !isfinite(tnwb) || !isfinite(ta)) return NAN;
    if (outdoor) return 0.7 * tnwb + 0.2 * tg + 0.1 * ta;
    return 0.7 * tnwb + 0.3 * tg;
}

static void coeffs(int acclimatized, double *a, double *b) {
    if (acclimatized) { *a = 56.7; *b = 11.5; }
    else { *a = 59.9; *b = 14.1; }
}

double psp_wbgt_limit(double m, int acclimatized) {
    double a, b;
    coeffs(acclimatized, &a, &b);
    return a - b * log10(m);
}

double psp_work_fraction(double w_eff, double m, int acclimatized) {
    double a, b;
    coeffs(acclimatized, &a, &b);
    return (pow(10.0, (a - w_eff) / b) - REST_M) / (m - REST_M);
}

int psp_work_minutes(double f) {
    if (f >= 1.0) return 60;
    double m = floor(60.0 * f / 5.0) * 5.0;
    if (m < 0) return 0;
    if (m > 60) return 60;
    return (int)m;
}

// A-04 steps 3–7 without hysteresis.
static psp_state classify(double w_eff, double m, int acclimatized, int *work) {
    *work = psp_work_minutes(psp_work_fraction(w_eff, m, acclimatized));
    if (w_eff >= psp_wbgt_limit(REST_M, acclimatized) || *work < 5) { *work = 0; return PSP_ST_BLACK; }
    double l = psp_wbgt_limit(m, acclimatized);
    if (w_eff > l) return PSP_ST_RED;
    *work = 60;
    if (w_eff > l - YELLOW_BAND_C) return PSP_ST_YELLOW;
    return PSP_ST_GREEN;
}

psp_status psp_status_eval(double w5, psp_workload w, psp_clothing c, int acclimatized,
                           double demo_offset_c, int fresh, psp_state previous) {
    psp_status s = {PSP_ST_GREY, NAN, 0};
    if (!fresh || isnan(w5) || (unsigned)w >= PSP_WL_COUNT || (unsigned)c >= PSP_CL_COUNT) return s;
    double m = WL_M[w];
    s.w_eff = w5 + CL_CAV[c] + demo_offset_c;
    s.state = classify(s.w_eff, m, acclimatized, &s.work_min);
    if (previous != PSP_ST_GREY && s.state < previous) {
        // towards a lighter state only when W_eff is at least 0.3 °C under the threshold
        s.state = classify(s.w_eff + HYSTERESIS_C, m, acclimatized, &s.work_min);
    }
    return s;
}

int psp_is_fresh(uint32_t now, uint32_t last_valid_time, uint16_t interval_s) {
    if (last_valid_time == 0 || now < last_valid_time) return last_valid_time != 0;
    return (now - last_valid_time) <= 3u * interval_s;
}

void psp_w5_reset(psp_w5 *w) { memset(w, 0, sizeof *w); }

void psp_w5_add(psp_w5 *w, double wbgt) {
    if (isnan(wbgt)) return;
    w->v[w->head] = wbgt;
    w->head = (uint8_t)((w->head + 1) % 5);
    if (w->n < 5) w->n++;
}

double psp_w5_value(const psp_w5 *w) {
    if (w->n == 0) return NAN;
    double sum = 0;
    for (uint8_t i = 0; i < w->n; i++) sum += w->v[i];
    return sum / w->n;
}
