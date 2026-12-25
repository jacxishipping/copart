"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ThemeToggle } from "@/components/ui";
import {
  IconChevronDown,
  IconGauge,
  IconGrid,
  IconList,
  IconLogout,
  IconPlay,
  IconSliders,
  IconStar,
  IconBell,
  IconUsers,
  IconKey,
  IconBook,
  IconCode,
} from "@/components/icons";
import { useRouter } from "next/navigation";

export type NavItem = {
  href: string;
  label: string;
  icon: "gauge" | "grid" | "play" | "users" | "list" | "star" | "bell" | "sliders" | "key" | "book" | "code";
};

const ICONS = {
  gauge: IconGauge,
  grid: IconGrid,
  play: IconPlay,
  users: IconUsers,
  list: IconList,
  star: IconStar,
  bell: IconBell,
  sliders: IconSliders,
  key: IconKey,
  book: IconBook,
  code: IconCode,
};

export function Sidebar({
  nav,
  email,
  role,
}: {
  nav: NavItem[];
  email: string;
  role: string;
}) {
  const path = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);

  const initials = email.slice(0, 2).toUpperCase();

  async function signOut() {
    setBusy(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/");
    router.refresh();
  }

  /** Exact match, or a child route: /lots/123 still marks Catalog. */
  function isActive(href: string) {
    if (href === "/dashboard") return path === "/dashboard";
    return path === href || path.startsWith(href + "/");
  }

  return (
    <aside className="rail">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          CA
        </div>
        <div className="brand-text">
          <strong>Copart Admin</strong>
          <span>Operations</span>
        </div>
      </div>

      <div className="nav-group-label">Workspace</div>
      <nav aria-label="Main" style={{ display: "contents" }}>
        {nav.map((n) => {
          const Icon = ICONS[n.icon];
          const active = isActive(n.href);
          return (
            <Link
              key={n.href}
              href={n.href}
              className="navlink"
              aria-current={active ? "page" : undefined}
            >
              <Icon size={16} />
              {n.label}
            </Link>
          );
        })}
      </nav>

      <div className="rail-foot">
        <div className="who">
          <div className="who-avatar" aria-hidden="true">
            {initials}
          </div>
          <div className="who-meta">
            <div className="who-mail" title={email}>
              {email}
            </div>
            <div className="faint" style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.06em" }}>
              {role}
            </div>
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <ThemeToggle />
          <button
            className="btn ghost sm"
            onClick={() => setMenu((v) => !v)}
            aria-expanded={menu}
            style={{ flex: 1, justifyContent: "flex-start" }}
          >
            <IconLogout size={15} />
            Sign out
          </button>
        </div>
        {menu && (
          <div
            className="card"
            style={{ padding: 10, boxShadow: "var(--shadow-2)" }}
            role="group"
            aria-label="Sign out confirmation"
          >
            <p className="muted" style={{ fontSize: 12, margin: "0 0 8px" }}>
              End this session?
            </p>
            <div className="row" style={{ gap: 6 }}>
              <button
                className="btn danger sm"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={signOut}
              >
                {busy ? "Signing out…" : "Yes, sign out"}
              </button>
              <button className="btn ghost sm" onClick={() => setMenu(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

/** Wraps page content with the header. Kept dumb: title, actions, children. */
export function PageHeader({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="topbar">
      <div style={{ minWidth: 0 }}>
        <h1>{title}</h1>
        {sub && <div className="topbar-sub">{sub}</div>}
      </div>
      <div className="spacer" />
      {children}
    </div>
  );
}

export { IconChevronDown };
