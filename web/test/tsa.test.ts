// SPDX-License-Identifier: AGPL-3.0-or-later
// RFC 3161 token reading (K-04, F-27) on a real FreeTSA token; see fixtures/freetsa_mth_P1_P2_B1.json.
import { describe, expect, it } from "vitest";
import TSA from "./fixtures/freetsa_mth_P1_P2_B1.json";
import { base64UrlToBytes, bytesToBase64Url, bytesToHex } from "../src/core/bytes";
import { OID_SHA256, parseTimeStampResp } from "../src/core/tsa";

describe("RFC 3161 token", () => {
  const der = base64UrlToBytes(TSA.tsr);

  it("base64url round-trips without padding", () => {
    expect(bytesToBase64Url(der)).toBe(TSA.tsr);
  });

  it("reads the SHA-256 imprint and genTime of a real FreeTSA token", () => {
    const t = parseTimeStampResp(der);
    expect(t.hashAlgorithm).toBe(OID_SHA256);
    expect(bytesToHex(t.imprint)).toBe(TSA.hash);
    expect(t.genTime).toBe(TSA.gen_time);
    expect(t.serial).toMatch(/^[0-9a-f]+$/);
  });

  it("refuses a truncated token", () => {
    expect(() => parseTimeStampResp(der.slice(0, 200))).toThrow();
  });
});

import BTRUST from "./fixtures/btrust_mth_P1_P2_B1.json";
import DIGI from "./fixtures/digicert_mth_P1_P2_B1.json";
import { verifyTokenSignature } from "../src/core/tsa";
import { TSA_ROOTS } from "../src/core/tsa_roots";

describe("F-28 token signature and chain in the browser", () => {
  const free = base64UrlToBytes(TSA.tsr);
  const digi = base64UrlToBytes(DIGI.tsr);

  it("accepts real FreeTSA and DigiCert tokens against the embedded roots", async () => {
    expect(await verifyTokenSignature(free)).toBe(true);
    expect(await verifyTokenSignature(digi)).toBe(true);
    expect(bytesToHex(parseTimeStampResp(digi).imprint)).toBe(DIGI.hash);
  });

  it("accepts a real B-Trust qualified token: its TSA certificate chains to the embedded BORICA CAs", async () => {
    const der = base64UrlToBytes(BTRUST.tsr);
    const info = parseTimeStampResp(der);
    expect(bytesToHex(info.imprint)).toBe(BTRUST.hash);
    expect(info.genTime).toBe(BTRUST.gen_time);
    expect(await verifyTokenSignature(der)).toBe(true);
    // without the B-Trust anchors there is no path, and one changed byte of the signature breaks it
    expect(await verifyTokenSignature(der, TSA_ROOTS.filter((r) => r.tsa !== "btrust"))).toBe(false);
    const forged = der.slice();
    forged[forged.length - 20] = forged[forged.length - 20]! ^ 1;
    expect(await verifyTokenSignature(forged)).toBe(false);
  });

  it("refuses another root, a changed signature and a changed TSTInfo", async () => {
    expect(await verifyTokenSignature(free, TSA_ROOTS.filter((r) => r.tsa !== "freetsa"))).toBe(false);
    expect(await verifyTokenSignature(free, [])).toBe(false);
    const sig = free.slice();
    sig[sig.length - 20] = sig[sig.length - 20]! ^ 1;
    expect(await verifyTokenSignature(sig)).toBe(false);
    // a byte inside the signed TSTInfo: find the imprint and change the byte after it
    const hex = bytesToHex(free);
    const at = hex.indexOf(TSA.hash) / 2 + 40;
    const body = free.slice();
    body[at] = body[at]! ^ 1;
    expect(await verifyTokenSignature(body)).toBe(false);
    expect(await verifyTokenSignature(new Uint8Array([1, 2, 3]))).toBe(false);
  });

  it("concurrent checks do not disturb each other", async () => {
    const results = await Promise.all([verifyTokenSignature(free), verifyTokenSignature(digi, []), verifyTokenSignature(digi)]);
    expect(results).toEqual([true, false, true]);
  });
});
