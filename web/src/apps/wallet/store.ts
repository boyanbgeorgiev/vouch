// SPDX-License-Identifier: AGPL-3.0-or-later
// Wallet data (SPEC §9.2): the rows and the storage interface. idbStore.ts keeps them in IndexedDB
// `pasport` v1; memoryStore() is the same contract in memory, for tests.
import type { DaySummary } from "../../core/summary";
import type { Clothing, Workload } from "../../core/wbgt";

export interface PacketRow {
  /** SHA-256 of the 130 bytes, hex: the key */
  hash: string;
  raw: Uint8Array;
  device_id: string;
  type: number;
  counter: number;
  time: number;
  src: "relay" | "site";
  received_at: number;
}

export interface CertRow {
  device_id: string;
  raw: Uint8Array;
  type: number;
  site_code: string;
  demo: boolean;
  interval_s: number;
  time_scale: number;
}

export interface Pairing {
  device_id: string;
  inbox_id: string;
  /** never leaves the phone except as the Bearer header; never in a backup */
  inbox_token: string;
  after_seq: number;
  x25519_sk?: Uint8Array;
  x25519_pub?: Uint8Array;
}

export interface Decl {
  workload: Workload;
  clothing: Clothing;
  acclimatized: boolean;
}

export interface Shift {
  station_id: string;
  site_code: string;
  t_start: number;
  decl: Decl;
  after_counter: number;
}

export interface DayToken {
  tsa: string;
  tsr: string;
  gen_time: number;
}

export interface DayRow {
  day_id: string;
  label: string;
  t_start: number;
  t_end: number;
  decl: Decl & { site_code: string };
  station_id: string;
  badge_id: string;
  leaf_count: number;
  /** hex; empty while closing */
  root: string;
  tsa: DayToken[];
  status: "closing" | "sealed" | "sealed_no_tsa";
  summary: DaySummary | null;
  /** packet hashes in Merkle order, frozen when the day closes: later packets never enter it (K-03) */
  leaves: string[];
}

export interface ShareRow {
  share_id: string;
  url: string;
  day_ids: string[];
  created: number;
  expires_at: number;
  delete_token: string;
}

export interface Store {
  putPackets(rows: PacketRow[]): Promise<void>;
  /** sorted by counter */
  packetsOf(deviceId: string): Promise<PacketRow[]>;
  packetsByHash(hashes: string[]): Promise<PacketRow[]>;
  allPackets(): Promise<PacketRow[]>;
  getCert(deviceId: string): Promise<CertRow | undefined>;
  allCerts(): Promise<CertRow[]>;
  putCert(row: CertRow): Promise<void>;
  getPairing(): Promise<Pairing | undefined>;
  setPairing(p: Pairing | null): Promise<void>;
  getShift(): Promise<Shift | undefined>;
  setShift(s: Shift | null): Promise<void>;
  /** newest first */
  days(): Promise<DayRow[]>;
  putDay(d: DayRow): Promise<void>;
  shares(): Promise<ShareRow[]>;
  putShare(s: ShareRow): Promise<void>;
  deleteShare(shareId: string): Promise<void>;
  getSetting<T>(name: string): Promise<T | undefined>;
  setSetting(name: string, value: unknown): Promise<void>;
}

export function memoryStore(): Store {
  const packets = new Map<string, PacketRow>();
  const certs = new Map<string, CertRow>();
  const days = new Map<string, DayRow>();
  const shares = new Map<string, ShareRow>();
  const settings = new Map<string, unknown>();
  let pairing: Pairing | undefined;
  let shift: Shift | undefined;
  return {
    async putPackets(rows) {
      for (const r of rows) if (!packets.has(r.hash)) packets.set(r.hash, r);
    },
    async packetsOf(deviceId) {
      return [...packets.values()].filter((p) => p.device_id === deviceId).sort((a, b) => a.counter - b.counter);
    },
    async packetsByHash(hashes) {
      return hashes.map((h) => packets.get(h)).filter((p): p is PacketRow => p !== undefined);
    },
    async allPackets() {
      return [...packets.values()];
    },
    async allCerts() {
      return [...certs.values()];
    },
    async getCert(id) {
      return certs.get(id);
    },
    async putCert(row) {
      certs.set(row.device_id, row);
    },
    async getPairing() {
      return pairing;
    },
    async setPairing(p) {
      pairing = p ?? undefined;
    },
    async getShift() {
      return shift;
    },
    async setShift(s) {
      shift = s ?? undefined;
    },
    async days() {
      return [...days.values()].sort((a, b) => b.t_start - a.t_start);
    },
    async putDay(d) {
      days.set(d.day_id, d);
    },
    async shares() {
      return [...shares.values()].sort((a, b) => b.created - a.created);
    },
    async putShare(s) {
      shares.set(s.share_id, s);
    },
    async deleteShare(id) {
      shares.delete(id);
    },
    async getSetting<T>(name: string) {
      return settings.get(name) as T | undefined;
    },
    async setSetting(name, value) {
      settings.set(name, value);
    },
  };
}
