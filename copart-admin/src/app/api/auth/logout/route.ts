import { NextResponse } from "next/server";
import { destroySession, getPrincipal, audit } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST() {
  const p = await getPrincipal();
  await destroySession();
  if (p) await audit(p, "logout");
  return NextResponse.json({ ok: true });
}
