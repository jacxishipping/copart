"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast as sonnerToast } from "sonner";
import {
  IconAlert,
  IconCheck,
  IconInbox,
  IconMoon,
  IconSun,
  IconX,
} from "./icons";

/* ------------------------------------------------------------------ empty */

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--fg-muted)]">
        <IconInbox size={18} />
      </div>
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {action && <div style={{ marginTop: 14 }}>{action}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ alert */

export function Alert({
  tone = "err",
  children,
}: {
  tone?: "err" | "ok";
  children: ReactNode;
}) {
  return (
    <div className={"alert " + tone} role={tone === "err" ? "alert" : "status"}>
      {tone === "err" ? <IconAlert size={16} /> : <IconCheck size={16} />}
      <div>{children}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ toast (Sonner) */

export function useToast() {
  const [toast, setToast] = useState<{ t: "ok" | "err"; m: string } | null>(null);

  const show = useCallback((t: "ok" | "err", m: string) => {
    setToast({ t, m });
    if (t === "err") {
      sonnerToast.error(m);
    } else {
      sonnerToast.success(m);
    }
  }, []);

  const clear = useCallback(() => {
    setToast(null);
    sonnerToast.dismiss();
  }, []);

  return { toast, show, clear };
}

/** Global Sonner <ToasterProvider /> in root layout renders toasts; kept as no-op for backwards compatibility. */
export function Toast({ toast: _toast }: { toast: { t: "ok" | "err"; m: string } | null }) {
  void _toast;
  return null;
}

/* --------------------------------------------------------------- skeleton */

export function SkeletonRows({
  rows = 8,
  cols,
}: {
  rows?: number;
  cols: number;
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r}>
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c}>
              <span
                className={"sk " + (c === 0 ? "w-70" : "w-40")}
                style={{ width: c === 0 ? "70%" : `${40 + ((r * 7 + c * 3) % 40)}%` }}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ theme */

type Theme = "dark" | "light";

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    const current = (document.documentElement.dataset.theme ?? "dark") as Theme;
    setTheme(current);
  }, []);

  function flip() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem("copart-theme", next);
    } catch {
      /* private mode */
    }
  }

  return (
    <button
      type="button"
      className="btn ghost icon"
      onClick={flip}
      title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
    >
      {theme === "dark" ? <IconSun size={15} /> : <IconMoon size={15} />}
    </button>
  );
}

/* ------------------------------------------------------------ modal sheet */

export function Drawer({
  title,
  sub,
  onClose,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);

  useEffect(() => {
    restore.current = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function focusables(): HTMLElement[] {
      const el = panel.current;
      if (!el) return [];
      return [
        ...el.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ),
      ].filter((n) => n.offsetParent !== null || n === document.activeElement);
    }

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        panel.current?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inPanel = !!active && panel.current?.contains(active);
      if (e.shiftKey) {
        if (!inPanel || active === first || active === panel.current) {
          e.preventDefault();
          last.focus();
        }
      } else if (!inPanel || active === last) {
        e.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      restore.current?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : "Details"}
        tabIndex={-1}
        ref={panel}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <h2>{title}</h2>
            {sub && <div className="sub">{sub}</div>}
          </div>
          <button
            type="button"
            className="btn ghost icon drawer-close"
            onClick={onClose}
            aria-label="Close"
          >
            <IconX size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
