"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Toast, useToast } from "@/components/ui";
import { IconCheck, IconX } from "@/components/icons";

/**
 * Alert delivery targets.
 *
 * Separate component because it has its own load/save/test cycle; folding it
 * into the settings form would make the Save button ambiguous about what it
 * saves.
 */

type Hook = {
  id: string;
  kind: string;
  url: string; // masked by the API
  urlEnding?: string;
  chatId: string | null;
  enabled: boolean;
  createdAt: string;
};

const KINDS: { value: string; label: string; hint: string }[] = [
  {
    value: "discord",
    label: "Discord",
    hint: "Server settings → Integrations → Webhooks → Copy Webhook URL.",
  },
  {
    value: "slack",
    label: "Slack",
    hint: "Create an Incoming Webhook for the channel you want alerts in.",
  },
  {
    value: "telegram",
    label: "Telegram",
    hint: "Use the bot API sendMessage URL; a chat id is required.",
  },
  {
    value: "generic",
    label: "Generic JSON",
    hint: "POSTs {title, body} — useful for Zapier, n8n, or your own endpoint.",
  },
];

export function DeliveryTargets() {
  const { toast, show } = useToast();
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [kind, setKind] = useState("discord");
  const [url, setUrl] = useState("");
  const [chatId, setChatId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/webhooks", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Could not load");
      setHooks(d.webhooks ?? []);
    } catch (e) {
      setHooks([]);
      show("err", e instanceof Error ? e.message : "Could not load");
    }
  }, [show]);

  useEffect(() => {
    void load();
    // `show` is a fresh closure each render; including it here would refetch
    // on every state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy("add");
    try {
      const r = await fetch("/api/webhooks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, url, chatId: chatId || null }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Could not save");
      setUrl("");
      setChatId("");
      await load();
      show("ok", "Delivery target saved. Send a test to confirm.");
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(null);
    }
  }

  async function test(id: string) {
    setBusy(id);
    try {
      const r = await fetch("/api/webhooks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "test", id }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Delivery failed");
      show("ok", "Test delivered — check the channel.");
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Delivery failed");
    } finally {
      setBusy(null);
    }
  }

  async function toggle(id: string, enabled: boolean) {
    setBusy(id);
    try {
      const r = await fetch("/api/webhooks", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, enabled }),
      });
      if (!r.ok) throw new Error("Could not update");
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Could not update");
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setBusy(id);
    try {
      const r = await fetch(`/api/webhooks?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!r.ok) throw new Error("Could not remove");
      await load();
      show("ok", "Delivery target removed.");
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Could not remove");
    } finally {
      setBusy(null);
    }
  }

  const hint = KINDS.find((k) => k.value === kind)?.hint;

  return (
    <section className="card">
      <h2 className="card-title">Alert delivery</h2>
      <p className="card-sub">
        Watchlist targets and saved searches are evaluated after every scrape.
        Without a target here they still appear in-app but are not sent.
      </p>

      {hooks === null ? (
        <p className="faint">Loading…</p>
      ) : hooks.length === 0 ? (
        <Alert tone="err">
          No delivery target yet — alerts are recorded but nothing is sent.
        </Alert>
      ) : (
        <div className="tablecard">
          <div className="tablescroll">
            <table>
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Endpoint</th>
                  <th>On</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {hooks.map((h) => (
                  <tr key={h.id}>
                    <td>{KINDS.find((k) => k.value === h.kind)?.label ?? h.kind}</td>
                    <td className="mono faint">
                      {h.url}
                      {h.chatId ? ` · chat ${h.chatId}` : ""}
                    </td>
                    <td>
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={h.enabled}
                          disabled={busy === h.id}
                          onChange={(e) => void toggle(h.id, e.target.checked)}
                        />
                        <span>{h.enabled ? "On" : "Off"}</span>
                      </label>
                    </td>
                    <td className="right" style={{ whiteSpace: "nowrap" }}>
                      <button
                        className="btn ghost sm"
                        onClick={() => void test(h.id)}
                        disabled={busy === h.id}
                        title="Send a test message"
                      >
                        Send test
                      </button>{" "}
                      <button
                        className="btn ghost sm icon"
                        onClick={() => void remove(h.id)}
                        disabled={busy === h.id}
                        aria-label="Remove delivery target"
                      >
                        <IconX size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <form onSubmit={add} style={{ marginTop: 14 }}>
        <div className="grid">
          <label className="field">
            <span>Channel</span>
            <select
              className="input"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
            <span className="field-hint">{hint}</span>
          </label>

          <label className="field">
            <span>Webhook URL</span>
            <input
              className="input"
              placeholder="https://…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
            <span className="field-hint">
              Stored as-is and shown masked afterwards. Local addresses are
              rejected.
            </span>
          </label>

          {kind === "telegram" && (
            <label className="field">
              <span>Chat id</span>
              <input
                className="input"
                placeholder="123456789"
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                required
              />
              <span className="field-hint">
                Target chat. Message @userinfobot to find yours.
              </span>
            </label>
          )}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" type="submit" disabled={busy === "add"}>
            <IconCheck size={15} />
            {busy === "add" ? "Saving…" : "Add target"}
          </button>
        </div>
      </form>
      <Toast toast={toast} />
    </section>
  );
}
