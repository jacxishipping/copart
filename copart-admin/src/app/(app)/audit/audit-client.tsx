"use client";
import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/shell";
import { Alert, EmptyState, SkeletonRows } from "@/components/ui";
import { fmtInt, stamp } from "@/lib/format";
import { IconSearch, IconX } from "@/components/icons";

type Row = {
  id: string;
  action: string;
  target: string | null;
  detail: unknown;
  createdAt: string;
  user: { email: string } | null;
};

export function AuditPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [debounced, setDebounced] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(action);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [action]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const u = new URLSearchParams({ page: String(page), perPage: "60" });
      if (debounced) u.set("action", debounced);
      const r = await fetch(`/api/audit?${u}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      setRows(d.rows);
      setTotal(d.total);
      setPages(d.pages);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setLoading(false);
    }
  }, [page, debounced]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <PageHeader title="Audit log" sub="Every privileged action, in order">
        <div className="search" style={{ width: "min(240px, 40vw)" }}>
          <IconSearch size={15} />
          <input
            placeholder="Filter by action…"
            value={action}
            onChange={(e) => setAction(e.target.value)}
            aria-label="Filter by action"
            style={{ paddingRight: action ? 30 : undefined }}
          />
          {action && (
            <button
              className="btn ghost icon"
              style={{ position: "absolute", right: 2, width: 26, minHeight: 26 }}
              onClick={() => setAction("")}
              aria-label="Clear filter"
            >
              <IconX size={13} />
            </button>
          )}
        </div>
      </PageHeader>

      <div className="content">
        {err && (
          <div style={{ marginBottom: 12 }}>
            <Alert tone="err">{err}</Alert>
          </div>
        )}

        <div className="tablecard">
          <div className="tablescroll" style={{ maxHeight: "calc(100vh - 250px)" }}>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 150 }}>When</th>
                  <th>Actor</th>
                  <th style={{ width: 150 }}>Action</th>
                  <th>Target</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {loading && !rows.length && <SkeletonRows rows={10} cols={5} />}
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="muted">{stamp(r.createdAt)}</td>
                    <td>{r.user?.email ?? <span className="faint">system</span>}</td>
                    <td>
                      <span className="badge neutral plain mono" style={{ fontSize: 11 }}>
                        {r.action}
                      </span>
                    </td>
                    <td className="muted">{r.target ?? "—"}</td>
                    <td
                      className="muted mono"
                      style={{
                        maxWidth: 400,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                      title={r.detail ? JSON.stringify(r.detail) : ""}
                    >
                      {r.detail ? JSON.stringify(r.detail) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {!loading && rows.length === 0 && !err && (
              <EmptyState
                title="No audit entries"
                hint={
                  debounced
                    ? `Nothing matches “${debounced}”.`
                    : "Actions appear here as users and jobs operate the system."
                }
              />
            )}
          </div>
        </div>

        <div className="pager">
          <span className="range-text">
            {fmtInt(total)} {total === 1 ? "entry" : "entries"} · page {page} of{" "}
            {pages}
          </span>
          <div style={{ flex: 1 }} />
          <button
            className="btn sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Prev
          </button>
          <button
            className="btn sm"
            disabled={page >= pages || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </div>
    </>
  );
}
