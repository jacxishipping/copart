import { redirect } from "next/navigation";
import { getPrincipal, atLeast } from "@/lib/auth";
import { PageHeader } from "@/components/shell";
import { UsersPage } from "./users-client";

export const dynamic = "force-dynamic";

export default async function Page() {
  const p = await getPrincipal();
  if (!p) redirect("/");
  if (!atLeast(p.role, "admin")) {
    return (
      <>
        <PageHeader title="Users" sub="Role-based access control" />
        <div className="content">
          <div className="card">
            <p style={{ margin: 0 }}>
              Your role (<span className="badge neutral">{p.role}</span>) does
              not allow user management. Ask an admin for access.
            </p>
          </div>
        </div>
      </>
    );
  }
  return <UsersPage />;
}
