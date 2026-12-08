import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError, audit } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SAVED = 50;
const NAME_MAX = 80;

function shape(filters: unknown) {
  // Store whatever the catalog UI serialises, but keep it bounded and plain:
  // this is rendered back into query params, so it must stay a flat object.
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

export async function GET() {
  try {
    const p = await requireRole("viewer");
    const searches = await prisma.savedSearch.findMany({
      where: { userId: p.userId },
      orderBy: { createdAt: "desc" },
      take: MAX_SAVED,
    });
    return NextResponse.json({ searches });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function POST(req: Request) {
  try {
    const p = await requireRole("viewer");
    const body = await req.json().catch(() => ({}));
    const name = String(body?.name ?? "").trim();
    if (!name) {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }

    const count = await prisma.savedSearch.count({ where: { userId: p.userId } });
    if (count >= MAX_SAVED) {
      return NextResponse.json(
        { error: `Limit of ${MAX_SAVED} saved searches reached.` },
        { status: 409 }
      );
    }

    const saved = await prisma.savedSearch.create({
      data: {
        userId: p.userId,
        name: name.slice(0, NAME_MAX),
        filters: shape(body?.filters) as never,
        alertsOn: Boolean(body?.alertsOn),
      },
    });
    await audit(p, "search.save", saved.id, { name: saved.name });
    return NextResponse.json({ search: saved }, { status: 201 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const p = await requireRole("viewer");
    const id = new URL(req.url).searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    // Scoped by userId: one user cannot delete another's saved search.
    const res = await prisma.savedSearch.deleteMany({
      where: { id, userId: p.userId },
    });
    if (res.count === 0) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await audit(p, "search.delete", id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

/**
 * Toggle alerts on an existing saved search.
 *
 * Without this the `alertsOn` flag could only be set at creation time, so a
 * search saved before the user had a delivery target was stuck silent.
 */
export async function PATCH(req: Request) {
  try {
    const p = await requireRole("viewer");
    const body = await req.json().catch(() => ({}));
    const id = String(body?.id ?? "");
    const alertsOn = Boolean(body?.alertsOn);
    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    // Scoped by userId: one user cannot change another's saved search.
    const res = await prisma.savedSearch.updateMany({
      where: { id, userId: p.userId },
      data: { alertsOn },
    });
    if (res.count === 0) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await audit(p, "search.alerts", id, { alertsOn });
    return NextResponse.json({ ok: true, alertsOn });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
