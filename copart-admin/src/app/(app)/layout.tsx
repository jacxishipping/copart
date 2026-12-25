import { redirect } from "next/navigation";
import { getPrincipal, atLeast } from "@/lib/auth";
import { Sidebar, type NavItem } from "@/components/shell";

export const dynamic = "force-dynamic";

const NAV: (NavItem & { admin?: boolean; operator?: boolean })[] = [
  { href: "/dashboard", label: "Overview", icon: "gauge" },
  { href: "/lots", label: "Catalog", icon: "grid" },
  { href: "/deals", label: "Deals Finder", icon: "star" },
  { href: "/watchlist", label: "Watchlist", icon: "bell" },
  { href: "/alerts", label: "Alerts", icon: "bell" },
  { href: "/jobs", label: "Jobs", icon: "play" },
  { href: "/api-keys", label: "API Keys", icon: "key" },
  { href: "/docs", label: "API Docs", icon: "book" },
  { href: "/api/graphql", label: "GraphQL", icon: "code" },
  { href: "/settings", label: "Settings", icon: "sliders", operator: true },
  { href: "/users", label: "Users", icon: "users", admin: true },
  { href: "/audit", label: "Audit log", icon: "list", admin: true },
];

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const p = await getPrincipal();
  if (!p) redirect("/");

  // Admin-only destinations are not advertised to lower roles.
  const nav: NavItem[] = NAV.filter(
    (n) =>
      (!n.admin || atLeast(p.role, "admin")) &&
      (!n.operator || atLeast(p.role, "operator"))
  ).map(
    ({ href, label, icon }) => ({ href, label, icon })
  );

  return (
    <div className="shell">
      <Sidebar nav={nav} email={p.email} role={p.role} />
      <div className="main">{children}</div>
    </div>
  );
}
