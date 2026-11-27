// SPDX-License-Identifier: AGPL-3.0-or-later
// §5.2: simulators carry the label SIM (or "laptop" for the microphone fallback) in the registry, so the check
// can say honestly that a day comes from a simulator. The certificate itself has no such flag, so this one
// fact is asked from the registry; if it cannot be reached, nothing is claimed either way.
import { useEffect, useState } from "react";
import { api } from "../../api";

export type SimKind = "sim" | "laptop";

export function simKind(label: string | null | undefined): SimKind | null {
  if (!label) return null;
  if (label.toLowerCase() === "laptop") return "laptop";
  return label.toUpperCase().startsWith("SIM") ? "sim" : null;
}

const cache = new Map<string, Promise<SimKind | null>>();

function lookup(deviceId: string): Promise<SimKind | null> {
  let p = cache.get(deviceId);
  if (!p) {
    p = api.deviceLabel(deviceId).then(simKind, () => null);
    cache.set(deviceId, p);
  }
  return p;
}

/** device_id → "sim" | "laptop" for the simulated devices among `deviceIds`. */
export function useSimulated(deviceIds: string[]): Record<string, SimKind> {
  const [out, setOut] = useState<Record<string, SimKind>>({});
  const key = [...new Set(deviceIds)].sort().join(",");
  useEffect(() => {
    let alive = true;
    const ids = key ? key.split(",") : [];
    Promise.all(ids.map(async (id) => [id, await lookup(id)] as const)).then((pairs) => {
      if (!alive) return;
      const found: Record<string, SimKind> = {};
      for (const [id, kind] of pairs) if (kind) found[id] = kind;
      setOut(found);
    });
    return () => {
      alive = false;
    };
  }, [key]);
  return out;
}
