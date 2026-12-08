import { redirect } from "next/navigation";
import Link from "next/link";
import { getPrincipal, atLeast } from "@/lib/auth";
import LogoutButton from "./logout-button";

export const dynamic = "force-dynamic";

const NAV = [
  { href: "/dashboard", label: "Overview" },
  { href: "/lots", label: "Catalog" },
  { href: "/jobs", label: "Jobs" },
  { href: "/users", label: "Users", admin: true },
  { href: "/audit", label: "Audit log", admin: true },
];

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const p = await getPrincipal();
  if (!p) redirect("/");

  // Admin-only destinations are not advertised to lower roles.
  const nav = NAV.filter((n) => !n.admin || atLeast(p.role, "admin"));

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="logo">
          Copart Admin
          <span>operations console</span>
        </div>
        {nav.map((n) => (
          <Link key={n.href} href={n.href} className="navlink">
            {n.label}
          </Link>
        ))}
        <div style={{ flex: 1 }} />
        <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <div style={{ fontSize: 12, color: "var(--dim)", padding: "0 10px" }}>
            {p.email}
          </div>
          <div style={{ fontSize: 11, color: "var(--dim)", padding: "2px 10px 10px" }}>
            <span className="badge neutral">{p.role}</span>
          </div>
          <LogoutButton />
        </div>
      </aside>
      <div className="main">{children}</div>
    </div>
  );
}
