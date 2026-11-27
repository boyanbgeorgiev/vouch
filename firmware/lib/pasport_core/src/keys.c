// SPDX-License-Identifier: AGPL-3.0-or-later
// Key derivation and context-prefixed Ed25519 (SPEC §4.3). Only crypto_ed25519_* (SHA-512), never crypto_eddsa_*.
#include "pasport_core.h"
#include "psp_internal.h"

#include "monocypher.h"
#include "optional/monocypher-ed25519.h"

void psp_key_from_seed(const uint8_t seed[PSP_SEED_LEN], uint8_t secret_key[PSP_SECRET_KEY_LEN],
                       uint8_t pub[PSP_PUB_LEN]) {
    uint8_t copy[PSP_SEED_LEN];
    memcpy(copy, seed, sizeof copy);  // crypto_ed25519_key_pair wipes its seed argument
    crypto_ed25519_key_pair(secret_key, pub, copy);
    crypto_wipe(copy, sizeof copy);
}

void psp_wipe(void *secret, size_t size) { crypto_wipe(secret, size); }

int psp_ctx_check(const char ctx[8], const uint8_t body[66], const uint8_t sig[64], const uint8_t pub[32]) {
    uint8_t msg[8 + PSP_BODY_LEN];
    memcpy(msg, ctx, 8);
    memcpy(msg + 8, body, PSP_BODY_LEN);
    return crypto_ed25519_check(sig, pub, msg, sizeof msg);  // 0 = valid
}
