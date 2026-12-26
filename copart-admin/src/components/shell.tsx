"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Menu, Search, LogOut, X } from "lucide-react";
import { ThemeToggle } from "@/components/ui";
import {
  IconChevronDown,
  IconGauge,
  IconGrid,
  IconList,
  IconPlay,
  IconSliders,
  IconStar,
  IconBell,
  IconUsers,
  IconKey,
  IconBook,
  IconCode,
} from "@/components/icons";
import { CommandPalette } from "@/components/command-palette";
import { Kbd, StatusDot, VercelMark } from "@/components/geist/primitives";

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

/**
 * Vercel Geist 2-tier Dashboard Chrome:
 *  - Tier 1 (54px): ▲ / Copart / Production ●  ...  [Search lots… ⌘K]  ☀  [Avatar menu]
 *  - Tier 2 (44px sticky): Horizontal navigation tabs with crisp 2px active underline
 *  - Mobile (< 768px): Clean slide-over sheet accessible from top-bar menu button
 */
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
  const [userOpen, setUserOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const initials = email.slice(0, 2).toUpperCase();

  useEffect(() => {
    setMobileOpen(false);
    setUserOpen(false);
  }, [path]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setUserOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMobileOpen(false);
        setUserOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  function openSearch() {
    setMobileOpen(false);
    window.dispatchEvent(new CustomEvent("copart:open-cmdk"));
  }

  async function signOut() {
    setBusy(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/");
    router.refresh();
  }

  function isActive(href: string) {
    if (href === "/dashboard") return path === "/dashboard";
    return path === href || path.startsWith(href + "/");
  }

  return (
    <>
      {/* Tier 1: Global Vercel Header */}
      <header className="v-header">
        <div className="v-header-inner">
          {/* Mobile menu trigger */}
          <button
            type="button"
            className="btn ghost icon md:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileOpen}
          >
            <Menu size={17} strokeWidth={1.7} />
          </button>

          {/* Brand & Breadcrumb */}
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/dashboard"
              className="flex items-center gap-2 text-[var(--fg)] hover:no-underline"
              aria-label="Copart Overview"
            >
              <VercelMark size={17} />
            </Link>
            <span className="text-[var(--line-strong)] select-none">/</span>
            <Link
              href="/dashboard"
              className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--fg)] hover:no-underline"
            >
              Copart
            </Link>
            <span className="hidden text-[var(--line-strong)] select-none sm:inline">/</span>
            <span className="hidden items-center gap-1.5 rounded-full border border-[var(--line-strong)] bg-[var(--surface-1)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--fg-muted)] sm:inline-flex">
              <StatusDot tone="ok" pulse />
              Production
            </span>
          </div>

          <div className="spacer" />

          {/* Right controls: ⌘K Search, Theme, User Menu */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openSearch}
              title="Instant search (Ctrl+K / ⌘K)"
              className="inline-flex h-8 items-center gap-2.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] px-2.5 text-[12.5px] text-[var(--fg-muted)] transition-colors hover:border-[var(--fg-faint)] hover:text-[var(--fg)] cursor-pointer"
            >
              <Search size={13.5} strokeWidth={1.75} />
              <span className="hidden sm:inline">Find lots, makes, pages…</span>
              <Kbd>⌘K</Kbd>
            </button>

            <ThemeToggle />

            {/* User Avatar Dropdown */}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setUserOpen((v) => !v)}
                aria-expanded={userOpen}
                aria-label="Account menu"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--line-strong)] bg-[var(--surface-2)] text-[11px] font-semibold text-[var(--fg)] transition-colors hover:border-[var(--fg-faint)] cursor-pointer"
              >
                {initials}
              </button>

              {userOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-10 z-50 w-60 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-1)] p-1.5 shadow-[var(--shadow-2)]"
                >
                  <div className="border-b border-[var(--line)] px-2.5 py-2">
                    <div className="truncate text-[13px] font-medium text-[var(--fg)]" title={email}>
                      {email}
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] uppercase tracking-wider text-[var(--fg-faint)]">
                      {role} role
                    </div>
                  </div>
                  <div className="pt-1">
                    <Link
                      href="/api-keys"
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] text-[var(--fg-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)] hover:no-underline"
                    >
                      <IconKey size={14} />
                      API Keys
                    </Link>
                    <Link
                      href="/docs"
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] text-[var(--fg-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)] hover:no-underline"
                    >
                      <IconBook size={14} />
                      API Documentation
                    </Link>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={signOut}
                      className="mt-1 flex w-full items-center gap-2 rounded-md border-t border-[var(--line)] px-2.5 py-2 text-[13px] text-[var(--bad)] hover:bg-[var(--bad-weak)] cursor-pointer"
                    >
                      <LogOut size={14} />
                      {busy ? "Signing out…" : "Sign out"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Tier 2: Sticky Vercel Horizontal Tab Navigation */}
      <nav aria-label="Main" className="v-subnav hidden md:block">
        <div className="v-subnav-inner">
          {nav.map((n) => {
            const active = isActive(n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                className="v-tab"
                aria-current={active ? "page" : undefined}
              >
                {n.label}
              </Link>
            );
          })}
        </div>
      </nav>

      {/* Mobile Navigation Drawer (< 768px) */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-[var(--line-strong)] bg-[var(--surface-1)] p-4">
            <div className="mb-4 flex items-center justify-between border-b border-[var(--line)] pb-3">
              <div className="flex items-center gap-2.5">
                <VercelMark size={16} />
                <span className="text-[14px] font-semibold text-[var(--fg)]">Copart</span>
              </div>
              <button
                type="button"
                className="btn ghost icon"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
              {nav.map((n) => {
                const Icon = ICONS[n.icon];
                const active = isActive(n.href);
                return (
                  <Link
                    key={n.href}
                    href={n.href}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-[13.5px] transition-colors hover:no-underline ${
                      active
                        ? "bg-[var(--surface-2)] font-medium text-[var(--fg)]"
                        : "text-[var(--fg-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)]"
                    }`}
                  >
                    <Icon size={15} />
                    {n.label}
                  </Link>
                );
              })}
            </div>
            <div className="mt-4 border-t border-[var(--line)] pt-3">
              <div className="truncate text-[12px] text-[var(--fg-muted)]">{email}</div>
              <button
                type="button"
                disabled={busy}
                onClick={signOut}
                className="btn danger sm mt-2 w-full"
              >
                <LogOut size={13.5} />
                {busy ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </aside>
        </div>
      )}

      <CommandPalette />
    </>
  );
}

/** Vercel-style full-bleed bordered Page Header band with centered content container. */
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
      <div className="topbar-inner">
        <div style={{ minWidth: 0 }}>
          <h1>{title}</h1>
          {sub && <div className="topbar-sub">{sub}</div>}
        </div>
        <div className="spacer" />
        {children}
      </div>
    </div>
  );
}

export { IconChevronDown };
