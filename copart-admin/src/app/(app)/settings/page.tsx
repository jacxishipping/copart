import { redirect } from "next/navigation";
import { getPrincipal, atLeast } from "@/lib/auth";
import { JOB_DEFS } from "@/lib/jobs";
import SettingsClient from "./settings-client";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const p = await getPrincipal();
  // The settings API already requires operator to read; match it here so the
  // page does not render a shell that then fails every request.
  if (!p || !atLeast(p.role, "operator")) redirect("/dashboard");

  // Derive the job list from JOB_DEFS, not the Job table: a job has no row
  // until its first run, so the scheduler would otherwise be unreachable on a
  // fresh install — the exact dead end this page exists to close.
  const defs = Object.entries(JOB_DEFS).map(([name, d]) => ({
    name,
    label: d.label,
  }));

  return (
    <SettingsClient isAdmin={atLeast(p.role, "admin")} jobDefs={defs} />
  );
}
