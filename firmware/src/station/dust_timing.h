// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once

namespace dust_timing {
constexpr unsigned period_us = 10000;
constexpr unsigned counts = 8192; // 13-bit LEDC timer
constexpr unsigned led_on_us = 320;
constexpr unsigned optical_sample_us = 280;
// adc1_get_raw() includes driver overhead and conversion time. On the station
// a call starting at 280 us took 42 us and finished after the LED switched off.
// Request the conversion 20 us earlier, without lengthening the LED pulse.
constexpr unsigned request_us = optical_sample_us - 20;
constexpr unsigned to_ticks(unsigned us) {
    return (us * counts + period_us / 2) / period_us;
}
constexpr unsigned pulse_ticks = to_ticks(led_on_us);
constexpr unsigned request_ticks = to_ticks(request_us);
constexpr unsigned request_window_ticks = 3;
constexpr unsigned max_call_us = led_on_us - request_us;

constexpr bool in_window(unsigned phase) {
    return phase >= request_ticks && phase <= request_ticks + request_window_ticks;
}

// The entire ADC transaction must finish before the falling edge. Do not
// accept a stalled/wrapped timer or a delayed return as a valid optical sample.
constexpr bool conversion_valid(unsigned before, unsigned after, unsigned elapsed_us) {
    return in_window(before) && after > before && after < pulse_ticks &&
           elapsed_us > 0 && elapsed_us <= max_call_us;
}
} // namespace dust_timing
