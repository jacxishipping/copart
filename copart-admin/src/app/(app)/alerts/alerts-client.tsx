"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/shell";
import { EmptyState, Toast, useToast } from "@/components/ui";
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

type FilterTab = "all" | "queued" | "sent" | "failed";

export function AlertsPage() {
  const { toast, show } = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [unsent, setUnsent] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>("all");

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

  const filtered = useMemo(() => {
    const list = rows ?? [];
    if (filter === "queued") return list.filter((r) => !r.sentAt && !r.error);
    if (filter === "sent") return list.filter((r) => Boolean(r.sentAt) && !r.error);
    if (filter === "failed") return list.filter((r) => Boolean(r.error));
    return list;
  }, [rows, filter]);

  const when = (s: string) => new Date(s).toLocaleString();

  return (
    <>
      <PageHeader
        title="Alerts"
        sub="Watched lots at or below target price and saved search matches"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn sm"
            onClick={() => void act("read")}
            disabled={busy !== null || unsent === 0}
          >
            <IconCheck size={14} />
            Mark all read{unsent > 0 ? ` (${unsent})` : ""}
          </button>
          <button
            type="button"
            className="btn primary sm"
            onClick={() => void act("run")}
            disabled={busy !== null}
          >
            <IconBell size={14} />
            {busy === "run" ? "Checking…" : "Check now"}
          </button>
        </div>
      </PageHeader>

      <div className="content">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center rounded-md border border-[var(--line-strong)] bg-[var(--bg)] p-0.5">
            {(
              [
                ["all", "All"],
                ["queued", "Queued"],
                ["sent", "Sent"],
                ["failed", "Failed"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`rounded-[5px] px-3 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  filter === id
                    ? "bg-[var(--surface-2)] text-[var(--fg)]"
                    : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <Link href="/settings" className="text-[12.5px] text-[var(--fg-muted)] hover:text-[var(--fg)]">
            Configure webhook / delivery targets →
          </Link>
        </div>

        <div className="tablecard">
          {rows === null ? (
            <div className="space-y-3 p-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="sk w-70" style={{ height: 14 }} />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No alerts to display"
              hint="Add a target price on a watched lot or enable the bell on a saved search, then press Check now."
            />
          ) : (
            <div className="tablescroll">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 170 }}>When</th>
                    <th style={{ width: 100 }}>Kind</th>
                    <th>Alert</th>
                    <th style={{ width: 110 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.id}>
                      <td className="faint mono text-[12px]">{when(r.createdAt)}</td>
                      <td>
                        <span className="badge neutral">
                          {r.kind === "watch_target" ? "watch" : "search"}
                        </span>
                      </td>
                      <td>
                        <div className="cellmain">{r.title}</div>
                        {r.body && <div className="cellsub">{r.body}</div>}
                      </td>
                      <td>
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
          )}
        </div>
      </div>
      <Toast toast={toast} />
    </>
  );
}
