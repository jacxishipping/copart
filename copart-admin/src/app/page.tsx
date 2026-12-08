import { redirect } from "next/navigation";
import { getPrincipal } from "@/lib/auth";
import LoginForm from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const p = await getPrincipal();
  if (p) redirect("/dashboard");

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div className="login-brand">
          <div className="brand-mark" aria-hidden="true">
            CA
          </div>
          <div className="brand-text">
            <strong>Copart Admin</strong>
            <span>Operations console</span>
          </div>
        </div>

        <h1>Sign in</h1>
        <p className="sub">Manage the catalog, run crawls, review activity.</p>

        <LoginForm />

        <div className="login-foot">
          Internal tool. Access is logged.
        </div>
      </div>
    </div>
  );
}
