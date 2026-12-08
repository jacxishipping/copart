"use client";
import { useCallback, useEffect, useState } from "react";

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

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(action);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [action]);

  const load = useCallback(async () => {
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
    }
  }, [page, debounced]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="topbar">
        <h1>Audit log</h1>
        <div className="spacer" />
        <input
          placeholder="Filter by action…"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          style={{ width: 220 }}
        />
      </div>
      <div className="content">
        {err && <p style={{ color: "var(--bad)", fontSize: 13 }}>{err}</p>}
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ overflow: "auto", maxHeight: "calc(100vh - 232px)" }}>
            <table>
              <thead>
                <tr>
                  <th style={{ cursor: "default" }}>When</th>
                  <th style={{ cursor: "default" }}>Actor</th>
                  <th style={{ cursor: "default" }}>Action</th>
                  <th style={{ cursor: "default" }}>Target</th>
                  <th style={{ cursor: "default" }}>Detail</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      No entries.
                    </td>
                  </tr>
                )}
                {rows.map((r) => (
                  <tr key={r.id} style={{ cursor: "default" }}>
                    <td className="muted">
                      {new Date(r.createdAt)
                        .toISOString()
                        .replace("T", " ")
                        .slice(0, 19)}
                    </td>
                    <td>{r.user?.email ?? "—"}</td>
                    <td>
                      <span className="badge neutral">{r.action}</span>
                    </td>
                    <td className="muted">{r.target ?? "—"}</td>
                    <td
                      className="muted mono"
                      style={{
                        maxWidth: 380,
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
          </div>
        </div>
        <div className="pager">
          <button
            className="btn sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Prev
          </button>
          <button
            className="btn sm"
            disabled={page >= pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
          <span className="muted" style={{ fontSize: 12.5 }}>
            {new Intl.NumberFormat("en-US").format(total)} entries
          </span>
        </div>
      </div>
    </>
  );
}
