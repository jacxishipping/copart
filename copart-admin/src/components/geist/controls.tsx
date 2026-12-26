"use client";

import * as React from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { cn } from "./primitives";

/** Accessible Vercel Geist animated toggle switch backed by Radix UI. */
export function GeistSwitch({
  checked,
  onCheckedChange,
  disabled,
  id,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
}) {
  return (
    <SwitchPrimitive.Root
      id={id}
      aria-label={ariaLabel}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
      className={cn(
        "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fg)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]",
        "disabled:cursor-not-allowed disabled:opacity-45",
        checked
          ? "border-[var(--fg)] bg-[var(--fg)]"
          : "border-[var(--line-strong)] bg-[var(--surface-3)]"
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          "pointer-events-none block h-3.5 w-3.5 rounded-full transition-transform",
          checked
            ? "translate-x-[17px] bg-[var(--bg)]"
            : "translate-x-[2px] bg-[var(--fg-muted)]"
        )}
      />
    </SwitchPrimitive.Root>
  );
}

/** Accessible Vercel Geist Popover backed by Radix UI. */
export function GeistPopover({
  trigger,
  children,
  align = "end",
  className,
}: {
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
}) {
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align={align}
          sideOffset={6}
          className={cn(
            "z-[120] w-60 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-1)] p-2 shadow-[var(--shadow-2)] outline-none",
            className
          )}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** One-click clipboard button with Copy -> Check micro-animation and Sonner toast. */
export function GeistCopyButton({
  value,
  label = "Copied to clipboard",
  className,
  children,
}: {
  value: string;
  label?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const [copied, setCopied] = React.useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(label);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("Clipboard unavailable");
    }
  }

  return (
    <button
      type="button"
      onClick={() => void onCopy()}
      className={cn("btn sm", className)}
      aria-label={label}
    >
      {copied ? <Check size={13.5} className="text-[var(--good)]" /> : <Copy size={13.5} />}
      {children ?? (copied ? "Copied" : "Copy")}
    </button>
  );
}
