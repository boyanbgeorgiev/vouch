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
