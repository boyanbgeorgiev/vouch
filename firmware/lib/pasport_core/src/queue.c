// SPDX-License-Identifier: AGPL-3.0-or-later
#include "psp_queue.h"
#include <string.h>
void psp_queue_init(psp_queue *q) { memset(q, 0, sizeof *q); }
void psp_queue_push(psp_queue *q, const uint8_t *packet) {
    if (q->count == PSP_QUEUE_LEN) {
        q->head = (q->head + 1) % PSP_QUEUE_LEN;
        q->count--;
        q->first_seq++;
        q->dropped++;
    }
    memcpy(q->data[(q->head + q->count) % PSP_QUEUE_LEN], packet, PSP_PACKET_LEN);
    q->count++;
}
size_t psp_queue_snapshot(const psp_queue *q, uint8_t *out, size_t max, uint64_t *through) {
    size_t n = q->count < max ? q->count : max;
    for (size_t i = 0; i < n; i++) memcpy(out + i * PSP_PACKET_LEN, q->data[(q->head + i) % PSP_QUEUE_LEN], PSP_PACKET_LEN);
    *through = q->first_seq + n;
    return n;
}
void psp_queue_ack(psp_queue *q, uint64_t through) {
    if (through <= q->first_seq) return;
    uint64_t distance = through - q->first_seq;
    size_t n = distance < q->count ? (size_t)distance : q->count;
    q->head = (q->head + n) % PSP_QUEUE_LEN;
    q->first_seq += n;
    q->count -= n;
}
void psp_queue_clear(psp_queue *q) {
    q->first_seq += q->count;
    q->head = q->count = 0;
}
