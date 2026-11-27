// SPDX-License-Identifier: AGPL-3.0-or-later
// D-06 sealed envelope (SPEC §4.6, SHOULD, F-09).
#include "pasport_core.h"
#include "psp_internal.h"

#include "monocypher.h"

void psp_seal(const uint8_t packet[PSP_PACKET_LEN], const uint8_t wallet_pub[PSP_PUB_LEN],
              const uint8_t eph_sk[32], const uint8_t nonce[24], uint8_t envelope[PSP_ENVELOPE_LEN]) {
    uint8_t eph_pub[32], shared[32], key[32], key_input[96];
    crypto_x25519_public_key(eph_pub, eph_sk);
    crypto_x25519(shared, eph_sk, wallet_pub);
    memcpy(key_input, shared, 32);
    memcpy(key_input + 32, eph_pub, 32);
    memcpy(key_input + 64, wallet_pub, 32);
    crypto_blake2b(key, sizeof key, key_input, sizeof key_input);

    memcpy(envelope, "PSE1", 4);
    memcpy(envelope + 4, packet + PSP_OFF_PKT_DEVICE_ID, PSP_DEVICE_ID_LEN);
    memcpy(envelope + 12, eph_pub, 32);
    memcpy(envelope + 44, nonce, 24);
    // ciphertext at 68..197, tag at 198..213; aad = bytes 0..11
    crypto_aead_lock(envelope + 68, envelope + 68 + PSP_PACKET_LEN, key, nonce, envelope, 12, packet, PSP_PACKET_LEN);

    crypto_wipe(shared, sizeof shared);
    crypto_wipe(key, sizeof key);
    crypto_wipe(key_input, sizeof key_input);
}
