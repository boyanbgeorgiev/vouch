// SPDX-License-Identifier: AGPL-3.0-or-later
//
// F-08: the badge's linked_hash (SPEC §4.1). Pure C99.
#pragma once

#include <stdint.h>

#include "pasport_core.h"

#ifdef __cplusplus
extern "C" {
#endif

// linked_hash for a badge packet whose interval starts at `badge_time`: SHA-256 of the whole `station` packet if
// it is a type-1 packet with time in [badge_time − 3 · interval_s, badge_time]. Otherwise (NULL, not a station
// packet, too old, newer than the badge interval) 32 zero bytes. Returns 1 when linked, 0 for zeros.
int psp_link_hash(const uint8_t *station, uint32_t badge_time, uint16_t interval_s, uint8_t out[PSP_HASH_LEN]);

#ifdef __cplusplus
}
#endif
