import { redirect } from "next/navigation";
import { getPrincipal } from "@/lib/auth";
import { AlertsPage } from "./alerts-client";

export const dynamic = "force-dynamic";

export default async function Page() {
  const p = await getPrincipal();
  if (!p) redirect("/");
  // Every role can see their own alerts; the API scopes rows by userId.
  return <AlertsPage />;
}
