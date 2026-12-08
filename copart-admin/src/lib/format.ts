/** Shared formatting. One place, so numbers never disagree across pages. */
import type { ReactNode } from "react";

const nf = new Intl.NumberFormat("en-US");

/** Integer with thousands separators; em dash for missing values. */
export function fmtInt(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : nf.format(n);
}

const mf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Whole dollars. */
export function money(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : "$" + mf.format(n);
}

/** Compact money for KPI tiles: $1.2M. */
export function moneyCompact(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (Math.abs(n) >= 1_000_000)
    return "$" + (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (Math.abs(n) >= 10_000)
    return "$" + Math.round(n / 1000) + "k";
  return "$" + mf.format(n);
}

/** Compact counts for dense UI: 462.8k. */
export function fmtCompact(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (Math.abs(n) >= 1_000_000)
    return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (Math.abs(n) >= 10_000)
    return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return nf.format(n);
}

export function pct(part: number, whole: number): string {
  if (!whole) return "0%";
  const v = (100 * part) / whole;
  return v < 10 ? v.toFixed(1) + "%" : Math.round(v) + "%";
}

/** Relative time. Small numbers stay short: 4m, 3h, 2d. */
export function ago(d: Date | string | null | undefined): string {
  if (!d) return "never";
  const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 0) return "just now";
  if (s < 45) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 2592000) return `${Math.floor(s / 86400)}d ago`;
  return new Date(d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Fixed local timestamp, no timezone drift in a table cell. */
export function stamp(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const x = new Date(d);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(
    x.getHours()
  )}:${p(x.getMinutes())}`;
}

/** Elapsed between two instants; end defaults to now for in-flight runs. */
export function duration(
  a: Date | string | null | undefined,
  b: Date | string | null | undefined
): string {
  if (!a) return "—";
  const end = b ? new Date(b).getTime() : Date.now();
  const s = Math.max(0, Math.floor((end - new Date(a).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Status word → badge tone. Keeps color meaning identical everywhere. */
export function tone(status: string | null | undefined): string {
  switch (status) {
    case "success":
    case "active":
      return "good";
    case "running":
    case "queued":
      return "warn";
    case "failed":
    case "cancelled":
      return "bad";
    default:
      return "neutral";
  }
}

/** Text or an em dash, so empty cells read as empty rather than broken. */
export function orDash(v: ReactNode): ReactNode {
  return v === null || v === undefined || v === "" ? "—" : v;
}

/** Auction dates arrive as ISO strings; a table cell wants YYYY-MM-DD only. */
export function day(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
}
