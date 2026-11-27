// SPDX-License-Identifier: AGPL-3.0-or-later
// IndexedDB `pasport`, version 1 (SPEC §9.2).
import { type IDBPDatabase, openDB } from "idb";
import type { CertRow, DayRow, PacketRow, Pairing, ShareRow, Shift, Store } from "./store";

const DB_NAME = "pasport";

function open(): Promise<IDBPDatabase> {
  return openDB(DB_NAME, 1, {
    upgrade(db) {
      const packets = db.createObjectStore("packets", { keyPath: "hash" });
      packets.createIndex("by_device", ["device_id", "counter"]);
      packets.createIndex("time", "time");
      db.createObjectStore("certs", { keyPath: "device_id" });
      db.createObjectStore("pairing");
      db.createObjectStore("shift");
      db.createObjectStore("days", { keyPath: "day_id" });
      db.createObjectStore("shares", { keyPath: "share_id" });
      db.createObjectStore("settings");
    },
  });
}

export async function idbStore(): Promise<Store> {
  const db = await open();
  return {
    async putPackets(rows) {
      if (rows.length === 0) return;
      const tx = db.transaction("packets", "readwrite");
      for (const r of rows) if (!(await tx.store.getKey(r.hash))) await tx.store.put(r);
      await tx.done; // the caller acks the relay only after this resolves (§9.3)
    },
    packetsOf: (deviceId) =>
      db.getAllFromIndex("packets", "by_device", IDBKeyRange.bound([deviceId, 0], [deviceId, Number.MAX_SAFE_INTEGER])) as Promise<PacketRow[]>,
    async packetsByHash(hashes) {
      const tx = db.transaction("packets");
      const rows = await Promise.all(hashes.map((h) => tx.store.get(h) as Promise<PacketRow | undefined>));
      return rows.filter((r): r is PacketRow => r !== undefined);
    },
    allPackets: () => db.getAll("packets") as Promise<PacketRow[]>,
    allCerts: () => db.getAll("certs") as Promise<CertRow[]>,
    getCert: (id) => db.get("certs", id) as Promise<CertRow | undefined>,
    async putCert(row) {
      await db.put("certs", row);
    },
    getPairing: () => db.get("pairing", "badge") as Promise<Pairing | undefined>,
    async setPairing(p) {
      if (p) await db.put("pairing", p, "badge");
      else await db.delete("pairing", "badge");
    },
    getShift: () => db.get("shift", "current") as Promise<Shift | undefined>,
    async setShift(s) {
      if (s) await db.put("shift", s, "current");
      else await db.delete("shift", "current");
    },
    async days() {
      return ((await db.getAll("days")) as DayRow[]).sort((a, b) => b.t_start - a.t_start);
    },
    async putDay(d) {
      await db.put("days", d);
    },
    async shares() {
      return ((await db.getAll("shares")) as ShareRow[]).sort((a, b) => b.created - a.created);
    },
    async putShare(s) {
      await db.put("shares", s);
    },
    async deleteShare(id) {
      await db.delete("shares", id);
    },
    getSetting: <T,>(name: string) => db.get("settings", name) as Promise<T | undefined>,
    async setSetting(name, value) {
      await db.put("settings", value, name);
    },
  };
}
