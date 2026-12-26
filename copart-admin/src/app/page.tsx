import { redirect } from "next/navigation";
import { getPrincipal } from "@/lib/auth";
import { VercelMark } from "@/components/geist/primitives";
import LoginForm from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const p = await getPrincipal();
  if (p) redirect("/dashboard");

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-brand">
          <div className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--line-strong)] bg-[var(--bg)] text-[var(--fg)]">
            <VercelMark size={15} />
          </div>
          <div className="min-w-0">
            <div className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--fg)]">
              Copart
            </div>
            <div className="font-mono text-[11px] text-[var(--fg-faint)]">
              Catalog &amp; Auction Intelligence
            </div>
          </div>
        </div>

        <h1>Log in to Copart</h1>
        <p className="sub">
          Access the live catalog, AI vision appraisals, deals finder, and scraper worker.
        </p>

        <LoginForm />

        <div className="login-foot">
          Protected console · Sessions and API activity are audited.
        </div>
      </div>
    </div>
  );
}
