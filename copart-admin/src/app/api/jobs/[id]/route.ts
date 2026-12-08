import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, audit, HttpError } from "@/lib/auth";
import { cancelRun } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireRole("viewer");
    const { id } = await params;
    const run = await prisma.jobRun.findUnique({
      where: { id },
      include: { user: { select: { email: true } } },
    });
    if (!run) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json({ run });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const p = await requireRole("operator");
    const { id } = await params;
    const res = await cancelRun(id, p.email);
    if (res.count === 0) {
      return NextResponse.json(
        { error: "Run not found or already finished." },
        { status: 409 }
      );
    }
    await audit(p, "job.cancel", id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
