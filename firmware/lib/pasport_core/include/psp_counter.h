// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The packet counter with block reservation (SPEC §7.4). The caller persists `res` (NVS `ctr_res`) whenever a
// function returns 1. After a restart the first counter is ≡ 1 (mod 64), so A-05 can tell a restart from lost
// packets, and flash is written once per 64 packets. Pure C99.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PSP_COUNTER_BLOCK 64u

typedef struct {
    uint32_t next;  // the next counter to hand out
    uint32_t res;   // upper bound of the reserved block (inclusive)
} psp_counter;

// At start: next = ctr_res + 1; ctr_res += 64. Returns 1 (persist res), or -1 on exhaustion.
int psp_counter_boot(psp_counter *c, uint32_t stored_res);

// Before every signature: if next > res, res += 64 and returns 1 (persist res); otherwise 0.
// On success *out = next++; on exhaustion returns -1 without changing state or output.
int psp_counter_take(psp_counter *c, uint32_t *out);

// Transactional adapters: never publish a counter/state until required reservation was committed.
typedef int (*psp_counter_persist_fn)(uint32_t reservation, void *context);
int psp_counter_boot_persist(psp_counter *c, uint32_t stored_res, psp_counter_persist_fn persist, void *context);
int psp_counter_take_persist(psp_counter *c, uint32_t *out, psp_counter_persist_fn persist, void *context);

#ifdef __cplusplus
}
#endif
