// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once

#include <math.h>
#include <stdint.h>

struct StationInterval {
    uint32_t k, gen;
    uint16_t duration;
    bool partial;
    double sum[4];
    uint16_t n[4];
};

// Both station tasks use this accumulator under the station mutex.
struct StationIntervals {
    StationInterval current{}, closed{};
    bool closed_ready = false;

    void reset() {
        current = {};
        closed_ready = false;
    }

    void roll(uint32_t k, uint32_t gen, uint16_t duration) {
        if (!current.duration || current.gen != gen || current.duration != duration || k < current.k) {
            reset();
            current = {k, gen, duration, true, {}, {}};
        } else if (k > current.k) {
            if (!current.partial) {
                closed = current;
                closed_ready = true;
            }
            current = {k, gen, duration, k != current.k + 1, {}, {}};
        }
    }

    // A conversion started in the preceding interval or clock generation must never count in this one.
    void add(uint32_t k, uint32_t gen, uint16_t duration, const float v[4]) {
        if (!current.duration || current.k != k || current.gen != gen || current.duration != duration) return;
        for (int i = 0; i < 4; ++i) {
            if (!isfinite(v[i])) continue;
            current.sum[i] += v[i];
            ++current.n[i];
        }
    }

    bool take(StationInterval &out) {
        if (!closed_ready) return false;
        out = closed;
        closed_ready = false;
        return true;
    }
};
