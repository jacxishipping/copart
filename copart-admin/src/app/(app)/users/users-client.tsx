"use client";
import { Fragment, useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/shell";
import { Alert, Toast, useToast } from "@/components/ui";
import { orDash, stamp } from "@/lib/format";

type User = {
  id: string;
  email: string;
  role: string;
  createdAt: string;
  lastLoginAt: string | null;
  _count?: { sessions: number };
};

const ROLES = [
  { v: "viewer", d: "Read catalog, stats, and job history." },
  { v: "operator", d: "Also queue and cancel jobs, edit settings." },
  { v: "admin", d: "Also manage users, schedules, and settings writes." },
];

export function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const { toast, show } = useToast();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("viewer");
  const [confirmDelete, setConfirmDelete] = useState<User | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/users");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      setUsers(d.users);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await fetch("/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, role }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      show("ok", `Created ${d.user.email}`);
      setEmail("");
      setPassword("");
      setRole("viewer");
      setAdding(false);
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(id: string, next: string) {
    setBusy(true);
    try {
      const r = await fetch(`/api/users/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: next }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      await load();
      show("ok", "Role updated.");
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove(u: User) {
    setBusy(true);
    try {
      const r = await fetch(`/api/users/${u.id}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      await load();
      show("ok", "User deleted.");
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
      setConfirmDelete(null);
    }
  }

  return (
    <>
      <PageHeader title="Users" sub={`${users.length} account${users.length === 1 ? "" : "s"}`}>
        <button
          className="btn primary sm"
          onClick={() => setAdding((v) => !v)}
          aria-expanded={adding}
        >
          {adding ? "Cancel" : "Add user"}
        </button>
      </PageHeader>

      <div className="content">
        <Toast toast={toast} />
        {err && (
          <div style={{ marginBottom: 12 }}>
            <Alert tone="err">{err}</Alert>
          </div>
        )}

        {adding && (
          <div className="card" style={{ marginBottom: 16 }}>
            <strong style={{ fontSize: 13 }}>New account</strong>
            <form onSubmit={create} style={{ marginTop: 14 }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                  gap: 12,
                  alignItems: "end",
                }}
              >
                <div>
                  <label htmlFor="nu-email">Email</label>
                  <input
                    id="nu-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    autoFocus
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label htmlFor="nu-pw">Password (12+ chars)</label>
                  <input
                    id="nu-pw"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={12}
                    autoComplete="new-password"
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label htmlFor="nu-role">Role</label>
                  <select
                    id="nu-role"
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    style={{ width: "100%" }}
                  >
                    {ROLES.map((r) => (
                      <option key={r.v} value={r.v}>
                        {r.v}
                      </option>
                    ))}
                  </select>
                </div>
                <button className="btn primary" disabled={busy}>
                  Create
                </button>
              </div>
            </form>
            <p className="faint" style={{ fontSize: 11.5, margin: "10px 0 0" }}>
              {ROLES.find((r) => r.v === role)?.d}
            </p>
          </div>
        )}

        {confirmDelete && (
          <div style={{ marginBottom: 12 }}>
            <div className="alert err" role="alert">
              <div style={{ flex: 1 }}>
                Delete <strong>{confirmDelete.email}</strong>? Their sessions are
                revoked. This cannot be undone.
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  className="btn danger sm"
                  disabled={busy}
                  onClick={() => remove(confirmDelete)}
                >
                  Delete
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => setConfirmDelete(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="tablecard">
          <div className="tablescroll">
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th style={{ width: 130 }}>Role</th>
                  <th>Last login</th>
                  <th className="right">Sessions</th>
                  <th style={{ width: 74 }} />
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.email}</td>
                    <td>
                      <select
                        value={u.role}
                        disabled={busy}
                        onChange={(e) => changeRole(u.id, e.target.value)}
                        aria-label={`Role for ${u.email}`}
                        style={{ minHeight: 28, padding: "3px 7px", fontSize: 12 }}
                      >
                        {ROLES.map((r) => (
                          <option key={r.v} value={r.v}>
                            {r.v}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="muted">{orDash(stamp(u.lastLoginAt))}</td>
                    <td className="right muted">{u._count?.sessions ?? 0}</td>
                    <td>
                      <button
                        className="btn danger sm"
                        disabled={busy}
                        onClick={() => setConfirmDelete(u)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted" style={{ padding: 20 }}>
                      No users.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section-title">What each role can do</div>
        <div className="card">
          <dl className="kv">
            {ROLES.map((r) => (
              <Fragment key={r.v}>
                <dt className="mono">{r.v}</dt>
                <dd>{r.d}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      </div>
    </>
  );
}
