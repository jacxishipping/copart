"use client";

import { useEffect, useState } from "react";
import { Toaster } from "sonner";

export function ToasterProvider() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const sync = () => {
      const t = document.documentElement.dataset.theme;
      setTheme(t === "light" ? "light" : "dark");
    };
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => obs.disconnect();
  }, []);

  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      richColors={false}
      toastOptions={{
        style: {
          background: "var(--geist-surface)",
          color: "var(--geist-fg)",
          border: "1px solid var(--geist-border-strong)",
          borderRadius: "8px",
          fontSize: "13px",
          fontFamily: "var(--font-sans)",
          boxShadow: "var(--shadow-2)",
        },
      }}
    />
  );
}
