// SPDX-License-Identifier: AGPL-3.0-or-later
// SPEC §7.4 counter reservation; T-19 in firmware/test/test_algos.
#include "psp_counter.h"

int psp_counter_boot(psp_counter *c, uint32_t stored_res) {
    if (stored_res > UINT32_MAX - PSP_COUNTER_BLOCK) return -1;
    c->next = stored_res + 1;
    c->res = stored_res + PSP_COUNTER_BLOCK;
    return 1;
}

int psp_counter_take(psp_counter *c, uint32_t *out) {
    int persist = 0;
    if (c->next == 0) return -1;
    if (c->next > c->res) {
        if (c->res > UINT32_MAX - PSP_COUNTER_BLOCK) return -1;
        c->res += PSP_COUNTER_BLOCK;
        persist = 1;
    }
    *out = c->next++;
    return persist;
}

int psp_counter_boot_persist(psp_counter *c, uint32_t stored_res, psp_counter_persist_fn persist, void *context) {
    psp_counter next;
    if (psp_counter_boot(&next, stored_res) < 0 || !persist(next.res, context)) return 0;
    *c = next;
    return 1;
}
int psp_counter_take_persist(psp_counter *c, uint32_t *out, psp_counter_persist_fn persist, void *context) {
    psp_counter next = *c;
    uint32_t value;
    int required = psp_counter_take(&next, &value);
    if (required < 0 || (required && !persist(next.res, context))) return 0;
    *c = next;
    *out = value;
    return 1;
}
