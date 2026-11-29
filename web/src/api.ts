// SPDX-License-Identifier: AGPL-3.0-or-later
// The HTTP API of SPEC §8.3, same origin only (CSP connect-src 'self'). Tokens travel in headers, never in URLs.
import { bytesToHex, hexToBytes } from "./core/bytes";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message = "",
  ) {
    super(message || code);
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function fail(r: Response): Promise<never> {
  let code = `HTTP_${r.status}`;
  let message = "";
  try {
    const body = await r.json();
    code = body?.error?.code ?? code;
    message = body?.error?.message ?? "";
  } catch {
    /* not JSON */
  }
  throw new ApiError(r.status, code, message);
}

export interface TeamStatusDto {
  team_id: string;
  name: string;
  workload: string;
  clothing: string;
  acclimatized: boolean;
  w_eff: number | null;
  state: string;
  work_min: number | null;
  rest_min: number | null;
  phase: "WORK" | "REST" | null;
  phase_left_min: number | null;
  message_key: string;
}

export interface SiteStatusDto {
  updated_at: number;
  dust?: { station_id: string; label: string; measured_at: number; received_at: number; vo_mv: number | null;
    estimate_ug_m3: number | null; over_range: boolean; fresh: boolean }[];
  station: { id: string; label: string; last_time: number; fresh: boolean } | null;
  wbgt5: number | null;
  demo_offset_c: number;
  time_scale: number;
  demo: boolean;
  teams: TeamStatusDto[];
}

export interface SiteInfoDto {
  site_code: string;
  name: string;
  stations: { station_id: string; label: string; packets?: number; last_time?: number | null }[];
  demo_offset_c: number;
}

export interface TsaTokenDto {
  tsa: string;
  tsr: string;
  gen_time: number;
}

export interface DemoStateDto {
  configured: boolean;
  /** why the demo devices cannot run: root, station_key, station_cert, badge_key, badge_cert */
  missing: string[];
  running: boolean;
  until: number | null;
  noise: string;
  heat: string;
  noise_levels: Record<string, number>;
  heat_levels: string[];
  station_id: string | null;
  badge_id: string | null;
  interval_s: number | null;
  station_on_site: boolean;
  badge_paired: boolean;
  holder_card: boolean;
  sent: { station: number; badge: number };
  last: { station: number | null; badge: number | null };
  note: string | null;
}

export function createApi(base = "", fetchImpl: FetchLike = (i, init) => fetch(i, init)) {
  const call = async (path: string, init?: RequestInit): Promise<Response> => {
    const r = await fetchImpl(base + path, { cache: "no-store", ...init });
    if (!r.ok) await fail(r);
    return r;
  };
  const get = async <T>(path: string, headers?: Record<string, string>): Promise<T> => (await call(path, { headers })).json();
  const send = async <T>(method: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> => {
    const r = await call(path, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return r.status === 204 ? (undefined as T) : r.json();
  };
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  return {
    root: () => get<{ root_pub: string; root_key_id: string; fingerprint: string }>("/v1/registry/root"),
    cert: async (deviceId: string) => hexToBytes((await get<{ cert: string }>(`/v1/registry/certs/${deviceId}`)).cert),
    deviceLabel: async (deviceId: string) => (await get<{ label: string | null }>(`/v1/registry/certs/${deviceId}`)).label,
    devices: () => get<{ device_id: string; type: number; label: string | null }[]>("/v1/registry/certs"),
    // site (public)
    siteInfo: () => get<SiteInfoDto>("/v1/site/info"),
    siteStatus: () => get<SiteStatusDto>("/v1/site/status"),
    stationLatest: (id: string) => get<{ packet: string; received_at: number; derived: { wbgt: number | null } }>(`/v1/site/stations/${id}/latest`),
    stationPackets: (id: string, after: number) => get<{ packets: string[]; next_after: number }>(`/v1/site/stations/${id}/packets?after=${after}&limit=500`),
    // site (admin token, kept in memory by the caller)
    putTeam: (token: string, teamId: string, team: { name: string; workload: string; clothing: string; acclimatized: boolean }) =>
      send<unknown>("PUT", `/v1/site/teams/${teamId}`, team, bearer(token)),
    bankrupt: (token: string) => send<{ deleted: boolean }>("POST", "/v1/site/admin/bankrupt", { confirm: "FALIT" }, bearer(token)),
    resetDemo: (token: string) => send<unknown>("POST", "/v1/site/admin/reset-demo", {}, bearer(token)),
    // demo devices inside the backend (D-11); everything but the state needs the admin token
    demoState: () => get<DemoStateDto>("/v1/demo/state"),
    demoStart: (token: string, body: { noise?: string; heat?: string; minutes?: number }) => send<DemoStateDto>("POST", "/v1/demo/start", body, bearer(token)),
    demoStop: (token: string) => send<DemoStateDto>("POST", "/v1/demo/stop", {}, bearer(token)),
    demoLevels: (token: string, body: { noise?: string; heat?: string }) => send<DemoStateDto>("POST", "/v1/demo/levels", body, bearer(token)),
    demoClaim: (token: string) => send<{ device_id: string; claim_code: string; payload: string }>("POST", "/v1/demo/claim", {}, bearer(token)),
    demoHolderCard: (token: string) => get<{ card: string }>("/v1/demo/holder-card", bearer(token)),
    relayReset: (token: string) => send<unknown>("POST", "/v1/relay/admin/reset-demo", {}, bearer(token)),
    // relay
    pair: (deviceId: string, claimCode: string, recipientPub?: Uint8Array) =>
      send<{ inbox_id: string; inbox_token: string }>("POST", "/v1/relay/pair", {
        device_id: deviceId,
        claim_code: claimCode,
        ...(recipientPub ? { recipient_pub: bytesToHex(recipientPub) } : {}),
      }),
    inbox: (inboxId: string, token: string, after: number) =>
      get<{ items: { seq: number; data: string; sealed: boolean }[]; next_after: number; sound?: string }>(`/v1/relay/inbox/${inboxId}?after=${after}&limit=500`, bearer(token)),
    ack: (inboxId: string, token: string, upToSeq: number) => send<{ deleted: number }>("POST", `/v1/relay/inbox/${inboxId}/ack`, { up_to_seq: upToSeq }, bearer(token)),
    unpair: (inboxId: string, token: string) => call(`/v1/relay/inbox/${inboxId}`, { method: "DELETE", headers: bearer(token) }).then(() => undefined),
    tsa: (digestHex: string) => send<{ tokens: TsaTokenDto[]; errors: unknown[] }>("POST", "/v1/relay/tsa", { digest: digestHex }),
    tsaVerify: (digestHex: string, tsr: string) =>
      send<{ ok: boolean; tsa: string | null; gen_time: number | null; reason: string | null }>("POST", "/v1/relay/tsa/verify", { digest: digestHex, tsr }),
    createShare: async (envelope: Uint8Array, ttlDays: number, maxViews?: number) => {
      const headers: Record<string, string> = { "Content-Type": "application/octet-stream", "X-Share-TTL-Days": String(ttlDays) };
      if (maxViews) headers["X-Share-Max-Views"] = String(maxViews);
      const r = await call("/v1/relay/shares", { method: "POST", headers, body: new Uint8Array(envelope) });
      return (await r.json()) as { share_id: string; expires_at: number; delete_token: string };
    },
    readShare: async (shareId: string) => new Uint8Array(await (await call(`/v1/relay/shares/${shareId}`)).arrayBuffer()),
    deleteShare: (shareId: string, deleteToken: string) =>
      call(`/v1/relay/shares/${shareId}`, { method: "DELETE", headers: { "X-Delete-Token": deleteToken } }).then(() => undefined),
  };
}

export type Api = ReturnType<typeof createApi>;
export const api = createApi();
