// SPDX-License-Identifier: AGPL-3.0-or-later
// GP2Y1010AU0F: hardware PWM keeps the LED pulse width independent of Wi-Fi and DHT scheduling.
#include <Arduino.h>
#include <driver/adc.h>
#include <driver/ledc.h>
#include <esp_adc_cal.h>
#include <soc/ledc_reg.h>
#include "config.h"
#include "dust.h"
#include "dust_timing.h"

static_assert(PIN_DUST_VO == 34, "GPIO34 is ESP32 ADC1 channel 6");
static constexpr adc1_channel_t channel = ADC1_CHANNEL_6;
static constexpr unsigned cycle = dust_timing::counts;
static constexpr unsigned pulse = dust_timing::pulse_ticks;
static constexpr unsigned sample = dust_timing::request_ticks;
static esp_adc_cal_characteristics_t calibration;
static bool ready;
static const char *init_stage = "not_initialized";
static esp_err_t init_error = ESP_OK;

bool dust_begin() {
    ready = false;
    pinMode(PIN_DUST_DRIVE, OUTPUT);
    digitalWrite(PIN_DUST_DRIVE, LOW);
    init_stage = "adc_width";
    if ((init_error = adc1_config_width(ADC_WIDTH_BIT_12)) != ESP_OK) return false;
    init_stage = "adc_atten";
    if ((init_error = adc1_config_channel_atten(channel, ADC_ATTEN_DB_12)) != ESP_OK) return false;
    esp_adc_cal_characterize(ADC_UNIT_1, ADC_ATTEN_DB_12, ADC_WIDTH_BIT_12, 1100, &calibration);
    adc1_get_raw(channel);  // prime the ADC before the first timed sample

    ledc_timer_config_t timer = {};
    timer.speed_mode = LEDC_HIGH_SPEED_MODE;
    timer.duty_resolution = LEDC_TIMER_13_BIT;
    timer.timer_num = LEDC_TIMER_0;
    timer.freq_hz = 1000000u / dust_timing::period_us;
    timer.clk_cfg = LEDC_USE_APB_CLK;
    init_stage = "pwm_timer";
    if ((init_error = ledc_timer_config(&timer)) != ESP_OK) return false;
    ledc_channel_config_t led = {};
    led.gpio_num = PIN_DUST_DRIVE;
    led.speed_mode = timer.speed_mode;
    led.channel = LEDC_CHANNEL_0;
    led.timer_sel = timer.timer_num;
    led.duty = pulse;
    init_stage = "pwm_channel";
    if ((init_error = ledc_channel_config(&led)) != ESP_OK) return false;
    init_stage = "ok";
    ready = true;
    return true;
}

static unsigned phase() {
    return REG_GET_FIELD(LEDC_HSTIMER0_VALUE_REG, LEDC_HSTIMER0_CNT);
}

static void observe_phase(DustDiagnostics &d, unsigned p) {
    if (p < d.phase_min) d.phase_min = p;
    if (p > d.phase_max) d.phase_max = p;
}

int dust_read_mv(DustDiagnostics &d) {
    d = DustDiagnostics{};
    d.init_stage = init_stage;
    d.init_error = init_error;
    if (!ready) return -1;
    // Keep the ADC powered for the short retry window instead of cycling power on each conversion.
    // This reduces the latency/settling work in the narrow, hardware-timed optical pulse.
    adc_power_acquire();
    adc1_get_raw(channel);
    int result = -1;
    const uint32_t start = micros();
    // Give a preempted task up to three more pulses. Never let a late ADC read look valid.
    while (micros() - start < 40000) {
        const unsigned before = phase();
        if (dust_timing::in_window(before)) {
            const uint32_t started = micros();
            const int raw = adc1_get_raw(channel);
            const unsigned after = phase();
            const uint32_t elapsed = micros() - started;
            // Instrument only after capturing the timing; diagnostic values are not published as readings.
            ++d.attempts;
            d.raw = raw;
            d.before = before;
            d.after = after;
            d.elapsed_us = elapsed;
            observe_phase(d, before);
            observe_phase(d, after);
            d.adc_mv = raw > 0 && raw < 4095 ? (int)esp_adc_cal_raw_to_voltage(raw, &calibration) : -1;
            if (!dust_timing::conversion_valid(before, after, elapsed)) {
                ++d.late;
            } else if (raw <= 0 || raw >= 4095) {
                ++d.rail;
            } else if (d.adc_mv < 150 || d.adc_mv > 2450) {
                ++d.range;
            } else {
                result = 2 * d.adc_mv; // equal upper/lower resistors on Vo
                break;
            }
            // Skip to the next pulse rather than retrying within this one.
            vTaskDelay(pdMS_TO_TICKS(1) + 1);
        } else {
            observe_phase(d, before);
        }
        const unsigned remaining = (cycle + sample - before) % cycle;
        if (remaining > cycle / 4) vTaskDelay(1);
    }
    adc_power_release();
    return result;
}
