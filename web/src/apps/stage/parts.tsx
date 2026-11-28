// SPDX-License-Identifier: AGPL-3.0-or-later
// Building blocks of the stage: the framed real pages, the byte view, the Merkle tree, the check list.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { bytesToHex } from "../../core/bytes";
import { leafHash, nodeHash } from "../../core/merkle";

/** A real page of this app in a frame, scaled like a 390 px wide phone (or any `base` width) to fill its box. */
export function Framed({ src, title, base = 390, hidden, wide }: { src: string; title: string; base?: number; hidden?: boolean; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const k = size.w > 0 ? size.w / base : 1;
  return (
    <div ref={box} className={`framed ${wide ? "framed-wide" : "framed-phone"}`} hidden={hidden}>
      <iframe src={src} title={title} style={{ width: base, height: size.h > 0 ? size.h / k : 0, transform: `scale(${k})` }} />
    </div>
  );
}

const STATUS_ICONS = (
  <svg className="iphone-icons" viewBox="0 0 78 14" fill="currentColor" aria-hidden="true">
    <rect x="0" y="9" width="3.2" height="4.5" rx="0.9" /><rect x="5" y="6.6" width="3.2" height="6.9" rx="0.9" /><rect x="10" y="3.8" width="3.2" height="9.7" rx="0.9" /><rect x="15" y="1" width="3.2" height="12.5" rx="0.9" />
    <path d="M33.5 3.1c2.5 0 4.8 1 6.5 2.6l1.1-1.2a11 11 0 0 0-15.2 0l1.1 1.2a9.4 9.4 0 0 1 6.5-2.6Zm0 3.7c1.5 0 2.9.6 3.9 1.6l1.1-1.2a7.3 7.3 0 0 0-10 0l1.1 1.2c1-1 2.4-1.6 3.9-1.6Zm0 3.6c.7 0 1.3.3 1.8.7l-1.8 2.1-1.8-2.1c.5-.4 1.1-.7 1.8-.7Z" />
    <rect x="48.5" y="1.5" width="24" height="11.5" rx="3.6" fill="none" stroke="currentColor" strokeOpacity="0.4" /><rect x="50" y="3" width="21" height="8.5" rx="2.2" /><path d="M74 5.2v4.2c.8-.3 1.4-1.1 1.4-2.100 0-1-.6-1.800-1.400-2.100Z" fillOpacity="0.45" />
  </svg>
);

/**
 * The drawn iPhone 16 Pro (402 pt wide glass, status bar, Dynamic Island, side keys, home indicator), scaled to
 * the width of its column. It holds a live page on the stage and a still screen in the deck.
 */
export function PhoneFrame({ children, hidden }: { children: ReactNode; hidden?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const id = setInterval(() => setClock(new Date()), 15000);
    return () => {
      ro.disconnect();
      clearInterval(id);
    };
  }, []);
  const k = size.w > 0 ? size.w / 420 : 1;
  const time = `${clock.getHours()}:${String(clock.getMinutes()).padStart(2, "0")}`;
  return (
    <div ref={box} className="iphone" hidden={hidden}>
      <div className="iphone-body" style={{ height: size.h > 0 ? size.h / k : 0, transform: `scale(${k})` }}>
        <i className="iphone-key iphone-k1" /><i className="iphone-key iphone-k2" /><i className="iphone-key iphone-k3" /><i className="iphone-key iphone-k4" />
        <div className="iphone-glass">
          <div className="iphone-bar" aria-hidden="true"><span>{time}</span>{STATUS_ICONS}</div>
          <div className="iphone-island" aria-hidden="true" />
          {children}
          <div className="iphone-home" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

/**
 * A real page of this app in the drawn iPhone. The page gets the phone's bottom safe area as --safe-bottom,
 * like env(safe-area-inset-bottom) on the real device, so its tab bar clears the home indicator.
 */
export function Phone({ src, title, hidden }: { src: string; title: string; hidden?: boolean }) {
  return (
    <PhoneFrame hidden={hidden}>
      <iframe src={src} title={title} onLoad={(e) => e.currentTarget.contentDocument?.documentElement.style.setProperty("--safe-bottom", "34px")} />
    </PhoneFrame>
  );
}

export interface ByteField {
  key: string;
  from: number;
  /** exclusive */
  to: number;
  label: string;
  value?: ReactNode;
}

/** Bytes as hex, each field tinted and named. The legend carries the meaning; colour only groups. */
export function Bytes({ bytes, fields, changed }: { bytes: Uint8Array; fields: ByteField[]; changed?: number }) {
  return (
    <div className="bytes">
      <p className="bytes-hex mono" aria-hidden="true">
        {fields.map((f, i) => (
          <span key={f.key} className={`bf bf-${i % 8}`}>
            {Array.from(bytes.slice(f.from, f.to), (b, j) => (
              <span key={j} className={changed === f.from + j ? "byte byte-changed" : "byte"}>{b.toString(16).padStart(2, "0")}</span>
            ))}
          </span>
        ))}
      </p>
      <dl className="bytes-legend">
        {fields.map((f, i) => (
          <div key={f.key}>
            <dt><span className={`swatch bf-${i % 8}`} aria-hidden="true" />{f.label} <span className="muted mono">{f.from}–{f.to - 1}</span></dt>
            <dd>{f.value ?? <span className="mono">{short(bytes.slice(f.from, f.to))}</span>}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function short(b: Uint8Array | string, head = 8, tail = 4): string {
  const hex = typeof b === "string" ? b : bytesToHex(b);
  return hex.length <= 2 * (head + tail) ? hex : `${hex.slice(0, 2 * head)}…${hex.slice(-2 * tail)}`;
}

export type CheckState = "ok" | "fail" | "wait" | "todo";
const MARK: Record<CheckState, string> = { ok: "✓", fail: "✕", wait: "…", todo: "·" };

/** One line of a process: what was done, in plain words, and the value that proves it. */
export function Check({ state, children, detail }: { state: CheckState; children: ReactNode; detail?: ReactNode }) {
  return (
    <li className={`check check-${state}`}>
      <span className="check-mark" aria-hidden="true">{MARK[state]}</span>
      <div>
        <div className="check-what">{children}</div>
        {detail ? <div className="check-detail">{detail}</div> : null}
      </div>
    </li>
  );
}

/** "Под капака": the technical layer, closed until asked for. */
export function Hood({ label, children, open }: { label: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="hood" open={open}>
      <summary>{label}</summary>
      <div className="hood-body">{children}</div>
    </details>
  );
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="sfacts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

interface TreeNode {
  hash: Uint8Array;
  size: number;
  left?: TreeNode;
  right?: TreeNode;
}

/** RFC 6962: the largest power of two smaller than n splits the leaves. */
function build(leaves: ReadonlyArray<Uint8Array>): TreeNode {
  const n = leaves.length;
  if (n === 1) return { hash: leafHash(leaves[0]!), size: 1 };
  let k = 1;
  while (k * 2 < n) k *= 2;
  const left = build(leaves.slice(0, k));
  const right = build(leaves.slice(k));
  return { hash: nodeHash(left.hash, right.hash), size: n, left, right };
}

/** The top of the day's Merkle tree, computed here from the records the phone holds. */
export function Tree({ leaves, depth = 3, labels }: { leaves: ReadonlyArray<Uint8Array>; depth?: number; labels: { root: string; records: (n: number) => string; more: string } }) {
  if (leaves.length === 0) return null;
  const root = build(leaves);
  const rows: TreeNode[][] = [[root]];
  for (let d = 1; d <= depth; d++) {
    const next = rows[d - 1]!.flatMap((n) => (n.left && n.right ? [n.left, n.right] : []));
    if (next.length === 0) break;
    rows.push(next);
  }
  const cut = rows[rows.length - 1]!.some((n) => n.left);
  return (
    <div className="tree" role="img" aria-label={`${labels.root} ${bytesToHex(root.hash)}`}>
      {rows.map((row, d) => (
        <div key={d} className="tree-row">
          {row.map((n, i) => (
            <div key={i} className={`tree-node ${d === 0 ? "tree-root" : ""}`} style={{ flexGrow: n.size }}>
              <span className="mono">{bytesToHex(n.hash).slice(0, d === 0 ? 16 : 8)}…</span>
              <span className="tree-size">{d === 0 ? labels.root : labels.records(n.size)}</span>
            </div>
          ))}
        </div>
      ))}
      {cut ? <p className="tree-more">{labels.more}</p> : null}
    </div>
  );
}
