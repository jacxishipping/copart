import { createHash, randomBytes } from "node:crypto";

export const API_SCOPES = ["read", "write", "jobs", "admin"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export type UserRole = "admin" | "operator" | "viewer";

export const KEY_PREFIX = "cpk_live_";
export const KEY_DISPLAY_PREFIX_LEN = 14;
export const DEFAULT_RATE_LIMIT_PER_MIN = 120;
export const MAX_RATE_LIMIT_PER_MIN = 10_000;

export const ROLE_SCOPES: Record<UserRole, ApiScope[]> = {
  viewer: ["read"],
  operator: ["read", "write", "jobs"],
  admin: ["read", "write", "jobs", "admin"],
};

export function hashApiKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function generateApiKey(): {
  raw: string;
  prefix: string;
  keyHash: string;
} {
  const raw = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    raw,
    prefix: raw.slice(0, KEY_DISPLAY_PREFIX_LEN),
    keyHash: hashApiKey(raw),
  };
}

export function isApiScope(v: unknown): v is ApiScope {
  return typeof v === "string" && (API_SCOPES as readonly string[]).includes(v);
}

export function allowedScopesForRole(role: UserRole): ApiScope[] {
  return [...(ROLE_SCOPES[role] ?? ["read"])];
}

export function normalizeRequestedScopes(
  input: unknown,
  role: UserRole
):
  | { ok: true; scopes: ApiScope[] }
  | { ok: false; code: string; message: string; status: number } {
  if (!Array.isArray(input) || input.length === 0) {
    return {
      ok: false,
      code: "INVALID_SCOPES",
      message: "At least one scope is required.",
      status: 400,
    };
  }

  const allowed = new Set(allowedScopesForRole(role));
  const out: ApiScope[] = [];
  for (const item of input) {
    if (!isApiScope(item)) {
      return {
        ok: false,
        code: "INVALID_SCOPES",
        message: `Unknown scope: ${String(item)}`,
        status: 400,
      };
    }
    if (!allowed.has(item)) {
      return {
        ok: false,
        code: "SCOPE_ESCALATION",
        message: `Role '${role}' cannot grant scope '${item}'.`,
        status: 403,
      };
    }
    if (!out.includes(item)) out.push(item);
  }
  return { ok: true, scopes: out };
}

export function extractApiKeyFromRequest(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth) {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1].trim()) return m[1].trim();
  }
  const headerKey = req.headers.get("x-api-key");
  if (headerKey && headerKey.trim()) return headerKey.trim();
  return null;
}

export type KeyCheckResult =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

export function evaluateApiKeyRecord(
  record: {
    revokedAt: Date | null;
    expiresAt: Date | null;
    scopes: string[];
  } | null,
  requiredScope: ApiScope | null,
  now = new Date()
): KeyCheckResult {
  if (!record) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_API_KEY",
      message: "Invalid API key.",
    };
  }
  if (record.revokedAt) {
    return {
      ok: false,
      status: 401,
      code: "KEY_REVOKED",
      message: "This API key has been revoked.",
    };
  }
  if (record.expiresAt && record.expiresAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      status: 401,
      code: "KEY_EXPIRED",
      message: "This API key has expired.",
    };
  }
  if (requiredScope && !record.scopes.includes(requiredScope)) {
    return {
      ok: false,
      status: 403,
      code: "INSUFFICIENT_SCOPE",
      message: `API key requires '${requiredScope}' scope.`,
    };
  }
  return { ok: true };
}
