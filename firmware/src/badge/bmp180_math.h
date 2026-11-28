// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once

#include <stdint.h>

struct Bmp180Calibration {
    int16_t ac1, ac2, ac3;
    uint16_t ac4, ac5, ac6;
    int16_t b1, b2, mb, mc, md;
};

struct EnvironmentReading {
    float temperature_c;
    float pressure_hpa;
};

// Bosch BMP180 compensation for OSS=0. Intermediate values are widened and checked before
// division/squaring, including when reading corrupted calibration coefficients.
inline bool bmp180_compensate(const Bmp180Calibration &c, uint16_t ut, uint16_t up,
                              EnvironmentReading &result) {
    if (!c.ac4 || !c.ac5 || !c.ac6 || c.ac4 == 65535 || c.ac5 == 65535 || c.ac6 == 65535) return false;
    if (!ut || ut == 65535 || !up || up == 65535) return false;

    int64_t x1 = ((int64_t(ut) - c.ac6) * c.ac5) >> 15;
    const int64_t denominator = x1 + c.md;
    if (!denominator) return false;
    int64_t x2 = int64_t(c.mc) * 2048 / denominator;
    const int64_t b5 = x1 + x2;
    const int64_t temp_tenths = (b5 + 8) >> 4;
    if (temp_tenths < -400 || temp_tenths > 850) return false;

    const int64_t b6 = b5 - 4000;
    const int64_t square = (b6 * b6) >> 12;
    x1 = (int64_t(c.b2) * square) >> 11;
    x2 = (int64_t(c.ac2) * b6) >> 11;
    const int64_t b3 = (int64_t(c.ac1) * 4 + x1 + x2 + 2) >> 2;
    x1 = (int64_t(c.ac3) * b6) >> 13;
    x2 = (int64_t(c.b1) * square) >> 16;
    const int64_t x3 = (x1 + x2 + 2) >> 2;
    const int64_t b4 = (int64_t(c.ac4) * (x3 + 32768)) >> 15;
    if (b4 <= 0 || up <= b3) return false;
    const int64_t b7 = (int64_t(up) - b3) * 50000;
    int64_t pressure_pa = b7 < 0x80000000LL ? (2 * b7) / b4 : (b7 / b4) * 2;
    // Valid raw estimates are comfortably inside this wider range. Bound the correction terms.
    if (pressure_pa < 10000 || pressure_pa > 150000) return false;
    x1 = pressure_pa >> 8;
    x1 = (x1 * x1 * 3038) >> 16;
    x2 = (-7357 * pressure_pa) >> 16;
    pressure_pa += (x1 + x2 + 3791) >> 4;
    if (pressure_pa < 30000 || pressure_pa > 110000) return false;

    result = {temp_tenths / 10.0f, pressure_pa / 100.0f};
    return true;
}
