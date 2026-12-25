import { NextResponse } from "next/server";
import { HttpError, audit, requireRole } from "@/lib/auth";
import { checkBrowserlessConnection } from "@/lib/browserless-check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const p = await requireRole("operator");
    const body = await req.json().catch(() => ({}));
    const overrideUrl = typeof body?.url === "string" ? body.url : null;

    const result = await checkBrowserlessConnection(overrideUrl);
    await audit(p, "settings.browserless_check", result.endpoint ?? "none", {
      ok: result.ok,
      configured: result.configured,
      source: result.source ?? null,
      latencyMs: result.latencyMs,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
