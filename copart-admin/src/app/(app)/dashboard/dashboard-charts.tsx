"use client";

import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type StateDatum = {
  state: string;
  lots: number;
};

type DayDatum = {
  day: string;
  lots: number;
};

function StateTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { value?: number }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const val = payload[0]?.value ?? 0;
  return (
    <div className="rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] px-3 py-2 text-[12px] shadow-[var(--shadow-2)]">
      <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--fg-faint)]">
        State · {label}
      </div>
      <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-[var(--fg)]">
        {val.toLocaleString()} lots
      </div>
    </div>
  );
}

function AuctionTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { value?: number }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const val = payload[0]?.value ?? 0;
  return (
    <div className="rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] px-3 py-2 text-[12px] shadow-[var(--shadow-2)]">
      <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--fg-faint)]">
        Auction Date · {label}
      </div>
      <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-[var(--fg)]">
        {val.toLocaleString()} scheduled lots
      </div>
    </div>
  );
}

export function DashboardAnalyticsCard({
  states,
  upcomingDays,
}: {
  states: StateDatum[];
  upcomingDays: DayDatum[];
}) {
  const [tab, setTab] = useState<"states" | "schedule">(
    upcomingDays.length >= 2 ? "schedule" : "states"
  );
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <div className="card">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="card-title">
            {tab === "schedule" ? "Upcoming Auction Volume" : "Inventory by Yard State"}
          </h2>
          <p className="card-sub" style={{ marginBottom: 0 }}>
            {tab === "schedule"
              ? "Scheduled lot volume across upcoming auction dates"
              : "Top 10 states by active vehicle count across Copart & IAAI"}
          </p>
        </div>

        <div className="inline-flex items-center rounded-md border border-[var(--line-strong)] bg-[var(--bg)] p-0.5">
          <button
            type="button"
            onClick={() => setTab("schedule")}
            className={`rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
              tab === "schedule"
                ? "bg-[var(--surface-2)] text-[var(--fg)]"
                : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
            }`}
          >
            Auction Timeline
          </button>
          <button
            type="button"
            onClick={() => setTab("states")}
            className={`rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
              tab === "states"
                ? "bg-[var(--surface-2)] text-[var(--fg)]"
                : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
            }`}
          >
            Top States
          </button>
        </div>
      </div>

      <div className="h-[252px] w-full pt-2">
        {!mounted ? (
          <div className="h-full w-full animate-pulse rounded-md bg-[var(--surface-2)]" />
        ) : tab === "schedule" ? (
          upcomingDays.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[13px] text-[var(--fg-faint)]">
              No dated upcoming auctions indexed yet
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={upcomingDays} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                <defs>
                  <linearGradient id="geistAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="day"
                  tick={{ fill: "var(--fg-muted)", fontSize: 11, fontFamily: "var(--font-mono)" }}
                  axisLine={{ stroke: "var(--line)" }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: "var(--fg-faint)", fontSize: 11, fontFamily: "var(--font-mono)" }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) =>
                    v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : String(v)
                  }
                />
                <Tooltip content={<AuctionTooltip />} />
                <Area
                  type="monotone"
                  dataKey="lots"
                  stroke="var(--accent)"
                  strokeWidth={2}
                  fill="url(#geistAreaFill)"
                  activeDot={{ r: 4, fill: "var(--fg)", stroke: "var(--bg)", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          )
        ) : states.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[13px] text-[var(--fg-faint)]">
            No state distribution yet
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={states} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="state"
                tick={{ fill: "var(--fg-muted)", fontSize: 11, fontFamily: "var(--font-mono)" }}
                axisLine={{ stroke: "var(--line)" }}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: "var(--fg-faint)", fontSize: 11, fontFamily: "var(--font-mono)" }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v: number) =>
                  v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : String(v)
                }
              />
              <Tooltip
                content={<StateTooltip />}
                cursor={{ fill: "var(--surface-2)", opacity: 0.7 }}
              />
              <Bar dataKey="lots" fill="var(--fg)" radius={[4, 4, 0, 0]} maxBarSize={36} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

/** Backwards-compatible alias. */
export function YardStatesChart({ data }: { data: StateDatum[] }) {
  return <DashboardAnalyticsCard states={data} upcomingDays={[]} />;
}
