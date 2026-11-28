// SPDX-License-Identifier: AGPL-3.0-or-later
// GP2Y1010AU0F: hardware PWM keeps the LED pulse width independent of Wi-Fi and DHT scheduling.
#include <Arduino.h>
#include <driver/adc.h>
#include <driver/ledc.h>
#include <esp_adc_cal.h>
#include <soc/ledc_reg.h>
#include "config.h"
#include "dust.h"

static_assert(PIN_DUST_VO == 34, "GPIO34 is ESP32 ADC1 channel 6");
static constexpr adc1_channel_t channel = ADC1_CHANNEL_6;
static constexpr unsigned cycle = 8192;  // timer counts in 10 ms
static constexpr unsigned pulse = 262;   // 320 us
static constexpr unsigned sample = 229;  // 280 us
static esp_adc_cal_characteristics_t calibration;
static bool ready;

bool dust_begin() {
    ready = false;
    pinMode(PIN_DUST_DRIVE, OUTPUT);
    digitalWrite(PIN_DUST_DRIVE, LOW);
    if (adc1_config_width(ADC_WIDTH_BIT_12) != ESP_OK ||
        adc1_config_channel_atten(channel, ADC_ATTEN_DB_12) != ESP_OK) return false;
    esp_adc_cal_characterize(ADC_UNIT_1, ADC_ATTEN_DB_12, ADC_WIDTH_BIT_12, 1100, &calibration);
    adc1_get_raw(channel);  // prime the ADC before the first timed sample

    ledc_timer_config_t timer = {};
    timer.speed_mode = LEDC_HIGH_SPEED_MODE;
    timer.duty_resolution = LEDC_TIMER_13_BIT;
    timer.timer_num = LEDC_TIMER_0;
    timer.freq_hz = 100;
    timer.clk_cfg = LEDC_USE_APB_CLK;
    if (ledc_timer_config(&timer) != ESP_OK) return false;
    ledc_channel_config_t led = {};
    led.gpio_num = PIN_DUST_DRIVE;
    led.speed_mode = timer.speed_mode;
    led.channel = LEDC_CHANNEL_0;
    led.timer_sel = timer.timer_num;
    led.duty = pulse;
    ready = ledc_channel_config(&led) == ESP_OK;
    return ready;
}

static unsigned phase() {
    return REG_GET_FIELD(LEDC_HSTIMER0_VALUE_REG, LEDC_HSTIMER0_CNT);
}

int dust_read_mv() {
    if (!ready) return -1;
    const uint32_t start = micros();
    // Give a preempted task up to three more pulses. Never let a late ADC read look valid.
    while (micros() - start < 40000) {
        const unsigned before = phase();
        if (before >= sample && before <= sample + 3) {
            const uint32_t started = micros();
            const int raw = adc1_get_raw(channel);
            const unsigned after = phase();
            if (after < before || after >= pulse || micros() - started > 40) continue;
            // Retry an invalid conversion on the next pulse instead of dropping this reading immediately.
            if (raw > 0 && raw < 4095) {
                const uint32_t mv = esp_adc_cal_raw_to_voltage(raw, &calibration);
                // ESP-IDF's recommended calibrated range for the classic ESP32 at maximum attenuation.
                if (mv >= 150 && mv <= 2450) return 2 * mv;  // equal upper/lower resistors on Vo
            }
            vTaskDelay(pdMS_TO_TICKS(1) + 1);
        }
        const unsigned remaining = (cycle + sample - before) % cycle;
        if (remaining > cycle / 4) vTaskDelay(1);
    }
    return -1;
}
