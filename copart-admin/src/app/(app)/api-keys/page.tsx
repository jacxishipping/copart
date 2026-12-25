import { redirect } from "next/navigation";
import { getPrincipal, atLeast } from "@/lib/auth";
import { allowedScopesForRole } from "@/lib/api-auth";
import { ApiKeysClient } from "./api-keys-client";

export const dynamic = "force-dynamic";

export default async function Page() {
  const p = await getPrincipal();
  if (!p) redirect("/");
  return (
    <ApiKeysClient
      role={p.role}
      isAdmin={atLeast(p.role, "admin")}
      allowedScopes={allowedScopesForRole(p.role)}
    />
  );
}
