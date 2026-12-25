import { prisma } from "@/lib/db";
import { getPrincipal } from "@/lib/auth";
import { recentRuns } from "@/lib/jobs";
import { PageHeader } from "@/components/shell";
import { ago as agoStr, fmtCompact, fmtInt, moneyCompact, pct, tone } from "@/lib/format";
import { EmptyState } from "@/components/ui";
import Link from "next/link";
import { LiveTelemetry } from "./live-telemetry";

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
      recentRuns(6),
      prisma.lot.groupBy({
        by: ["yardState"],
        _count: { _all: true },
        orderBy: { _count: { yardState: "desc" } },
        take: 8,
      }),
    ]);

  const total = lots || 1;
  const maxState = Math.max(1, ...states.map((s) => s._count._all));

  return (
    <>
      <PageHeader title="Overview" sub="Catalog health at a glance">
        <span className="muted" style={{ fontSize: 12 }}>
          Last crawl {agoStr(agg._max.scrapedAt)}
        </span>
      </PageHeader>

      <div className="content">
        <LiveTelemetry />
        <div className="kpis">
          <div className="kpi">
            <div className="l">Lots</div>
            <div className="v" title={fmtInt(lots)}>
              {fmtCompact(lots)}
            </div>
            <div className="s">
              across {fmtInt(sales)} sales · {fmtInt(states.length)}+ states
            </div>
          </div>

          <div className="kpi">
            <div className="l">Open bid value</div>
            <div className="v">{moneyCompact(agg._sum.currentBid)}</div>
            <div className="s">sum of current bids</div>
          </div>

          <div className="kpi">
            <div className="l">Enriched</div>
            <div className="v">{pct(enriched, total)}</div>
            <div className="s">
              {fmtInt(enriched)} of {fmtInt(lots)}
            </div>
            <div className="bar">
              <i style={{ width: `${Math.min(100, (100 * enriched) / total)}%` }} />
            </div>
          </div>

          <div className="kpi">
            <div className="l">Image coverage</div>
            <div className="v">{pct(withImages, total)}</div>
            <div className="s">{fmtInt(withImages)} lots with photos</div>
            <div className="bar">
              <i style={{ width: `${Math.min(100, (100 * withImages) / total)}%` }} />
            </div>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1.5fr) minmax(0, 1fr)",
            gap: 14,
            alignItems: "start",
          }}
          className="dash-grid"
        >
          <div className="card" style={{ padding: 0 }}>
            <div
              className="row"
              style={{
                justifyContent: "space-between",
                padding: "14px 18px 12px",
                borderBottom: "1px solid var(--line)",
              }}
            >
              <strong style={{ fontSize: 13 }}>Recent job runs</strong>
              <Link href="/jobs" style={{ fontSize: 12 }}>
                All jobs
              </Link>
            </div>
            {runs.length === 0 ? (
              <EmptyState
                title="No runs yet"
                hint="Start a crawl from the Jobs page to populate the catalog."
              />
            ) : (
              <div className="tablescroll">
                <table>
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Status</th>
                      <th>Started</th>
                      <th className="right">Lots</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((r) => (
                      <tr key={r.id}>
                        <td>{r.jobName}</td>
                        <td>
                          <span className={"badge " + tone(r.status)}>
                            {r.status}
                          </span>
                        </td>
                        <td className="muted">{agoStr(r.startedAt)}</td>
                        <td className="right">{fmtInt(r.lotsWritten)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 0 }}>
            <div
              style={{
                padding: "14px 18px 12px",
                borderBottom: "1px solid var(--line)",
              }}
            >
              <strong style={{ fontSize: 13 }}>Top yard states</strong>
            </div>
            <div style={{ padding: "8px 10px 12px" }}>
              {states.map((s) => (
                <div
                  key={s.yardState ?? "unknown"}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "34px 1fr auto",
                    gap: 10,
                    alignItems: "center",
                    padding: "4px 8px",
                  }}
                  title={`${s.yardState ?? "Unknown"}: ${fmtInt(s._count._all)}`}
                >
                  <span className="mono muted" style={{ fontSize: 11.5 }}>
                    {s.yardState || "—"}
                  </span>
                  <span className="bar" style={{ marginTop: 0 }}>
                    <i
                      style={{ width: `${(100 * s._count._all) / maxState}%` }}
                    />
                  </span>
                  <span
                    className="num muted"
                    style={{ fontSize: 11.5, minWidth: 52, textAlign: "right" }}
                  >
                    {fmtCompact(s._count._all)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <p className="faint" style={{ fontSize: 11.5, marginTop: 24 }}>
          Signed in as {p?.email}. Data is read from Postgres; jobs run on the
          worker.
        </p>
      </div>

      <style>{`
        @media (max-width: 1000px) {
          .dash-grid { grid-template-columns: 1fr !important; }
        }
      `}</style>
    </>
  );
}
