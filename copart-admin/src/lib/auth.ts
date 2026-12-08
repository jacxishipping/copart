import "server-only";
import { cookies } from "next/headers";
import { randomBytes, createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { prisma } from "./db";

const COOKIE = "copart_session";
const MAX_AGE_S = 60 * 60 * 12; // 12h

function secret(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) {
    throw new Error(
      "AUTH_SECRET must be set to a random string of at least 32 characters."
    );
  }
  return new TextEncoder().encode(s);
}

export type Role = "admin" | "operator" | "viewer";

export type Principal = {
  userId: string;
  email: string;
  role: Role;
  sessionId: string;
};

const ROLE_RANK: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 };

export function atLeast(role: Role, need: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[need];
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export async function verifyPassword(plain: string, hash: string) {
  return bcrypt.compare(plain, hash);
}

export async function hashPassword(plain: string) {
  return bcrypt.hash(plain, 12);
}

/** Creates a session row and sets an HttpOnly signed cookie. */
export async function createSession(
  userId: string,
  meta: { userAgent?: string | null; ip?: string | null } = {}
) {
  const raw = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + MAX_AGE_S * 1000);

  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: sha256(raw),
      expiresAt,
      userAgent: meta.userAgent?.slice(0, 400) ?? null,
      ip: meta.ip ?? null,
    },
  });

  // JWT binds the cookie to the session row; the row is authoritative.
  const jwt = await new SignJWT({ sid: session.id, raw })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(secret());

  const store = await cookies();
  store.set(COOKIE, jwt, {
    httpOnly: true,
    // `Secure` cookies are dropped over plain HTTP, which would silently break
    // login on an IP-only deploy. Default stays secure-in-production; set
    // COOKIE_SECURE=false only when serving over HTTP without TLS.
    secure:
      process.env.COOKIE_SECURE === "false"
        ? false
        : process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_S,
  });

  await prisma.user.update({
    where: { id: userId },
    data: { lastLoginAt: new Date() },
  });

  return session;
}

export async function destroySession() {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, secret());
      if (payload.sid) {
        await prisma.session.delete({ where: { id: String(payload.sid) } })
          .catch(() => {});
      }
    } catch {
      /* expired or tampered: nothing to revoke */
    }
  }
  store.delete(COOKIE);
}

/** Reads and validates the current principal, or null. */
export async function getPrincipal(): Promise<Principal | null> {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, secret());
    const sid = String(payload.sid ?? "");
    const raw = String(payload.raw ?? "");
    if (!sid || !raw) return null;

    const session = await prisma.session.findUnique({
      where: { id: sid },
      include: { user: true },
    });
    if (!session) return null;
    if (session.expiresAt.getTime() < Date.now()) return null;
    // Constant-ish comparison of the hashed token.
    if (session.tokenHash !== sha256(raw)) return null;

    return {
      userId: session.user.id,
      email: session.user.email,
      role: session.user.role as Role,
      sessionId: session.id,
    };
  } catch {
    return null;
  }
}

/** Throws a Response-compatible error for API routes. */
export async function requireRole(need: Role): Promise<Principal> {
  const p = await getPrincipal();
  if (!p) throw new HttpError(401, "Not signed in");
  if (!atLeast(p.role, need)) throw new HttpError(403, "Insufficient role");
  return p;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function audit(
  p: Principal | null,
  action: string,
  target?: string,
  detail?: unknown
) {
  await prisma.auditLog
    .create({
      data: {
        userId: p?.userId ?? null,
        action,
        target: target ?? null,
        detail: (detail ?? undefined) as never,
      },
    })
    .catch(() => {});
}

export const SESSION_COOKIE = COOKIE;
export const SESSION_MAX_AGE_S = MAX_AGE_S;
