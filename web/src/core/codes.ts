// SPDX-License-Identifier: AGPL-3.0-or-later
// Reason codes of SPEC §5.8, plus E-14, W-14..W-16 and I-03 of SPEC v1.1 (docs/spec-addendum-holder.md §5). The human text lives in the i18n files under `code.<id>`.

export const ERROR_CODES = [
  "E-01", "E-02", "E-03", "E-04", "E-05", "E-06", "E-07", "E-08", "E-09", "E-10", "E-11", "E-12", "E-13", "E-14",
] as const;
export const WARNING_CODES = [
  "W-01", "W-02", "W-03", "W-04", "W-05", "W-06", "W-07", "W-08", "W-09", "W-10", "W-11", "W-12", "W-13", "W-14", "W-15", "W-16",
] as const;
export const INFO_CODES = ["I-01", "I-02", "I-03"] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
export type WarningCode = (typeof WARNING_CODES)[number];
export type InfoCode = (typeof INFO_CODES)[number];
export type ReasonCode = ErrorCode | WarningCode | InfoCode;

/** E = red, W = yellow, I = information. Colour is never the only carrier of meaning (N-06). */
export type Severity = "error" | "warning" | "info";

export function severity(code: ReasonCode): Severity {
  return code.startsWith("E") ? "error" : code.startsWith("W") ? "warning" : "info";
}

/** Translation key of a code, e.g. `code.E-05`. */
export function codeKey(code: ReasonCode): string {
  return `code.${code}`;
}
