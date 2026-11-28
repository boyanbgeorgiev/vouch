// SPDX-License-Identifier: AGPL-3.0-or-later
// What the stage watches (D-11). It never keeps its own copy of the truth: the demo devices, the site and the
// wallet's IndexedDB are read every 2 s, so a step is shown as done only when it is done in the real system.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type DemoStateDto, type SiteInfoDto, type SiteStatusDto } from "../../api";
import { hexToBytes } from "../../core/bytes";
import { ROOT_PUB_HEX } from "../../core/root_pub";
import { parseCert } from "../../core/cert";
import { simKind } from "../verify/labels";
import { idbStore } from "../wallet/idbStore";
import { type Deps, type HolderRow, holders, todayModel, type TodayModel } from "../wallet/logic";
import type { DayRow, PacketRow, Pairing, ShareRow, Shift, Store } from "../wallet/store";
import { WALLET_CHANNEL, WALLET_SYNCED } from "../wallet/useWallet";

const now = () => Math.floor(Date.now() / 1000);

/** Calls `load` at once and then every `ms`; keeps the last good answer when a call fails. */
export function usePoll<T>(load: () => Promise<T>, ms: number): { data: T | null; failed: boolean; refresh: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const fn = useRef(load);
  fn.current = load;
  const refresh = useCallback(() => {
    fn.current().then(
      (d) => {
        setData(d);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, []);
  useEffect(() => {
    refresh();
    const id = setInterval(() => document.visibilityState === "visible" && refresh(), ms);
    return () => clearInterval(id);
  }, [refresh, ms]);
  return { data, failed, refresh };
}

export interface Live {
  demo: DemoStateDto | null;
  status: SiteStatusDto | null;
  info: SiteInfoDto | null;
  offline: boolean;
  refresh: () => void;
}

export function useLive(): Live {
  const demo = usePoll(() => api.demoState(), 2000);
  const site = usePoll(() => Promise.all([api.siteStatus(), api.siteInfo()]), 2000);
  const refresh = useCallback(() => {
    demo.refresh();
    site.refresh();
  }, [demo, site]);
  return { demo: demo.data, status: site.data?.[0] ?? null, info: site.data?.[1] ?? null, offline: site.failed, refresh };
}

export interface WalletSnap {
  pairing: Pairing | null;
  shift: Shift | null;
  /** newest first */
  days: DayRow[];
  shares: ShareRow[];
  /** newest first, at most 400 */
  packets: PacketRow[];
  counts: { station: number; badge: number };
  holder: HolderRow | null;
  today: TodayModel | null;
}

const EMPTY: WalletSnap = { pairing: null, shift: null, days: [], shares: [], packets: [], counts: { station: 0, badge: 0 }, holder: null, today: null };

export interface WalletView {
  snap: WalletSnap;
  deps: Deps | null;
  /** runs a wallet action from the stage, tells the wallet frame, re-reads */
  act: (action: (deps: Deps) => Promise<unknown>) => Promise<void>;
  refresh: () => void;
}

/** The same IndexedDB the wallet frame uses, read-only here except through `act`. */
export function useWalletDb(demoOffsetC: number): WalletView {
  const [store, setStore] = useState<Store | null>(null);
  const [snap, setSnap] = useState<WalletSnap>(EMPTY);
  useEffect(() => {
    idbStore().then(setStore, () => undefined);
  }, []);
  const deps = useMemo<Deps | null>(() => (store ? { store, api, rootPub: hexToBytes(ROOT_PUB_HEX), now } : null), [store]);

  const read = useCallback(async () => {
    if (!deps) return;
    const s = deps.store;
    const [pairing, shift, days, shares, all, held] = await Promise.all([s.getPairing(), s.getShift(), s.days(), s.shares(), s.allPackets(), holders(deps)]);
    const packets = [...all].sort((a, b) => b.time - a.time || b.type - a.type);
    setSnap({
      pairing: pairing ?? null,
      shift: shift ?? null,
      days,
      shares,
      packets: packets.slice(0, 400),
      counts: { station: all.filter((p) => p.type === 1).length, badge: all.filter((p) => p.type === 2).length },
      holder: pairing ? held[pairing.device_id] ?? null : null,
      today: await todayModel(deps, demoOffsetC),
    });
  }, [deps, demoOffsetC]);

  useEffect(() => {
    void read();
    const id = setInterval(() => document.visibilityState === "visible" && void read(), 2000);
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(WALLET_SYNCED);
    if (channel) channel.onmessage = () => void read();
    return () => {
      clearInterval(id);
      channel?.close();
    };
  }, [read]);

  const act = useCallback<WalletView["act"]>(
    async (action) => {
      if (!deps) return;
      try {
        await action(deps);
      } finally {
        if (typeof BroadcastChannel !== "undefined") {
          const c = new BroadcastChannel(WALLET_CHANNEL);
          c.postMessage("changed");
          c.close();
        }
        await read();
      }
    },
    [deps, read],
  );

  return { snap, deps, act, refresh: () => void read() };
}

const TOKEN_KEY = "pasport.stage.token";

/**
 * The presenter's key (the admin token). SPEC keeps it in page memory only; the stage also keeps it in
 * sessionStorage, so a reload in the middle of a demo does not ask for it again (D-11). It goes when the tab closes.
 */
export function usePresenterKey(): { token: string; valid: boolean | null; set: (t: string) => void } {
  const [token, setToken] = useState(() => {
    try {
      return sessionStorage.getItem(TOKEN_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [valid, setValid] = useState<boolean | null>(null);
  useEffect(() => {
    if (!token) return setValid(null);
    let alive = true;
    // 404 (no holder card) also proves the key: a wrong key is 401
    api.demoHolderCard(token).then(
      () => alive && setValid(true),
      (e: { status?: number }) => alive && setValid(e?.status === 404),
    );
    return () => {
      alive = false;
    };
  }, [token]);
  const set = useCallback((t: string) => {
    setToken(t);
    try {
      if (t) sessionStorage.setItem(TOKEN_KEY, t);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* private mode: memory only */
    }
  }, []);
  return { token, valid, set };
}

// ---- B-04: real devices or the demo devices, never a mix --------------------------------------------------

export type DeviceMode = "hardware" | "sim";
const MODE_KEY = "pasport.stage.mode";
const STATION_KEY = "pasport.stage.station";

export interface StationChoice {
  id: string;
  label: string;
  lastTime: number | null;
  intervalS: number;
  fresh: boolean;
}

export interface Devices {
  mode: DeviceMode;
  setMode: (m: DeviceMode) => void;
  /** the station every scene uses: the demo station in SIM mode, the chosen real station in hardware mode */
  station: StationChoice | null;
  /** the real stations of the site, freshest first (hardware mode chooses among them) */
  realStations: StationChoice[];
  pickStation: (id: string) => void;
  /** the badge this mode expects: the demo badge, or the wallet's own badge when it is a real one */
  badgeId: string | null;
  /** the wallet is paired with a badge of the other mode */
  mismatch: boolean;
  isSim: (deviceId: string | null | undefined) => boolean;
}

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* memory only */
  }
}

/** Which devices the stage shows. A device is a simulator if the registry labels it SIM (§5.2) or it is one of
 * the backend's demo devices (D-11). Freshness is per station: 3 · interval_s of its own certificate. */
export function useDevices(live: Live, wallet: WalletView): Devices {
  const registry = usePoll(() => api.devices(), 30000);
  const [intervals, setIntervals] = useState<Record<string, number>>({});
  const [mode, setModeState] = useState<DeviceMode | null>(() => {
    const m = readSession(MODE_KEY);
    return m === "hardware" || m === "sim" ? m : null;
  });
  const [picked, setPicked] = useState<string | null>(() => readSession(STATION_KEY));
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 2000);
    return () => clearInterval(id);
  }, []);

  const demoIds = useMemo(() => new Set([live.demo?.station_id, live.demo?.badge_id].filter((x): x is string => !!x)), [live.demo]);
  const labels = useMemo(() => new Map((registry.data ?? []).map((d) => [d.device_id, d.label])), [registry.data]);
  const isSim = useCallback((id: string | null | undefined) => !!id && (demoIds.has(id) || simKind(labels.get(id)) !== null), [demoIds, labels]);

  const siteStations = live.info?.stations ?? [];
  const missing = siteStations.map((s) => s.station_id).filter((id) => !(id in intervals)).join(",");
  useEffect(() => {
    if (!missing) return;
    for (const id of missing.split(",")) {
      api.cert(id).then((c) => setIntervals((m) => ({ ...m, [id]: parseCert(c).intervalS })), () => setIntervals((m) => ({ ...m, [id]: 60 })));
    }
  }, [missing]);

  const choice = (s: { station_id: string; label: string; last_time?: number | null }): StationChoice => {
    const intervalS = intervals[s.station_id] ?? 60;
    const lastTime = s.last_time ?? null;
    return { id: s.station_id, label: s.label, lastTime, intervalS, fresh: lastTime !== null && now - lastTime <= 3 * intervalS };
  };
  const all = siteStations.map(choice);
  const realStations = all.filter((s) => !isSim(s.id)).sort((a, b) => (b.lastTime ?? 0) - (a.lastTime ?? 0));
  const simStation = all.find((s) => s.id === live.demo?.station_id) ?? all.find((s) => isSim(s.id)) ?? null;

  // first visit: real devices if a real station is sending, otherwise the demo devices
  const effective: DeviceMode = mode ?? (realStations.some((s) => s.fresh) ? "hardware" : "sim");
  const station = effective === "sim" ? simStation : realStations.find((s) => s.id === picked) ?? realStations[0] ?? null;
  const paired = wallet.snap.pairing?.device_id ?? null;
  const badgeId = effective === "sim" ? live.demo?.badge_id ?? null : paired && !isSim(paired) ? paired : null;
  const mismatch = !!paired && registry.data !== null && (effective === "sim" ? !isSim(paired) : isSim(paired));

  return {
    mode: effective,
    setMode: (m) => {
      setModeState(m);
      writeSession(MODE_KEY, m);
    },
    station,
    realStations,
    pickStation: (id) => {
      setPicked(id);
      writeSession(STATION_KEY, id);
    },
    badgeId,
    mismatch,
    isSim,
  };
}
