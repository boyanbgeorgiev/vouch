// SPDX-License-Identifier: AGPL-3.0-or-later
// SPEC §7.4 counter reservation; T-19 in firmware/test/test_algos.
#include "psp_counter.h"

int psp_counter_boot(psp_counter *c, uint32_t stored_res) {
    c->next = stored_res + 1;
    c->res = stored_res + PSP_COUNTER_BLOCK;
    return 1;
}

int psp_counter_take(psp_counter *c, uint32_t *out) {
    int persist = 0;
    if (c->next > c->res) {
        c->res += PSP_COUNTER_BLOCK;
        persist = 1;
    }
    *out = c->next++;
    return persist;
}
