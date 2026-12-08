"use client";
import { useCallback, useEffect, useState } from "react";

type User = {
  id: string;
  email: string;
  role: string;
  createdAt: string;
  lastLoginAt: string | null;
  _count?: { sessions: number };
};

export function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("viewer");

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
    setMsg(null);
    try {
      const r = await fetch("/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, role }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      setMsg(`Created ${d.user.email}`);
      setEmail("");
      setPassword("");
      setRole("viewer");
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed");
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
      setMsg("Role updated.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string, mail: string) {
    if (!confirm(`Delete ${mail}? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/users/${id}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed");
      await load();
      setMsg("User deleted.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="topbar">
        <h1>Users</h1>
      </div>
      <div className="content">
        {err && (
          <p style={{ color: "var(--bad)", fontSize: 13 }}>{err}</p>
        )}
        {msg && (
          <p className="muted" style={{ fontSize: 13 }} role="status">
            {msg}
          </p>
        )}

        <div className="card" style={{ marginBottom: 18, maxWidth: 640 }}>
          <div className="section-title" style={{ marginTop: 0 }}>
            Add user
          </div>
          <form onSubmit={create}>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <div style={{ flex: "1 1 200px" }}>
                <label htmlFor="nu-email">Email</label>
                <input
                  id="nu-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  style={{ width: "100%" }}
                />
              </div>
              <div style={{ flex: "1 1 180px" }}>
                <label htmlFor="nu-pw">Password (12+ chars)</label>
                <input
                  id="nu-pw"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={12}
                  style={{ width: "100%" }}
                />
              </div>
              <div>
                <label htmlFor="nu-role">Role</label>
                <select
                  id="nu-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                >
                  <option value="viewer">viewer</option>
                  <option value="operator">operator</option>
                  <option value="admin">admin</option>
                </select>
              </div>
              <button className="btn primary" disabled={busy}>
                Add
              </button>
            </div>
          </form>
        </div>

        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <table>
            <thead>
              <tr>
                <th style={{ cursor: "default" }}>Email</th>
                <th style={{ cursor: "default" }}>Role</th>
                <th style={{ cursor: "default" }}>Last login</th>
                <th style={{ cursor: "default" }}>Sessions</th>
                <th style={{ cursor: "default" }}></th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} style={{ cursor: "default" }}>
                  <td>{u.email}</td>
                  <td>
                    <select
                      value={u.role}
                      disabled={busy}
                      onChange={(e) => changeRole(u.id, e.target.value)}
                      style={{ padding: "4px 7px", fontSize: 12 }}
                    >
                      <option value="viewer">viewer</option>
                      <option value="operator">operator</option>
                      <option value="admin">admin</option>
                    </select>
                  </td>
                  <td className="muted">
                    {u.lastLoginAt
                      ? new Date(u.lastLoginAt)
                          .toISOString()
                          .replace("T", " ")
                          .slice(0, 16)
                      : "never"}
                  </td>
                  <td className="muted">{u._count?.sessions ?? 0}</td>
                  <td>
                    <button
                      className="btn danger sm"
                      disabled={busy}
                      onClick={() => remove(u.id, u.email)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
              {users.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    No users.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="section-title">Roles</div>
        <div className="card">
          <dl className="kv">
            <dt>viewer</dt>
            <dd>Read catalog, stats, and job history.</dd>
            <dt>operator</dt>
            <dd>Also queue and cancel jobs, edit settings.</dd>
            <dt>admin</dt>
            <dd>Also manage users, schedules, and settings writes.</dd>
          </dl>
        </div>
      </div>
    </>
  );
}
