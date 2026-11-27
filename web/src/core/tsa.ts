// SPDX-License-Identifier: AGPL-3.0-or-later
// RFC 3161 tokens (SPEC §5.5 K-04, F-27, F-28): reading genTime and the message imprint in the browser.
//
// F-28: verifyTokenSignature() below checks the CMS signature and the chain to the embedded TSA roots.
// If it fails, the caller falls back to POST /v1/relay/tsa/verify and the day carries W-10.
import * as asn1js from "asn1js";
import { Certificate, CryptoEngine, setEngine, SignedData, TimeStampResp, TSTInfo } from "pkijs";
import { bytesToHex } from "./bytes";
import { TSA_ROOTS } from "./tsa_roots";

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

// ---- F-28: signature and chain in the browser -------------------------------------------------------

let engineReady = false;
function ensureEngine(): void {
  if (engineReady) return;
  setEngine("pasport", new CryptoEngine({ name: "pasport", crypto: globalThis.crypto }));
  engineReady = true;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * F-28: true if the token's CMS signature is valid and its signer chains to one of the embedded TSA roots.
 * pkijs wants the original data to re-check the imprint, and we only hold the digest; the imprint is
 * compared by the caller (E-07), so that single step is neutralised while the signed attributes
 * (messageDigest over TSTInfo), the signature and the chain are all verified. Calls run one at a time.
 * Any failure returns false; the caller then asks the relay (W-10) before reporting E-08.
 */
export function verifyTokenSignature(der: Uint8Array, roots = TSA_ROOTS): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    ensureEngine();
    const original = TSTInfo.prototype.verify;
    try {
      const trusted = roots.map((r) => new Certificate({ schema: fromDer(base64ToBytes(r.derBase64)) }));
      const resp = new TimeStampResp({ schema: fromDer(der) });
      if (!resp.timeStampToken) return false;
      const signed = new SignedData({ schema: resp.timeStampToken.content });
      if (signed.encapContentInfo.eContentType !== OID_CT_TSTINFO || !signed.encapContentInfo.eContent) return false;
      // A token may carry a cross-signed copy of a root (DigiCert does). The embedded anchor wins, so that
      // copy is dropped; otherwise pkijs follows it to an issuer we do not trust and finds no path.
      const anchorSubjects = new Set(trusted.map((c) => bytesToHex(new Uint8Array(c.subject.toSchema().toBER(false)))));
      signed.certificates = (signed.certificates ?? []).filter(
        (c) => !(c instanceof Certificate) || !anchorSubjects.has(bytesToHex(new Uint8Array(c.subject.toSchema().toBER(false)))),
      );
      TSTInfo.prototype.verify = async () => true;
      const result = await signed.verify({
        signer: 0,
        trustedCerts: trusted,
        checkChain: true,
        extendedMode: true,
        data: signed.encapContentInfo.eContent.getValue(),
      });
      return result.signatureVerified === true && result.signerCertificateVerified === true;
    } catch {
      return false;
    } finally {
      TSTInfo.prototype.verify = original;
    }
  };
  const next = queue.then(run, run);
  queue = next;
  return next;
}

function base64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
