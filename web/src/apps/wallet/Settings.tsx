// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings (SPEC §9.4): language, password backup (F-23), unpairing, licences and sources.
import { useRef, useState } from "react";
import { exportBackup, importBackup } from "../../core/backup";
import { bytesToHex, hexToBytes } from "../../core/bytes";
import { ROOT_KEY_ID_HEX } from "../../core/root_pub";
import { useI18n } from "../../i18n";
import { Banner, Card, LangSwitch } from "../../ui/ui";
import { type HolderRow, holders, unpair } from "./logic";
import type { CertRow, DayRow, PacketRow, ShareRow } from "./store";
import { useWallet } from "./useWallet";

interface Dump {
  fmt: "pasport.backup.v1";
  days: DayRow[];
  shares: ShareRow[];
  packets: (Omit<PacketRow, "raw"> & { raw: string })[];
  certs: (Omit<CertRow, "raw"> & { raw: string })[];
  /** holder cards by badge id (SPEC v1.1); missing in older backups */
  holders?: Record<string, HolderRow>;
}

export function Settings() {
  const { t } = useI18n();
  const { today, deps, run } = useWallet();
  const [password, setPassword] = useState("");
  const [note, setNote] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [sure, setSure] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  // everything except inbox_token and the X25519 key (D-08)
  const doExport = async () => {
    const dump: Dump = {
      fmt: "pasport.backup.v1",
      days: await deps.store.days(),
      shares: await deps.store.shares(),
      packets: (await deps.store.allPackets()).map((p) => ({ ...p, raw: bytesToHex(p.raw) })),
      certs: (await deps.store.allCerts()).map((c) => ({ ...c, raw: bytesToHex(c.raw) })),
      holders: await holders(deps),
    };
    const blob = new Blob([new Uint8Array(await exportBackup(JSON.stringify(dump), password))], { type: "application/octet-stream" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `pasport-${new Date().toISOString().slice(0, 10)}.pbk`;
    a.click();
    URL.revokeObjectURL(a.href);
    setNote({ tone: "info", text: t("settings.backup.saved") });
  };

  const doImport = async (f: File) => {
    try {
      const dump = JSON.parse(await importBackup(new Uint8Array(await f.arrayBuffer()), password)) as Dump;
      if (dump.fmt !== "pasport.backup.v1") throw new Error("format");
      await run(async (d) => {
        await d.store.putPackets(dump.packets.map((p) => ({ ...p, raw: hexToBytes(p.raw) })));
        for (const c of dump.certs) await d.store.putCert({ ...c, raw: hexToBytes(c.raw) });
        for (const day of dump.days) await d.store.putDay(day);
        for (const s of dump.shares) await d.store.putShare(s);
        if (dump.holders) await d.store.setSetting("holders", { ...(await holders(d)), ...dump.holders });
      });
      setNote({ tone: "info", text: t("settings.backup.restored", { n: dump.days.length }) });
    } catch {
      setNote({ tone: "error", text: t("settings.backup.failed") });
    }
  };

  return (
    <>
      {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}
      <Card title={t("common.language")}><LangSwitch /></Card>
      <Card title={t("settings.backup")}>
        <p className="muted">{t("settings.backup.help")}</p>
        <label>{t("settings.backup.password")}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} />
        </label>
        <div className="row">
          <button type="button" className="btn" disabled={password.length < 8} onClick={() => void doExport()}>{t("settings.backup.export")}</button>
          <button type="button" className="btn" disabled={password.length < 8} onClick={() => file.current?.click()}>{t("settings.backup.import")}</button>
        </div>
        <input ref={file} type="file" accept=".pbk,application/octet-stream" hidden tabIndex={-1} aria-label={t("settings.backup.import")} onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ""; }} />
      </Card>
      <Card title={t("settings.badge")}>
        <p>{t("settings.badge.id")} <span className="mono">{today.badgeId}</span></p>
        <p className="muted">{t("settings.unpair.help")}</p>
        <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> {t("settings.unpair.sure")}</label>
        <button type="button" className="btn btn-danger" disabled={!sure || today.shift !== null} onClick={() => void run((d) => unpair(d))}>{t("settings.unpair")}</button>
        {today.shift ? <p className="muted">{t("settings.unpair.shift")}</p> : null}
      </Card>
      <Card title={t("settings.about")}>
        <p>{t("settings.about.text")}</p>
        <p className="muted">{t("verify.root")} <span className="mono">{ROOT_KEY_ID_HEX.match(/.{4}/g)?.join("-")}</span></p>
        <p><a href="https://github.com/boyanbgeorgiev/pasport" rel="noreferrer">github.com/boyanbgeorgiev/pasport</a></p>
      </Card>
    </>
  );
}
