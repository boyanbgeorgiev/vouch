// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once

#include <stdint.h>

// ESP32-S3 ADC1, 12 bits. Scale to the signed 24-bit domain of the existing A-weighting filter.
// Its DC-blocking stage removes the residual offset of the external bias network.
constexpr int32_t adc_to_pcm24(uint16_t raw) {
    return (int32_t(raw) - 2048) * 4096;
}

struct AdcWindow {
    uint32_t count = 0;
    uint64_t sum = 0;
    uint16_t minimum = 4095;
    uint16_t maximum = 0;

    void add(uint16_t value) {
        ++count;
        sum += value;
        if (value < minimum) minimum = value;
        if (value > maximum) maximum = value;
    }
    void merge(const AdcWindow &other) {
        if (!other.count) return;
        count += other.count;
        sum += other.sum;
        if (other.minimum < minimum) minimum = other.minimum;
        if (other.maximum > maximum) maximum = other.maximum;
    }
    uint16_t mean() const {
        return count ? sum / count : 0;
    }
    // Catch a flat or rail-biased input, including obvious wiring faults. A biased but disconnected
    // input can still pick up noise, so actual microphone response must be verified on the bench.
    bool usable() const {
        return count && maximum > minimum && mean() >= 128 && mean() <= 3967;
    }
};

inline bool sound_calibration_usable(bool explicit_analog_cal, bool uncalibrated, int16_t stored, int16_t certified) {
    return explicit_analog_cal && !uncalibrated && stored == certified;
}
