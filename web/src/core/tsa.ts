// SPDX-License-Identifier: AGPL-3.0-or-later
// RFC 3161 tokens (SPEC §5.5 K-04, F-27, F-28): reading genTime and the message imprint in the browser.
//
// TODO(SPEC): F-28 (SHOULD) verifies the TSA signature and chain in the browser with pkijs. pkijs'
// SignedData.verify() refuses TSTInfo content unless it is given the original data, and we only hold
// the digest (the day's Merkle root). F-28 therefore needs a manual SignerInfo check (signed attributes,
// messageDigest, chain to the embedded TSA roots). Until then the caller verifies the signature through
// POST /v1/relay/tsa/verify and the day carries W-10.
import * as asn1js from "asn1js";
import { SignedData, TimeStampResp, TSTInfo } from "pkijs";
import { bytesToHex } from "./bytes";

export const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
export const OID_CT_TSTINFO = "1.2.840.113549.1.9.16.1.4";

export interface TimestampInfo {
  /** OID of the imprint's hash algorithm; Pasport accepts only SHA-256. */
  hashAlgorithm: string;
  imprint: Uint8Array;
  /** Unix seconds UTC. */
  genTime: number;
  serial: string;
}

function fromDer(der: Uint8Array): asn1js.AsnType {
  const parsed = asn1js.fromBER(der);
  if (parsed.offset === -1) throw new Error("malformed DER");
  return parsed.result;
}

/** Reads a DER TimeStampResp. Throws if it is malformed, not granted, or not a TSTInfo token. */
export function parseTimeStampResp(der: Uint8Array): TimestampInfo {
  const resp = new TimeStampResp({ schema: fromDer(der) });
  const status = resp.status.status;
  if (status !== 0 && status !== 1) throw new Error(`timestamp not granted (status ${status})`);
  if (!resp.timeStampToken) throw new Error("no timeStampToken");
  const signed = new SignedData({ schema: resp.timeStampToken.content });
  if (signed.encapContentInfo.eContentType !== OID_CT_TSTINFO || !signed.encapContentInfo.eContent) {
    throw new Error("token does not carry TSTInfo");
  }
  const tst = new TSTInfo({ schema: fromDer(new Uint8Array(signed.encapContentInfo.eContent.getValue())) });
  return {
    hashAlgorithm: tst.messageImprint.hashAlgorithm.algorithmId,
    imprint: new Uint8Array(tst.messageImprint.hashedMessage.getValue()),
    genTime: Math.floor(tst.genTime.getTime() / 1000),
    serial: bytesToHex(new Uint8Array(tst.serialNumber.valueBlock.valueHexView)),
  };
}
