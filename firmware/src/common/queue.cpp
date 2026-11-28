// SPDX-License-Identifier: AGPL-3.0-or-later
#include "app.h"
#include "psp_queue.h"
static psp_queue s_queue;
static SemaphoreHandle_t s_lock;
void q_init() {
    s_lock = xSemaphoreCreateMutex();
    configASSERT(s_lock);
    psp_queue_init(&s_queue);
}
void q_push(const uint8_t p[PSP_PACKET_LEN]) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool full = s_queue.count == PSP_QUEUE_LEN;
    psp_queue_push(&s_queue, p);
    uint32_t dropped = s_queue.dropped;
    xSemaphoreGive(s_lock);
    if (full) LOGW("queue", "full: %lu records lost so far", (unsigned long)dropped);
}
size_t q_snapshot(uint8_t *out, size_t max_records, uint64_t *through) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    size_t n = psp_queue_snapshot(&s_queue, out, max_records, through);
    xSemaphoreGive(s_lock);
    return n;
}
void q_ack(uint64_t through) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    psp_queue_ack(&s_queue, through);
    xSemaphoreGive(s_lock);
}
void q_clear() {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    psp_queue_clear(&s_queue);
    xSemaphoreGive(s_lock);
}
size_t q_count() {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    size_t n = s_queue.count;
    xSemaphoreGive(s_lock);
    return n;
}
