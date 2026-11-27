// SPDX-License-Identifier: AGPL-3.0-or-later
// D-08 backup (F-23). No KAT in §12.1, so: layout, round trip, NFKC, wrong password, damaged file.
import { describe, expect, it } from "vitest";
import { bytesToHex, utf8ToBytes } from "../src/core/bytes";
import { BackupError, exportBackup, importBackup } from "../src/core/backup";

describe("D-08 backup", () => {
  const json = JSON.stringify({ days: [{ day_id: "d-1", packets: ["01".repeat(130)] }], note: "смяна" });
  const salt = new Uint8Array(16).fill(1);
  const nonce = new Uint8Array(24).fill(2);

  it("has the D-08 header and opens with the same password", async () => {
    const file = await exportBackup(json, "парола 1", { salt, nonce });
    expect(bytesToHex(file.slice(0, 23))).toBe(bytesToHex(utf8ToBytes("PBK1")) + "01".repeat(16) + "0f0801");
    expect(bytesToHex(file.slice(23, 47))).toBe("02".repeat(24));
    expect(await importBackup(file, "парола 1")).toBe(json);
  });

  it("normalises the password with NFKC; a wrong password or a changed byte fails", async () => {
    const file = await exportBackup(json, "ﬁle", { salt, nonce }); // U+FB01 ligature
    expect(await importBackup(file, "file")).toBe(json);
    await expect(importBackup(file, "wrong")).rejects.toBeInstanceOf(BackupError);
    const bad = file.slice();
    bad[10] = bad[10]! ^ 1; // the salt is in the aad as well
    await expect(importBackup(bad, "file")).rejects.toBeInstanceOf(BackupError);
  });
});
