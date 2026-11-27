// SPDX-License-Identifier: AGPL-3.0-or-later
// F-08 linked_hash (SPEC §4.1); tests in firmware/test/test_core (KAT B1 → P1) and test_algos (the window).
#include <string.h>

#include "psp_link.h"

int psp_link_hash(const uint8_t *station, uint32_t badge_time, uint16_t interval_s, uint8_t out[PSP_HASH_LEN]) {
    psp_packet_fields f;
    memset(out, 0, PSP_HASH_LEN);
    if (!station || psp_packet_parse(station, &f) != PSP_OK || f.type != PSP_TYPE_STATION) return 0;
    if (f.time > badge_time || badge_time - f.time > 3u * interval_s) return 0;
    psp_packet_hash(station, out);
    return 1;
}
