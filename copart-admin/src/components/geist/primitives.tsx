import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Signature geometric triangle emblem for the Vercel Geist top bar & login. */
export function VercelMark({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 76 65"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
    </svg>
  );
}

export function StatusDot({
  tone = "ok",
  pulse = false,
}: {
  tone?: "ok" | "warn" | "err" | "muted";
  pulse?: boolean;
}) {
  const color =
    tone === "ok"
      ? "bg-[var(--good)]"
      : tone === "warn"
        ? "bg-[var(--warn)]"
        : tone === "err"
          ? "bg-[var(--bad)]"
          : "bg-[var(--fg-faint)]";

  return (
    <span className="relative inline-flex h-2 w-2 shrink-0">
      {pulse && (
        <span
          className={cn(
            "absolute inline-flex h-full w-full animate-ping rounded-full opacity-55",
            color
          )}
        />
      )}
      <span className={cn("relative inline-flex h-2 w-2 rounded-full", color)} />
    </span>
  );
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center justify-center rounded border border-[var(--line-strong)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-[var(--fg-faint)]",
        className
      )}
    >
      {children}
    </kbd>
  );
}
