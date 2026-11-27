// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A-01 WBGT, A-02 limits and clothing, A-03 work fraction, A-04 status (SPEC §6.1–6.4), in C for the
// station's local LEDs. The authoritative status per team is on the board (server); this is the same
// algorithm with the NVS defaults (wl, cl, ac). Pure C99, no Arduino. Not medical advice.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum { PSP_WL_REST = 0, PSP_WL_LIGHT, PSP_WL_MODERATE, PSP_WL_HEAVY, PSP_WL_VERY_HEAVY, PSP_WL_COUNT } psp_workload;
typedef enum { PSP_CL_WORK = 0, PSP_CL_COVERALLS, PSP_CL_SMS, PSP_CL_POLYOLEFIN, PSP_CL_DOUBLE, PSP_CL_VAPOR, PSP_CL_COUNT } psp_clothing;
typedef enum { PSP_ST_GREY = 0, PSP_ST_GREEN, PSP_ST_YELLOW, PSP_ST_RED, PSP_ST_BLACK } psp_state;

// Spec names ("moderate", "work", …) to enums; -1 if unknown.
int psp_workload_parse(const char *name);
int psp_clothing_parse(const char *name);
const char *psp_workload_name(psp_workload w);
const char *psp_clothing_name(psp_clothing c);
const char *psp_state_name(psp_state s);  // "GREY", "GREEN", "YELLOW", "RED", "BLACK"

double psp_workload_m(psp_workload w);    // metabolic rate M, W
double psp_clothing_cav(psp_clothing c);  // clothing adjustment, °C

// A-01. v0 = Tg, v1 = Tnwb, v2 = Ta of a station packet. NaN in any used input gives NaN.
double psp_wbgt(double tg, double tnwb, double ta, int outdoor);

// A-02: L = a − b·log10(M); (a, b) = (56.7, 11.5) acclimatized, (59.9, 14.1) not.
double psp_wbgt_limit(double m, int acclimatized);

// A-03: f = (10^((a − W_eff)/b) − 115) / (M − 115) and work_min = clamp(floor(60·f/5)·5, 0, 60).
double psp_work_fraction(double w_eff, double m, int acclimatized);
int psp_work_minutes(double f);

typedef struct {
    psp_state state;
    double w_eff;   // NaN when GREY
    int work_min;   // RED: minutes of work per hour; BLACK: 0; otherwise 60 (GREY: 0)
} psp_status;

// A-04 steps 1–7. `fresh` is step 1 (a valid packet within 3 · interval_s real seconds, see psp_is_fresh).
// `previous` is the last state, for the 0.3 °C hysteresis towards a lighter state (PSP_ST_GREY for none).
psp_status psp_status_eval(double w5, psp_workload w, psp_clothing c, int acclimatized,
                           double demo_offset_c, int fresh, psp_state previous);

// A-04 step 1: the last valid packet is at most 3 · interval_s real seconds old.
int psp_is_fresh(uint32_t now, uint32_t last_valid_time, uint16_t interval_s);

// W₅ of A-01: the mean of the last 5 valid (non-NaN) WBGT values.
typedef struct {
    double v[5];
    uint8_t n, head;
} psp_w5;

void psp_w5_reset(psp_w5 *w);
void psp_w5_add(psp_w5 *w, double wbgt);  // NaN is ignored
double psp_w5_value(const psp_w5 *w);      // NaN until the first valid value

#ifdef __cplusplus
}
#endif
