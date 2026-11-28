// SPDX-License-Identifier: AGPL-3.0-or-later
#pragma once
#include <stddef.h>
#include <stdint.h>
#include "pasport_core.h"
#ifdef __cplusplus
extern "C" {
#endif
#define PSP_QUEUE_LEN 256
// Callers serialize access. Sequence tokens never refer to newly enqueued records.
typedef struct {
    uint8_t data[PSP_QUEUE_LEN][PSP_PACKET_LEN];
    size_t head, count;
    uint64_t first_seq;
    uint32_t dropped;
} psp_queue;
void psp_queue_init(psp_queue *q);
void psp_queue_push(psp_queue *q, const uint8_t *packet);
size_t psp_queue_snapshot(const psp_queue *q, uint8_t *out, size_t max, uint64_t *through);
void psp_queue_ack(psp_queue *q, uint64_t through);
void psp_queue_clear(psp_queue *q);
#ifdef __cplusplus
}
#endif
