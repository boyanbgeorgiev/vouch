// SPDX-License-Identifier: AGPL-3.0-or-later
// GY-87 / HW-290: use the BMP180 on the main I2C bus. The other IMU chips need no configuration.
#include <Arduino.h>
#include <Wire.h>
#include <esp_task_wdt.h>
#include <math.h>

#include "app.h"
#include "environment.h"

static constexpr uint8_t ADDRESS = 0x77;
static constexpr uint8_t CHIP_ID = 0x55;

static portMUX_TYPE s_env_mux = portMUX_INITIALIZER_UNLOCKED;
static EnvironmentReading s_reading = {NAN, NAN};
static bool s_valid;
static uint32_t s_sample_ms;

static bool read_registers(uint8_t reg, uint8_t *data, size_t length) {
    Wire.beginTransmission(ADDRESS);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom(ADDRESS, length, true) != length) {
        while (Wire.available()) Wire.read();
        return false;
    }
    for (size_t i = 0; i < length; ++i) data[i] = Wire.read();
    return true;
}

static bool write_register(uint8_t reg, uint8_t value) {
    Wire.beginTransmission(ADDRESS);
    Wire.write(reg);
    Wire.write(value);
    return Wire.endTransmission() == 0;
}

static uint16_t be16(const uint8_t *p) {
    return uint16_t(p[0]) << 8 | p[1];
}

static bool read_calibration(Bmp180Calibration &c) {
    uint8_t id, raw[22];
    if (!read_registers(0xD0, &id, 1) || id != CHIP_ID ||
        !read_registers(0xAA, raw, sizeof raw)) return false;
    c = {int16_t(be16(raw)), int16_t(be16(raw + 2)), int16_t(be16(raw + 4)),
         be16(raw + 6), be16(raw + 8), be16(raw + 10), int16_t(be16(raw + 12)),
         int16_t(be16(raw + 14)), int16_t(be16(raw + 16)), int16_t(be16(raw + 18)),
         int16_t(be16(raw + 20))};
    return c.ac4 && c.ac5 && c.ac6 && c.ac4 != 65535 && c.ac5 != 65535 && c.ac6 != 65535;
}

static bool read_environment(const Bmp180Calibration &c, EnvironmentReading &out) {
    uint8_t raw[2];
    if (!write_register(0xF4, 0x2E)) return false;  // temperature
    vTaskDelay(pdMS_TO_TICKS(6) + 1);               // Bosch max 4.5 ms
    if (!read_registers(0xF6, raw, sizeof raw)) return false;
    uint16_t ut = be16(raw);
    if (!write_register(0xF4, 0x34)) return false;  // pressure, OSS=0
    vTaskDelay(pdMS_TO_TICKS(6) + 1);
    if (!read_registers(0xF6, raw, sizeof raw)) return false;
    return bmp180_compensate(c, ut, be16(raw), out);
}

static void environment_task(void *) {
    esp_task_wdt_add(nullptr);
    const bool bus_ready = Wire.begin(PIN_ENV_SDA, PIN_ENV_SCL, 100000);
    Wire.setTimeOut(50);
    Bmp180Calibration calibration{};
    bool found = false;
    bool was_good = false;
    bool first = true;
    for (;;) {
        esp_task_wdt_reset();
        if (!found && bus_ready) found = read_calibration(calibration);
        EnvironmentReading next = {NAN, NAN};
        const bool good = found && read_environment(calibration, next);
        if (!good) found = false;
        portENTER_CRITICAL(&s_env_mux);
        s_reading = next;
        s_valid = good;
        s_sample_ms = millis();
        portEXIT_CRITICAL(&s_env_mux);
        if (first || good != was_good) {
            if (good) LOGI("env", "BMP180 ready (I2C 0x77)");
            else LOGW("env", "BMP180 unavailable; check GPIO8/9, supply, address and chip ID");
        }
        first = false;
        was_good = good;
        vTaskDelay(pdMS_TO_TICKS(2000));
    }
}

void environment_start() {
    if (xTaskCreatePinnedToCore(environment_task, "environment", 4096, nullptr, 1, nullptr, 1) != pdPASS)
        LOGE("env", "cannot start environment task");
}

bool environment_latest(EnvironmentReading &reading) {
    portENTER_CRITICAL(&s_env_mux);
    reading = s_reading;
    bool valid = s_valid && millis() - s_sample_ms <= 5000;
    portEXIT_CRITICAL(&s_env_mux);
    return valid;
}
