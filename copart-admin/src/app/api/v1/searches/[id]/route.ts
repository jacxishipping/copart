import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NAME_MAX = 80;

function sanitizeFilters(filters: unknown): Record<string, string | string[]> {
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) return {};
  const out: Record<string, string | string[]> = {};
  let entries = 0;
  for (const [k, v] of Object.entries(filters as Record<string, unknown>)) {
    if (entries++ > 30) break;
    if (typeof v === "string") out[k.slice(0, 40)] = v.slice(0, 200);
    else if (Array.isArray(v)) {
      out[k.slice(0, 40)] = v
        .filter((x) => typeof x === "string")
        .slice(0, 40)
        .map((x) => (x as string).slice(0, 200));
    }
  }
  return out;
}

export function OPTIONS() {
  return corsPreflight();
}

export function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "read" }, async ({ principal }) => {
    const { id } = await ctx.params;
    const search = await prisma.savedSearch.findFirst({
      where: { id, userId: principal!.userId },
    });
    if (!search) {
      throw new ApiV1Error(404, "SEARCH_NOT_FOUND", `Saved search ${id} not found.`);
    }
    return { data: search };
  });
}

export function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const { id } = await ctx.params;
    const existing = await prisma.savedSearch.findFirst({
      where: { id, userId: p.userId },
    });
    if (!existing) {
      throw new ApiV1Error(404, "SEARCH_NOT_FOUND", `Saved search ${id} not found.`);
    }

    const body = await req.json().catch(() => ({}));
    const data: Record<string, unknown> = {};
    if (body?.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) throw new ApiV1Error(400, "VALIDATION_ERROR", "name cannot be empty.");
      data.name = n.slice(0, NAME_MAX);
    }
    if (body?.filters !== undefined) {
      data.filters = sanitizeFilters(body.filters);
    }
    if (body?.alertsOn !== undefined) {
      data.alertsOn = Boolean(body.alertsOn);
    }

    const updated = await prisma.savedSearch.update({
      where: { id },
      data: data as never,
    });
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.search.update",
      id
    );
    return { data: updated };
  });
}

export function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const { id } = await ctx.params;
    const res = await prisma.savedSearch.deleteMany({
      where: { id, userId: p.userId },
    });
    if (res.count === 0) {
      throw new ApiV1Error(404, "SEARCH_NOT_FOUND", `Saved search ${id} not found.`);
    }
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.search.delete",
      id
    );
    return { data: { deleted: true, id } };
  });
}
