import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireRole("admin");
    const q = new URL(req.url).searchParams;
    const page = Math.max(1, Number(q.get("page")) || 1);
    const perPage = Math.min(200, Math.max(10, Number(q.get("perPage")) || 60));
    const action = (q.get("action") ?? "").trim();

    const where = action ? { action: { contains: action } } : {};

    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * perPage,
        take: perPage,
        select: {
          id: true,
          action: true,
          target: true,
          detail: true,
          createdAt: true,
          user: { select: { email: true } },
        },
      }),
    ]);

    return NextResponse.json({
      total,
      page,
      perPage,
      pages: Math.max(1, Math.ceil(total / perPage)),
      rows,
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
