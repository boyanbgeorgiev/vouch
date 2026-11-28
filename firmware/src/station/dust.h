// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once
#include <stdint.h>

bool dust_begin();
// Returns sensor-side Vo in mV, or -1 for an unavailable, clipped or mistimed sample.
int dust_read_mv();
struct DustReading {
    uint32_t time;
    int mv;
    int zero_mv;  // 0 until a clean-air baseline is set
};
DustReading station_dust_latest();
