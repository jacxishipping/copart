import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, audit, HttpError, type Role } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROLES: Role[] = ["admin", "operator", "viewer"];

/** Change role, reset password, or revoke sessions. */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const p = await requireRole("admin");
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }

    // Never let the last admin demote themselves and lock everyone out.
    if (body?.role && target.role === "admin" && body.role !== "admin") {
      const admins = await prisma.user.count({ where: { role: "admin" } });
      if (admins <= 1) {
        return NextResponse.json(
          { error: "Cannot demote the last admin." },
          { status: 409 }
        );
      }
    }

    const data: Record<string, unknown> = {};
    if (body?.role !== undefined) {
      const role = String(body.role) as Role;
      if (!ROLES.includes(role)) {
        return NextResponse.json({ error: "Invalid role" }, { status: 400 });
      }
      data.role = role;
    }
    if (body?.password !== undefined) {
      const pw = String(body.password);
      if (pw.length < 12) {
        return NextResponse.json(
          { error: "Password must be at least 12 characters." },
          { status: 400 }
        );
      }
      const { hashPassword } = await import("@/lib/auth");
      data.passwordHash = await hashPassword(pw);
      // A password change invalidates existing sessions.
      await prisma.session.deleteMany({ where: { userId: id } });
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }

    const user = await prisma.user.update({
      where: { id },
      data,
      select: { id: true, email: true, role: true },
    });
    await audit(p, "user.update", user.email, {
      role: data.role ?? undefined,
      passwordReset: data.passwordHash !== undefined,
    });

    return NextResponse.json({ user });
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
    const p = await requireRole("admin");
    const { id } = await params;

    if (id === p.userId) {
      return NextResponse.json(
        { error: "You cannot delete your own account." },
        { status: 409 }
      );
    }

    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    if (target.role === "admin") {
      const admins = await prisma.user.count({ where: { role: "admin" } });
      if (admins <= 1) {
        return NextResponse.json(
          { error: "Cannot delete the last admin." },
          { status: 409 }
        );
      }
    }

    await prisma.user.delete({ where: { id } });
    await audit(p, "user.delete", target.email);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
