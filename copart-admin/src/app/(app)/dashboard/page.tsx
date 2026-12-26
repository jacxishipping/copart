import { prisma } from "@/lib/db";
import { getPrincipal } from "@/lib/auth";
import { recentRuns } from "@/lib/jobs";
import { PageHeader } from "@/components/shell";
import { ago as agoStr, fmtCompact, fmtInt, moneyCompact, pct, tone } from "@/lib/format";
import { EmptyState } from "@/components/ui";
import { ArrowUpRight, Play, Sparkles } from "lucide-react";
import Link from "next/link";
import { HealthStrip, LiveEventFeed } from "./live-telemetry";
import { YardStatesChart } from "./dashboard-charts";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const p = await getPrincipal();

  const [lots, sales, enriched, withImages, agg, runs, states] =
    await Promise.all([
      prisma.lot.count(),
      prisma.sale.count(),
      prisma.lot.count({ where: { detailEnriched: 1 } }),
      prisma.lot.count({ where: { imageCount: { gt: 0 } } }),
      prisma.lot.aggregate({
        _sum: { currentBid: true },
        _max: { scrapedAt: true },
      }),
      recentRuns(8),
      prisma.lot.groupBy({
        by: ["yardState"],
        _count: { _all: true },
        orderBy: { _count: { yardState: "desc" } },
        take: 10,
      }),
    ]);

  const total = lots || 1;
  const chartStates = states
    .filter((s) => s.yardState)
    .map((s) => ({ state: s.yardState ?? "—", lots: s._count._all }));

  return (
    <>
      <PageHeader
        title="Overview"
        sub={`Last catalog sync ${agoStr(agg._max.scrapedAt)} · Signed in as ${p?.email ?? ""}`}
      >
        <div className="flex items-center gap-2">
          <Link href="/deals" className="btn sm">
            <Sparkles size={13.5} />
            Deals Finder
          </Link>
          <Link href="/jobs" className="btn primary sm">
            <Play size={13} />
            Run Job
          </Link>
        </div>
      </PageHeader>

      <div className="content">
        <HealthStrip />

        {/* 4 Geist Metric Cards */}
        <div className="kpis">
          <div className="kpi">
            <div className="l">Active Catalog Lots</div>
            <div className="v" title={fmtInt(lots)}>
              {fmtCompact(lots)}
            </div>
            <div className="s">
              {fmtInt(sales)} scheduled sales · {fmtInt(states.length)}+ states
            </div>
          </div>

          <div className="kpi">
            <div className="l">Open Bid Volume</div>
            <div className="v">{moneyCompact(agg._sum.currentBid)}</div>
            <div className="s">aggregate active high bids</div>
          </div>

          <div className="kpi">
            <div className="l">Detail Enriched</div>
            <div className="v">{pct(enriched, total)}</div>
            <div className="s">
              {fmtInt(enriched)} of {fmtInt(lots)} lots
            </div>
            <div className="bar">
              <i style={{ width: `${Math.min(100, (100 * enriched) / total)}%` }} />
            </div>
          </div>

          <div className="kpi">
            <div className="l">Photo Coverage</div>
            <div className="v">{pct(withImages, total)}</div>
            <div className="s">{fmtInt(withImages)} lots with imagery</div>
            <div className="bar">
              <i style={{ width: `${Math.min(100, (100 * withImages) / total)}%` }} />
            </div>
          </div>
        </div>

        {/* Analytics & Telemetry Bento Grid */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left 7 cols: Recharts Yard States + Vercel Deployment-Style Recent Runs */}
          <div className="space-y-5 lg:col-span-7">
            <div className="card">
              <div className="mb-1 flex items-center justify-between">
                <div>
                  <h2 className="card-title">Inventory by Yard State</h2>
                  <p className="card-sub" style={{ marginBottom: 4 }}>
                    Top 10 states by active vehicle count across Copart &amp; IAAI
                  </p>
                </div>
                <Link
                  href="/lots"
                  className="inline-flex items-center gap-1 text-[12.5px] text-[var(--fg-muted)] hover:text-[var(--fg)]"
                >
                  Explore catalog
                  <ArrowUpRight size={13.5} />
                </Link>
              </div>
              <YardStatesChart data={chartStates} />
            </div>

            <div className="card" style={{ padding: 0 }}>
              <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
                <div>
                  <h2 className="text-[14px] font-semibold tracking-[-0.015em]">
                    Recent Pipeline Runs
                  </h2>
                </div>
                <Link
                  href="/jobs"
                  className="inline-flex items-center gap-1 text-[12.5px] text-[var(--fg-muted)] hover:text-[var(--fg)]"
                >
                  View all
                  <ArrowUpRight size={13.5} />
                </Link>
              </div>

              {runs.length === 0 ? (
                <EmptyState
                  title="No pipeline runs yet"
                  hint="Trigger a catalog crawl, enrichment pass, or auction sniper from Jobs."
                />
              ) : (
                <div>
                  {runs.map((r) => (
                    <Link
                      key={r.id}
                      href="/jobs"
                      className="v-deploy-row clickable text-inherit hover:no-underline"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className={"badge " + tone(r.status)}>{r.status}</span>
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-[var(--fg)]">
                            {r.jobName}
                          </div>
                          <div className="font-mono text-[11px] text-[var(--fg-faint)]">
                            {r.trigger} · {r.id.slice(-8)}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-5 text-right">
                        <div>
                          <div className="font-mono text-[12.5px] font-medium text-[var(--fg)]">
                            {fmtInt(r.lotsWritten)} lots
                          </div>
                          <div className="text-[11.5px] text-[var(--fg-faint)]">
                            {agoStr(r.startedAt)}
                          </div>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right 5 cols: Real-Time SSE Stream + Quick Platform Shortcuts */}
          <div className="space-y-5 lg:col-span-5">
            <LiveEventFeed />

            <div className="card">
              <h2 className="card-title">Platform Endpoints</h2>
              <p className="card-sub">Direct developer access to your live stack</p>
              <div className="divide-y divide-[var(--line)] rounded-md border border-[var(--line)] bg-[var(--bg)]">
                {[
                  { label: "REST API v1", path: "/api/v1/lots", href: "/docs" },
                  { label: "GraphQL API", path: "/api/graphql", href: "/api/graphql" },
                  { label: "MCP AI Tools", path: "/api/mcp", href: "/docs" },
                  { label: "SSE Stream", path: "/api/v1/stream", href: "/docs" },
                ].map((ep) => (
                  <Link
                    key={ep.label}
                    href={ep.href}
                    className="flex items-center justify-between px-3.5 py-2.5 text-[13px] text-[var(--fg)] transition-colors hover:bg-[var(--surface-2)] hover:no-underline"
                  >
                    <span className="font-medium">{ep.label}</span>
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-[var(--fg-muted)]">
                      {ep.path}
                      <ArrowUpRight size={12.5} />
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
