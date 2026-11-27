// SPDX-License-Identifier: AGPL-3.0-or-later
// The packet queue (SPEC §7.3): a ring of 256 × 130 B (33 KB). On overflow the oldest record is lost and
// counted; the server sees the gap in the counter as W-02. Only net_task removes records.
#include "app.h"

static uint8_t s_ring[PSP_QUEUE_LEN][PSP_PACKET_LEN];
static size_t s_head = 0, s_count = 0;
static uint32_t s_dropped = 0;
static SemaphoreHandle_t s_lock;

void q_init() { s_lock = xSemaphoreCreateMutex(); }

void q_push(const uint8_t p[PSP_PACKET_LEN]) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_count == PSP_QUEUE_LEN) {
        s_head = (s_head + 1) % PSP_QUEUE_LEN;
        s_count--;
        s_dropped++;
    }
    memcpy(s_ring[(s_head + s_count) % PSP_QUEUE_LEN], p, PSP_PACKET_LEN);
    s_count++;
    uint32_t dropped = s_dropped;
    xSemaphoreGive(s_lock);
    if (dropped && s_count == PSP_QUEUE_LEN) LOGW("queue", "full: %lu records lost so far", (unsigned long)dropped);
}

size_t q_peek(uint8_t *out, size_t max_records) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    size_t n = s_count < max_records ? s_count : max_records;
    for (size_t i = 0; i < n; i++) memcpy(out + i * PSP_PACKET_LEN, s_ring[(s_head + i) % PSP_QUEUE_LEN], PSP_PACKET_LEN);
    xSemaphoreGive(s_lock);
    return n;
}

void q_pop(size_t n) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (n > s_count) n = s_count;
    s_head = (s_head + n) % PSP_QUEUE_LEN;
    s_count -= n;
    xSemaphoreGive(s_lock);
}

size_t q_count() { return s_count; }
uint32_t q_dropped() { return s_dropped; }
