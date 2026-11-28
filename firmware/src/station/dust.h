// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once
#include <stdint.h>

bool dust_begin();
struct DustDiagnostics {
    const char *init_stage = "not_sampled";
    int init_error = 0;
    uint32_t phase_min = UINT32_MAX, phase_max = 0;
    unsigned attempts = 0, late = 0, rail = 0, range = 0;
    int raw = -1, adc_mv = -1;
    unsigned before = 0, after = 0;
    uint32_t elapsed_us = 0;
};
// Returns sensor-side Vo in mV, or -1 for an unavailable, clipped or mistimed sample.
int dust_read_mv(DustDiagnostics &diagnostics);
struct DustReading {
    uint32_t time;
    int mv;
    int zero_mv;  // 0 until a clean-air baseline is set
};
DustReading station_dust_latest();
