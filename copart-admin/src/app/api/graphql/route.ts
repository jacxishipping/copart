import { randomUUID } from "node:crypto";
import { createYoga, type Plugin } from "graphql-yoga";
import { prisma } from "@/lib/db";
import {
  ApiAuthError,
  authenticateApiRequest,
  extractApiKeyFromRequest,
  type ApiPrincipal,
} from "@/lib/api-auth";
import { corsHeaders, corsPreflight } from "@/lib/api-v1";
import { apiRateLimiter, rateLimitHeaders } from "@/lib/rate-limit";
import { checkMonthlyQuotaRedis, checkRateLimitRedis } from "@/lib/redis";
import { graphqlSchema } from "@/lib/graphql/schema";
import { createLoaders } from "@/lib/graphql/loaders";
import { aliasLimitRule, depthLimitRule } from "@/lib/graphql/depth-limit";
import type { GraphQLContext } from "@/lib/graphql/resolvers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_QUERY = `# Copart GraphQL API — Interactive Playground
# Authenticate with your browser session (when logged into Copart Admin)
# or add a header below: { "Authorization": "Bearer cpk_live_..." }

query CopartQuickStart {
  health {
    status
    catalog {
      lots
      sales
      lastScraped
    }
    worker {
      online
      status
    }
  }

  lots(filter: { make: ["TOYOTA"] }, perPage: 5, sort: "currentBid", dir: desc) {
    total
    hasMore
    nextCursor
    items {
      lotNumber
      year
      make
      model
      damage
      currentBid
      retailValue
      yardName
      thumbnailUrl
      estimate(shipping: 650) {
        totalCopartFees
        totalOutTheDoor
        discountPct
        recommendedMaxBid
      }
      priceSummary {
        count
        min
        max
        change
      }
    }
  }
}
`;

const guardPlugin: Plugin<GraphQLContext> = {
  onValidate({ addValidationRule }) {
    addValidationRule(depthLimitRule(6));
    addValidationRule(aliasLimitRule(20));
  },
};

const yoga = createYoga<GraphQLContext>({
  schema: graphqlSchema,
  graphqlEndpoint: "/api/graphql",
  fetchAPI: { Response },
  plugins: [guardPlugin],
  graphiql: {
    title: "Copart GraphQL Playground",
    defaultQuery: DEFAULT_QUERY,
  },
  maskedErrors: false,
});

function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return req.headers.get("x-real-ip")?.slice(0, 64) ?? null;
}

function logGraphqlRequest(
  req: Request,
  principal: ApiPrincipal | null,
  status: number,
  durationMs: number
) {
  const shouldLog =
    principal?.authMethod === "api_key" || process.env.API_LOG_ALL === "true";
  if (!shouldLog) return;
  prisma.apiRequestLog
    .create({
      data: {
        apiKeyId: principal?.apiKeyId ?? null,
        userId: principal?.userId ?? null,
        method: req.method,
        path: "/api/graphql",
        status,
        durationMs,
        ip: clientIp(req),
        userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null,
      },
    })
    .catch(() => {});
}

async function handleGraphql(req: Request): Promise<Response> {
  const started = Date.now();
  const requestId = randomUUID();
  const extraHeaders: Record<string, string> = {
    ...corsHeaders(),
    "X-Request-Id": requestId,
  };

  // Serving GraphiQL HTML in a browser tab requires no API key up front.
  const accept = req.headers.get("accept") ?? "";
  if (req.method === "GET" && accept.includes("text/html") && !new URL(req.url).searchParams.has("query")) {
    const res = await yoga.fetch(req, {
      principal: null,
      loaders: createLoaders(),
      requestId,
    });
    return new Response(res.body, {
      status: res.status,
      headers: { ...Object.fromEntries(res.headers.entries()), ...extraHeaders },
    });
  }

  let principal: ApiPrincipal | null = null;
  const hasExplicitKey = Boolean(extractApiKeyFromRequest(req));
  try {
    principal = await authenticateApiRequest(req, "read");
  } catch (e) {
    // Reject invalid/revoked/expired explicit API keys immediately; allow unauthenticated
    // introspection & public `health` queries when no key was sent.
    if (hasExplicitKey && e instanceof ApiAuthError) {
      logGraphqlRequest(req, null, e.status, Date.now() - started);
      return Response.json(
        {
          errors: [
            {
              message: e.message,
              extensions: { code: e.code },
            },
          ],
          requestId,
        },
        { status: e.status, headers: extraHeaders }
      );
    }
  }

  if (principal) {
    const rlKey = principal.apiKeyId
      ? `key:${principal.apiKeyId}`
      : `session:${principal.userId}`;
    const rl =
      (await checkRateLimitRedis(rlKey, principal.rateLimitPerMin)) ??
      apiRateLimiter.check(rlKey, principal.rateLimitPerMin);
    Object.assign(extraHeaders, rateLimitHeaders(rl));
    if (!rl.allowed) {
      logGraphqlRequest(req, principal, 429, Date.now() - started);
      return Response.json(
        {
          errors: [
            {
              message: `Rate limit of ${rl.limit} requests/minute exceeded.`,
              extensions: { code: "RATE_LIMITED" },
            },
          ],
          requestId,
        },
        { status: 429, headers: extraHeaders }
      );
    }

    if (principal.apiKeyId && principal.monthlyQuota && principal.monthlyQuota > 0) {
      const redisQuota = await checkMonthlyQuotaRedis(
        principal.apiKeyId,
        principal.monthlyQuota
      );
      let allowed = true;
      let remaining = 0;
      if (redisQuota) {
        allowed = redisQuota.allowed;
        remaining = redisQuota.remaining;
      } else {
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const used = await prisma.apiRequestLog.count({
          where: { apiKeyId: principal.apiKeyId, createdAt: { gte: monthStart } },
        });
        allowed = used < principal.monthlyQuota;
        remaining = Math.max(0, principal.monthlyQuota - used - 1);
      }
      extraHeaders["X-Quota-Limit"] = String(principal.monthlyQuota);
      extraHeaders["X-Quota-Remaining"] = String(remaining);
      if (!allowed) {
        logGraphqlRequest(req, principal, 429, Date.now() - started);
        return Response.json(
          {
            errors: [
              {
                message: `Monthly quota of ${principal.monthlyQuota} requests reached.`,
                extensions: { code: "QUOTA_EXCEEDED" },
              },
            ],
            requestId,
          },
          { status: 429, headers: extraHeaders }
        );
      }
    }
  }

  const res = await yoga.fetch(req, {
    principal,
    loaders: createLoaders(),
    requestId,
  });

  const mergedHeaders = new Headers(res.headers);
  for (const [k, v] of Object.entries(extraHeaders)) {
    mergedHeaders.set(k, v);
  }
  logGraphqlRequest(req, principal, res.status, Date.now() - started);
  return new Response(res.body, {
    status: res.status,
    headers: mergedHeaders,
  });
}

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return handleGraphql(req);
}

export function POST(req: Request) {
  return handleGraphql(req);
}
