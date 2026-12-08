import { prisma } from "@/lib/db";
import { getPrincipal } from "@/lib/auth";
import { recentRuns } from "@/lib/jobs";

export const dynamic = "force-dynamic";

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : new Intl.NumberFormat("en-US").format(n);

const money = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : "$" + new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);

function ago(d: Date | null | undefined) {
  if (!d) return "never";
  const s = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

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
  const cov = {
    images: (100 * withImages) / total,
    enriched: (100 * enriched) / total,
  };

  return (
    <>
      <div className="topbar">
        <h1>Overview</h1>
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 12.5 }}>
          Last crawl {ago(agg._max.scrapedAt)}
        </span>
      </div>

      <div className="content">
        <div className="kpis">
          <div className="kpi">
            <div className="v">{fmt(lots)}</div>
            <div className="l">Lots</div>
            <div className="s">{fmt(sales)} sales</div>
          </div>
          <div className="kpi">
            <div className="v">{money(agg._sum.currentBid)}</div>
            <div className="l">Open bid value</div>
          </div>
          <div className="kpi">
            <div className="v">{fmt(enriched)}</div>
            <div className="l">Enriched</div>
            <div className="bar">
              <i style={{ width: `${cov.enriched.toFixed(1)}%` }} />
            </div>
          </div>
          <div className="kpi">
            <div className="v">{cov.images.toFixed(1)}%</div>
            <div className="l">Image coverage</div>
            <div className="bar">
              <i style={{ width: `${cov.images.toFixed(1)}%` }} />
            </div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 14 }}>
          <div className="card">
            <div className="section-title" style={{ marginTop: 0 }}>
              Recent job runs
            </div>
            {runs.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>
                No runs yet. Start one from the Jobs page.
              </p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Lots</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id} style={{ cursor: "default" }}>
                      <td>{r.jobName}</td>
                      <td>
                        <span
                          className={
                            "badge " +
                            (r.status === "success"
                              ? "good"
                              : r.status === "failed"
                                ? "bad"
                                : r.status === "running"
                                  ? "warn"
                                  : "neutral")
                          }
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="muted">{ago(r.startedAt)}</td>
                      <td>{fmt(r.lotsWritten)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <div className="section-title" style={{ marginTop: 0 }}>
              Top states
            </div>
            <table>
              <tbody>
                {states.map((s) => (
                  <tr key={s.yardState ?? "unknown"} style={{ cursor: "default" }}>
                    <td>{s.yardState || "—"}</td>
                    <td style={{ textAlign: "right" }} className="muted">
                      {fmt(s._count._all)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <p className="muted" style={{ fontSize: 12, marginTop: 26 }}>
          Signed in as {p?.email}. Data is read from Postgres; jobs run on the
          worker.
        </p>
      </div>
    </>
  );
}
