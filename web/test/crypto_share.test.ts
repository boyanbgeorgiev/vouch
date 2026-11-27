// SPDX-License-Identifier: AGPL-3.0-or-later
// D-05 share and D-06 sealed envelope against spec/vectors.json (§12.1), plus the share URL of D-07.
import { describe, expect, it } from "vitest";
import V from "../../spec/vectors.json";
import { bytesToBase64Url, bytesToHex, hexToBytes, utf8ToBytes } from "../src/core/bytes";
import { openSealed, sealKey, sealPacket, walletPublicKey } from "../src/core/seal";
import { openShare, parseShareFragment, sealShare, ShareError, shareUrl } from "../src/core/share";
import { sha256 } from "@noble/hashes/sha256";
import { x25519 } from "@noble/curves/ed25519";

const h = hexToBytes;

describe("D-05 share", () => {
  const key = h(V.d05.key.seed);
  const nonce = h(V.d05.nonce.first_24_of_sha256);

  it("the KAT key and nonce come from their labels; the envelope matches byte for byte", async () => {
    expect(bytesToHex(sha256(utf8ToBytes(V.d05.key.label)))).toBe(V.d05.key.seed);
    expect(bytesToBase64Url(key)).toBe(V.d05.key.b64url);
    expect(bytesToHex(sha256(utf8ToBytes(V.d05.nonce.label)).slice(0, 24))).toBe(V.d05.nonce.first_24_of_sha256);
    const env = await sealShare(V.d05.plaintext, key, { nonce, gzip: false });
    expect(bytesToHex(env)).toBe(V.d05.envelope);
    expect(await openShare(h(V.d05.envelope), key)).toBe(V.d05.plaintext);
  });

  it("gzip round-trips; a wrong key, a changed byte or a changed flag fail (E-11)", async () => {
    const text = JSON.stringify({ fmt: "pasport.bundle.v1", note: "дълъг текст ".repeat(200) });
    const env = await sealShare(text, key, { gzip: true });
    expect(env[4]).toBe(1);
    expect(env.length).toBeLessThan(text.length);
    expect(await openShare(env, key)).toBe(text);
    await expect(openShare(env, new Uint8Array(32))).rejects.toBeInstanceOf(ShareError);
    const bad = env.slice();
    bad[40] = bad[40]! ^ 1;
    await expect(openShare(bad, key)).rejects.toBeInstanceOf(ShareError);
    const flag = h(V.d05.envelope);
    flag[4] = 1; // aad covers the flags
    await expect(openShare(flag, key)).rejects.toBeInstanceOf(ShareError);
  });

  it("the share URL keeps the key after # and reads back", () => {
    const shareId = bytesToBase64Url(new Uint8Array(16).fill(7));
    const url = shareUrl("https://passport.stampr.eu/", shareId, key);
    expect(url).toBe(`https://passport.stampr.eu/v#s=${shareId}&k=${V.d05.key.b64url}`);
    expect(url.length).toBeLessThan(140);
    const parsed = parseShareFragment(new URL(url).hash);
    expect(parsed?.shareId).toBe(shareId);
    expect(bytesToHex(parsed!.key)).toBe(V.d05.key.seed);
    expect(parseShareFragment("#s=short&k=x")).toBeNull();
  });
});

describe("D-06 sealed envelope (F-09)", () => {
  const d = V.d06;
  const walletSk = h(d.wallet_sk.seed);
  const ephSk = h(d.eph_sk.seed);
  const nonce = h(d.nonce.first_24_of_sha256);
  const B1 = h(V.packets.B1.hex);

  it("keys, shared secret and key match the KAT", () => {
    expect(bytesToHex(walletPublicKey(walletSk))).toBe(d.wallet_pub);
    expect(bytesToHex(x25519.getPublicKey(ephSk))).toBe(d.eph_pub);
    expect(bytesToHex(x25519.getSharedSecret(ephSk, h(d.wallet_pub)))).toBe(d.shared);
    expect(bytesToHex(sealKey(h(d.shared), h(d.eph_pub), h(d.wallet_pub)))).toBe(d.key);
  });

  it("seals B1 byte for byte and the wallet opens it", () => {
    const env = sealPacket(B1, h(d.wallet_pub), ephSk, nonce);
    expect(env.length).toBe(d.envelope_len);
    expect(bytesToHex(env)).toBe(d.envelope);
    expect(bytesToHex(env.slice(-16))).toBe(d.tag);
    expect(bytesToHex(sha256(env))).toBe(d.envelope_sha256);
    expect(bytesToHex(openSealed(env, walletSk))).toBe(V.packets.B1.hex);
  });

  it("another wallet or a changed routing id cannot open it", () => {
    const env = h(d.envelope);
    expect(() => openSealed(env, new Uint8Array(32).fill(9))).toThrow();
    const moved = env.slice();
    moved[5] = moved[5]! ^ 1; // device_id is in the aad
    expect(() => openSealed(moved, walletSk)).toThrow();
  });
});
