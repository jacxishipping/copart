import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SAVED = 50;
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

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ principal }) => {
    const searches = await prisma.savedSearch.findMany({
      where: { userId: principal!.userId },
      orderBy: { createdAt: "desc" },
      take: MAX_SAVED,
    });
    return { data: searches, meta: { total: searches.length } };
  });
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const body = await req.json().catch(() => ({}));
    const name = String(body?.name ?? "").trim();
    if (!name) {
      throw new ApiV1Error(400, "VALIDATION_ERROR", "name is required.");
    }

    const count = await prisma.savedSearch.count({ where: { userId: p.userId } });
    if (count >= MAX_SAVED) {
      throw new ApiV1Error(
        409,
        "LIMIT_EXCEEDED",
        `Limit of ${MAX_SAVED} saved searches reached.`
      );
    }

    const saved = await prisma.savedSearch.create({
      data: {
        userId: p.userId,
        name: name.slice(0, NAME_MAX),
        filters: sanitizeFilters(body?.filters) as never,
        alertsOn: Boolean(body?.alertsOn),
      },
    });
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.search.create",
      saved.id,
      { name: saved.name }
    );
    return { status: 201, data: saved };
  });
}
