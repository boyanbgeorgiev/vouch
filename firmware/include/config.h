// SPDX-License-Identifier: AGPL-3.0-or-later
// Device configuration (SPEC §7.7, §3.2, §3.3, spec/mqtt.md). Secrets are in secrets.h (gitignored).
#pragma once

#include "root_pub.h"  // ROOT_PUB, ROOT_KEY_ID (tools/provision.py init-root)

#define FW_VERSION "0.3.1"

#ifndef PSP_DEVICE_TYPE
#error "PSP_DEVICE_TYPE must be 1 (station) or 2 (badge); set by platformio.ini"
#endif

// Server. SETURL overrides it in NVS (`url`). The MQTT URI is derived from it: https://h → wss://h/mqtt.
#define PSP_DEFAULT_URL "https://passport.stampr.eu"
#define PSP_MQTT_PATH "/mqtt"
#define PSP_MQTT_USER "pasport-device"

// Transport for packets (spec/mqtt.md §5): 1 = MQTT over WSS, 0 = HTTPS POST (the fallback; one line).
#define PSP_USE_MQTT 1

// Badge: 1 = every packet leaves sealed for the paired wallet (F-09, D-06), so the relay never sees the values;
// nothing is sent before pairing. 0 = plain D-01 packets, the fallback if sealing fails on the board (one line).
#define PSP_SEAL 1

// Badge: the station whose latest packet is linked (F-08). Empty = no link (linked_hash is zeros). After the station
// is provisioned, SETSTATION <device_id> over the serial port sets it in NVS (`station`) without a rebuild.
#define STATION_ID ""

// Actual breadboard wiring: classic WROOM station, Waveshare S3-Zero badge. All numbers are raw GPIO.
#if PSP_DEVICE_TYPE == 1
#if !defined(CONFIG_IDF_TARGET_ESP32)
#error "The station wiring requires a classic ESP32-WROOM board"
#endif
#define PIN_BUTTON 0  // WROOM BOOT button
#define PIN_OW_TG 4
#define PIN_OW_TNWB 16  // assembled hub: wet-wick DS18B20
#define PIN_SDA 21
#define PIN_SCL 22
#define PIN_LED_GREEN 25
#define PIN_LED_YELLOW 26
#define PIN_LED_RED 27
#define PIN_BUZZER 33
#define PIN_DHT 14
#define PIN_DUST_DRIVE 32   // HIGH drives a separate NPN connected to Sharp pin 3
#define PIN_DUST_VO 34      // ADC1_CH6, after the 1:2 voltage divider
// No display is fitted. Set to 1 only after connecting an SSD1306 to GPIO21/22.
#ifndef PSP_HAS_OLED
#define PSP_HAS_OLED 0
#endif
#define OLED_ADDR 0x3C
#else
#if !defined(CONFIG_IDF_TARGET_ESP32S3)
#error "The badge wiring requires the Waveshare ESP32-S3-Zero profile"
#endif
#define PIN_RGB 21       // onboard WS2812 data
#define PIN_I2S_WS 5     // Zero pad 5
#define PIN_I2S_SCK 6    // Zero pad 6
#define PIN_I2S_SD 7     // Zero pad 7
// SPEC §3.3: some ESP-IDF 4.x versions swap left and right. If the samples are only zeros, set this to 1
// (RIGHT), or write NVS `i2s_ch` = 1, which wins over this default.
#define I2S_CHANNEL_DEFAULT 0  // 0 = LEFT (L/R to GND), 1 = RIGHT
#endif
