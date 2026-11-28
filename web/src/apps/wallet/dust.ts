// SPDX-License-Identifier: AGPL-3.0-or-later
// B-08: the station's optical dust signal as worksite context on "Днес" (spec/mqtt.md §8). It is unsigned
// telemetry of the site, not a personal measurement, not PM2.5/PM10 and not part of WBGT or of the sealed day.
import type { SiteStatusDto } from "../../api";

export const DUST_FRESH_S = 30;

export type DustView =
  | { kind: "none" }
  | { kind: "stale"; label: string }
  | { kind: "invalid"; label: string }
  | { kind: "reading"; label: string; voMv: number; estimate: number | null; overRange: boolean; measuredAt: number };

/** What "Днес" shows for the shift's station: nothing without data, never a number that is old or invalid. */
export function dustFor(status: SiteStatusDto | null, stationId: string | null, now: number, offline: boolean): DustView {
  const d = stationId ? status?.dust?.find((x) => x.station_id === stationId) : undefined;
  if (!d) return { kind: "none" };
  if (offline || !d.fresh || now - d.measured_at > DUST_FRESH_S || d.measured_at - now > 3) return { kind: "stale", label: d.label };
  if (d.vo_mv === null || !Number.isFinite(d.vo_mv)) return { kind: "invalid", label: d.label };
  const estimate = d.over_range || d.estimate_ug_m3 === null || !Number.isFinite(d.estimate_ug_m3) ? null : d.estimate_ug_m3;
  return { kind: "reading", label: d.label, voMv: d.vo_mv, estimate, overRange: d.over_range, measuredAt: d.measured_at };
}
