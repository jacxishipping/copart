import { audit } from "@/lib/auth";
import { checkProxyConnection } from "@/lib/proxy-check";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "jobs" }, async ({ principal }) => {
    const body = await req.json().catch(() => ({}));
    const overrideUrl = typeof body?.url === "string" ? body.url : null;
    const result = await checkProxyConnection(overrideUrl);

    if (principal) {
      await audit(
        {
          userId: principal.userId,
          email: principal.email,
          role: principal.role,
          sessionId: principal.apiKeyId ?? "session",
        },
        "api.proxy.check",
        result.proxy ?? "none",
        { ok: result.ok, latencyMs: result.latencyMs }
      );
    }
    return {
      status: result.ok ? 200 : result.configured ? 502 : 200,
      data: result,
    };
  });
}
