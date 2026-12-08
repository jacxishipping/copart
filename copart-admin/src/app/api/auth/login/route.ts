import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createSession, verifyPassword, audit } from "@/lib/auth";

export const runtime = "nodejs";

// Simple in-memory throttle; per-instance. A shared limiter belongs in production.
const attempts = new Map<string, { n: number; until: number }>();
const WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 8;

function limited(key: string) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (Date.now() > rec.until) {
    attempts.delete(key);
    return false;
  }
  return rec.n >= MAX_ATTEMPTS;
}

function note(key: string) {
  const rec = attempts.get(key) ?? { n: 0, until: Date.now() + WINDOW_MS };
  rec.n += 1;
  rec.until = Date.now() + WINDOW_MS;
  attempts.set(key, rec);
}

export async function POST(req: Request) {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "unknown";

  if (limited(ip)) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429 }
    );
  }

  let body: { email?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required." },
      { status: 400 }
    );
  }

  const user = await prisma.user.findUnique({ where: { email } });
  // Always hash-compare to keep timing roughly uniform.
  const ok = user
    ? await verifyPassword(password, user.passwordHash)
    : await verifyPassword(password, "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidiu");

  if (!user || !ok) {
    note(ip);
    await audit(null, "login.failed", email);
    return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
  }

  attempts.delete(ip);
  await createSession(user.id, {
    userAgent: req.headers.get("user-agent"),
    ip,
  });
  await audit(
    { userId: user.id, email: user.email, role: user.role as never, sessionId: "" },
    "login.success",
    email
  );

  return NextResponse.json({
    ok: true,
    user: { email: user.email, role: user.role },
  });
}
