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
        <h1>Copart Admin</h1>
        <p className="sub">Sign in to manage the catalog and jobs.</p>
        <LoginForm />
      </div>
    </div>
  );
}
