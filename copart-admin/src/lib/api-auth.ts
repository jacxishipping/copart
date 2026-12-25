import "server-only";
import { prisma } from "./db";
import { getPrincipal, type Role } from "./auth";
import {
  type ApiScope,
  DEFAULT_RATE_LIMIT_PER_MIN,
  allowedScopesForRole,
  evaluateApiKeyRecord,
  extractApiKeyFromRequest,
  hashApiKey,
} from "./api-key-utils";

export {
  API_SCOPES,
  KEY_PREFIX,
  KEY_DISPLAY_PREFIX_LEN,
  DEFAULT_RATE_LIMIT_PER_MIN,
  MAX_RATE_LIMIT_PER_MIN,
  ROLE_SCOPES,
  generateApiKey,
  hashApiKey,
  isApiScope,
  allowedScopesForRole,
  normalizeRequestedScopes,
  extractApiKeyFromRequest,
  evaluateApiKeyRecord,
  type ApiScope,
} from "./api-key-utils";

export type ApiPrincipal = {
  userId: string;
  email: string;
  role: Role;
  scopes: ApiScope[];
  apiKeyId: string | null;
  rateLimitPerMin: number;
  monthlyQuota: number | null;
  authMethod: "api_key" | "session";
};

export class ApiAuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const LAST_USED_THROTTLE_MS = 60_000;

/**
 * Authenticate a `/api/v1/*` request via `Authorization: Bearer`, `X-API-Key`,
 * or (when no key header is present) an active admin browser session cookie.
 */
export async function authenticateApiRequest(
  req: Request,
  requiredScope: ApiScope
): Promise<ApiPrincipal> {
  const rawKey = extractApiKeyFromRequest(req);

  if (rawKey) {
    const keyHash = hashApiKey(rawKey);
    const record = await prisma.apiKey.findUnique({
      where: { keyHash },
      include: { user: { select: { id: true, email: true, role: true } } },
    });

    const check = evaluateApiKeyRecord(record, requiredScope);
    if (!check.ok) {
      throw new ApiAuthError(check.status, check.code, check.message);
    }

    const row = record!;
    const now = Date.now();
    if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
      prisma.apiKey
        .update({ where: { id: row.id }, data: { lastUsedAt: new Date(now) } })
        .catch(() => {});
    }

    return {
      userId: row.user.id,
      email: row.user.email,
      role: row.user.role as Role,
      scopes: row.scopes as ApiScope[],
      apiKeyId: row.id,
      rateLimitPerMin: row.rateLimitPerMin,
      monthlyQuota: row.monthlyQuota ?? null,
      authMethod: "api_key",
    };
  }

  // Fallback: signed-in browser session (powers interactive /docs playground).
  const session = await getPrincipal();
  if (!session) {
    throw new ApiAuthError(
      401,
      "UNAUTHORIZED",
      "Provide an API key via 'Authorization: Bearer <key>' or 'X-API-Key', or sign in."
    );
  }

  const scopes = allowedScopesForRole(session.role);
  if (!scopes.includes(requiredScope)) {
    throw new ApiAuthError(
      403,
      "INSUFFICIENT_SCOPE",
      `Role '${session.role}' does not include '${requiredScope}' scope.`
    );
  }

  return {
    userId: session.userId,
    email: session.email,
    role: session.role,
    scopes,
    apiKeyId: null,
    rateLimitPerMin: DEFAULT_RATE_LIMIT_PER_MIN * 2,
    monthlyQuota: null,
    authMethod: "session",
  };
}
