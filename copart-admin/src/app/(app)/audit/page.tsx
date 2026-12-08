import { redirect } from "next/navigation";
import { getPrincipal, atLeast } from "@/lib/auth";
import { AuditPage } from "./audit-client";

export const dynamic = "force-dynamic";

export default async function Page() {
  const p = await getPrincipal();
  if (!p) redirect("/");
  if (!atLeast(p.role, "admin")) {
    return (
      <div className="content">
        <div className="card">
          <p style={{ margin: 0 }}>
            Your role (<span className="badge neutral">{p.role}</span>) does not
            allow reading the audit log.
          </p>
        </div>
      </div>
    );
  }
  return <AuditPage />;
}
