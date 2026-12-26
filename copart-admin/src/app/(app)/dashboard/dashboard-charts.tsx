"use client";

import { useEffect, useState } from "react";
import {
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

type TooltipProps = {
  active?: boolean;
  payload?: { value?: number; payload?: StateDatum }[];
  label?: string;
};

function GeistTooltip({ active, payload, label }: TooltipProps) {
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

export function YardStatesChart({ data }: { data: StateDatum[] }) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!data.length) {
    return (
      <div className="flex h-[240px] items-center justify-center text-[13px] text-[var(--fg-faint)]">
        No state distribution yet
      </div>
    );
  }

  return (
    <div className="h-[248px] w-full pt-2">
      {mounted ? (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
            <CartesianGrid
              stroke="var(--line)"
              strokeDasharray="3 3"
              vertical={false}
            />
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
              content={<GeistTooltip />}
              cursor={{ fill: "var(--surface-2)", opacity: 0.7 }}
            />
            <Bar
              dataKey="lots"
              fill="var(--fg)"
              radius={[4, 4, 0, 0]}
              maxBarSize={36}
            />
          </BarChart>
        </ResponsiveContainer>
      ) : (
        <div className="h-full w-full animate-pulse rounded-md bg-[var(--surface-2)]" />
      )}
    </div>
  );
}
