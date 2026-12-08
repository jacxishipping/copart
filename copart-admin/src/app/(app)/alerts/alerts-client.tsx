"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/shell";
import { Alert, Toast, useToast } from "@/components/ui";
import { IconBell, IconCheck } from "@/components/icons";

type Row = {
  id: string;
  kind: string;
  subject: string;
  title: string;
  body: string | null;
  sentAt: string | null;
  error: string | null;
  createdAt: string;
};

/**
 * Alert history.
 *
 * Without this the alert rows were write-only: the worker produced them and
 * nothing in the UI ever showed one. The values here come from the enrichment
 * pass, so the counter is also how you tell whether delivery is working.
 */
export function AlertsPage() {
  const { toast, show } = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [unsent, setUnsent] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/alerts?limit=100", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Could not load alerts");
      setRows(d.alerts ?? []);
      setUnsent(d.unsent ?? 0);
    } catch (e) {
      setRows([]);
      show("err", e instanceof Error ? e.message : "Could not load alerts");
    }
  }, [show]);

  useEffect(() => {
    void load();
    // `show` is a new closure every render; adding it would refetch forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(action: "run" | "read") {
    setBusy(action);
    try {
      const r = await fetch("/api/alerts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Request failed");
      await load();
      if (action === "run") {
        show(
          "ok",
          `${d.created} new, ${d.sent} sent, ${d.skipped} awaiting a channel.`
        );
      } else {
        show("ok", `${d.count} marked as seen.`);
      }
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(null);
    }
  }

  const when = (s: string) => new Date(s).toLocaleString();

  return (
    <>
      <PageHeader
        title="Alerts"
        sub="Watched lots at or under target, and saved searches that gained matches. Evaluated after every scrape."
      />
      <div className="content">
        <section className="card">
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            <button
              className="btn"
              onClick={() => void act("run")}
              disabled={busy !== null}
            >
              <IconBell size={15} />
              {busy === "run" ? "Checking…" : "Check now"}
            </button>
            <button
              className="btn ghost"
              onClick={() => void act("read")}
              disabled={busy !== null || unsent === 0}
              title={
                unsent === 0
                  ? "Nothing unseen"
                  : `Mark ${unsent} unseen alert${unsent === 1 ? "" : "s"} as read`
              }
            >
              <IconCheck size={15} />
              Mark all read
            </button>
            <div className="spacer" style={{ flex: 1 }} />
            {unsent > 0 && (
              <span className="badge warn">{unsent} unseen</span>
            )}
          </div>

          <p className="card-sub" style={{ marginTop: 10 }}>
            Delivery targets live in Settings. Without one, alerts are recorded
            here and stay queued rather than being lost.
          </p>
        </section>

        <section className="card">
          {rows === null ? (
            <p className="faint">Loading…</p>
          ) : rows.length === 0 ? (
            <Alert tone="ok">
              No alerts yet. Add a target price on a watched lot, or turn on the
              bell for a saved search, then press Check now.
            </Alert>
          ) : (
            <div className="tablecard">
              <div className="tablescroll">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Kind</th>
                      <th>Alert</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td className="faint" style={{ whiteSpace: "nowrap" }}>
                          {when(r.createdAt)}
                        </td>
                        <td>
                          <span className="badge neutral">
                            {r.kind === "watch_target" ? "watch" : "search"}
                          </span>
                        </td>
                        <td>
                          <div>{r.title}</div>
                          {r.body && (
                            <div className="faint" style={{ fontSize: 11 }}>
                              {r.body}
                            </div>
                          )}
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {r.error ? (
                            <span className="badge bad" title={r.error}>
                              failed
                            </span>
                          ) : r.sentAt ? (
                            <span className="badge good">sent</span>
                          ) : (
                            <span className="badge warn">queued</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>
      <Toast toast={toast} />
    </>
  );
}
