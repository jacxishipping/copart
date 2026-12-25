import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sha256Hex, signS3PutRequest } from "../src/lib/r2-sigv4.ts";
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  MCP_TOOLS,
  findMcpTool,
  listMcpToolsPublic,
} from "../src/lib/mcp-schema.ts";
import {
  normalizeMetricRoute,
  parseOrCreateTraceContext,
  parseSentryDsn,
  recordCacheMetric,
  recordHttpMetric,
  recordRateLimitMetric,
  renderPrometheusMetrics,
} from "../src/lib/telemetry.ts";
import { analyzeLotHeuristic } from "../src/lib/ai-analyzer.ts";
import { normalizeExternalLot } from "../src/lib/auction-normalizer.ts";
import { PLAN_TIERS, verifyStripeWebhookSignature } from "../src/lib/billing.ts";
import {
  cacheGetOrSet,
  checkMonthlyQuotaRedis,
  checkRateLimitRedis,
  pingRedis,
  publishEvent,
} from "../shared/redis.mjs";
import { buildJobArgv, splitIntoShards } from "../shared/jobs.mjs";

test("R2 SigV4 produces deterministic AWS4-HMAC-SHA256 Authorization header", () => {
  const payloadHash = sha256Hex("copart-image-bytes");
  const now = new Date("2026-06-15T12:00:00.000Z");
  const req1 = signS3PutRequest({
    endpoint: "https://acct123.r2.cloudflarestorage.com",
    bucket: "copart-media",
    key: "lots/77057916/01.jpg",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "auto",
    contentType: "image/jpeg",
    payloadHash,
    cacheControl: "public, max-age=31536000, immutable",
    now,
  });
  const req2 = signS3PutRequest({
    endpoint: "https://acct123.r2.cloudflarestorage.com/",
    bucket: "copart-media",
    key: "/lots/77057916/01.jpg",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "auto",
    contentType: "image/jpeg",
    payloadHash,
    cacheControl: "public, max-age=31536000, immutable",
    now,
  });

  assert.equal(req1.url, "https://acct123.r2.cloudflarestorage.com/copart-media/lots/77057916/01.jpg");
  assert.equal(req1.headers.Authorization, req2.headers.Authorization);
  assert.match(
    req1.headers.Authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20260615\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
  );
  assert.equal(req1.headers["x-amz-date"], "20260615T120000Z");
  assert.equal(req1.headers["x-amz-content-sha256"], payloadHash);
});

test("MCP tool catalog defines 10 valid tools with scopes and JSON schemas", () => {
  assert.equal(MCP_SERVER_INFO.name, "copart-api");
  assert.equal(MCP_PROTOCOL_VERSION, "2024-11-05");
  assert.equal(MCP_TOOLS.length, 10);

  const pub = listMcpToolsPublic();
  assert.equal(pub.length, 10);
  for (const t of pub) {
    assert.ok(t.name.length > 0);
    assert.ok(t.description.length > 10);
    assert.equal(t.inputSchema.type, "object");
    assert.equal("requiredScope" in t, false);
  }
  assert.equal(findMcpTool("search_lots")?.requiredScope, "read");
  assert.equal(findMcpTool("refresh_lot")?.requiredScope, "jobs");
  assert.equal(findMcpTool("nonexistent"), undefined);
});

test("Telemetry parses W3C traceparent, normalizes routes, parses Sentry DSN, and renders Prometheus", () => {
  const incoming = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  const child = parseOrCreateTraceContext(incoming);
  assert.equal(child.traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(child.parentSpanId, "00f067aa0ba902b7");
  assert.notEqual(child.spanId, "00f067aa0ba902b7");
  assert.match(child.traceparent, /^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);

  const fresh = parseOrCreateTraceContext(null);
  assert.equal(fresh.parentSpanId, null);
  assert.match(fresh.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

  assert.equal(normalizeMetricRoute("/api/v1/lots/77057916/estimate"), "/api/v1/lots/:lotNumber/estimate");
  assert.equal(normalizeMetricRoute("/api/v1/vin/1HGCM82633A004352/decode"), "/api/v1/vin/:vin/decode");

  const dsn = parseSentryDsn("https://abc123def@o12345.ingest.sentry.io/987654");
  assert.deepEqual(dsn, {
    envelopeUrl: "https://o12345.ingest.sentry.io/api/987654/envelope/",
    publicKey: "abc123def",
  });
  assert.equal(parseSentryDsn("not-a-url"), null);

  recordHttpMetric("GET", "/api/v1/lots/77057916", 200, 12.5);
  recordCacheMetric(true);
  recordCacheMetric(false);
  recordRateLimitMetric();
  const prom = renderPrometheusMetrics({ copart_catalog_lots_total: 97000 });
  assert.match(prom, /copart_http_requests_total\{method="GET",route="\/api\/v1\/lots\/:lotNumber",status="200",status_class="2xx"\} 1/);
  assert.match(prom, /copart_cache_requests_total\{result="hit"\} 1/);
  assert.match(prom, /copart_rate_limit_rejections_total 1/);
  assert.match(prom, /copart_catalog_lots_total 97000/);
});

test("Redis helper degrades gracefully when REDIS_URL is unset", async () => {
  const prev = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    const ping = await pingRedis();
    assert.deepEqual(ping, { configured: false, ok: false });
    assert.equal(await checkRateLimitRedis("test", 10), null);
    assert.equal(await checkMonthlyQuotaRedis("key1", 100), null);
    assert.equal(await publishEvent("job.log", { runId: "1" }), false);

    let called = 0;
    const res = await cacheGetOrSet("unit-test", 60, async () => {
      called++;
      return { ok: true };
    });
    assert.equal(called, 1);
    assert.equal(res.hit, false);
    assert.deepEqual(res.value, { ok: true });
  } finally {
    if (prev !== undefined) process.env.REDIS_URL = prev;
  }
});

test("splitIntoShards distributes yards evenly across parallel BullMQ shards", () => {
  const shards = splitIntoShards(["1", "2", "3", "4", "5", "6", "7", "2"], 3);
  assert.equal(shards.length, 3);
  assert.deepEqual(shards[0], ["1", "4", "7"]);
  assert.deepEqual(shards[1], ["2", "5"]);
  assert.deepEqual(shards[2], ["3", "6"]);
  assert.deepEqual(splitIntoShards([], 4), []);
});

test("buildJobArgv passes skip-existing flags only for catalog runs", () => {
  assert.ok(buildJobArgv("catalog", { skipExisting: true })?.includes("--skip-existing"));
  assert.ok(buildJobArgv("catalog", { skipExisting: false })?.includes("--no-skip-existing"));
  assert.equal(buildJobArgv("incremental", { skipExisting: true })?.includes("--skip-existing"), false);
  assert.equal(buildJobArgv("enrich", { maxLots: 500 })?.includes("--skip-existing"), false);
  assert.deepEqual(buildJobArgv("sniper", { maxLots: 100 }), ["-m", "copart", "enrich", "--max-lots", "100"]);
});

test("AI damage analyzer scores undervalued clean runners as BUY and parts-only burn as PASS", () => {
  const good = analyzeLotHeuristic(
    {
      lotNumber: "77057916",
      year: "2023",
      make: "TOYOTA",
      model: "CAMRY",
      damage: "MINOR DENT/SCRATCHES",
      condition: "Run and Drive",
      titleType: "Clean Title",
      keysPresent: "YES",
      currentBid: 8000,
      retailValue: 26000,
    },
    { shipping: 500 }
  );
  assert.equal(good.verdict, "BUY");
  assert.ok(good.costSummary.maxSafeBid && good.costSummary.maxSafeBid > 8000);

  const bad = analyzeLotHeuristic({
    lotNumber: "77057917",
    damage: "BURN",
    titleType: "NON-REPAIRABLE",
    currentBid: 9000,
    retailValue: 15000,
  });
  assert.equal(bad.verdict, "PASS");
  assert.ok(bad.riskFlags.some((f) => f.code === "NON_REPAIRABLE_TITLE"));
});

test("IAAI external normalizer maps IAAI fields into unified Lot schema", () => {
  const norm = normalizeExternalLot("iaai", {
    stockNumber: "41234567",
    year: 2022,
    make: "toyota",
    model: "rav4",
    primaryDamage: "Front End",
    acv: "$24,500",
    currentBid: 6200,
    branchName: "IAA Los Angeles",
    branchState: "ca",
    runAndDrive: true,
    hasKeys: true,
    mileage: "42,100 mi",
    vin: "2t3p1rfv0nw123456",
  });
  assert.ok(norm);
  assert.equal(norm.lotNumber, "iaai-41234567");
  assert.equal(norm.source, "iaai");
  assert.equal(norm.make, "TOYOTA");
  assert.equal(norm.yardState, "CA");
  assert.equal(norm.retailValue, 24500);
  assert.equal(norm.odometerMiles, 42100);
  assert.equal(norm.condition, "Run and Drive");
  assert.equal(norm.keysPresent, "YES");
});

test("Stripe billing webhook HMAC verifier accepts valid signatures and rejects tampered/expired payloads", () => {
  assert.equal(PLAN_TIERS.pro.rateLimitPerMin, 300);
  const secret = "whsec_test_secret_12345";
  const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
  const ts = 1700000000;
  const sig = createHmac("sha256", secret).update(`${ts}.${body}`, "utf8").digest("hex");

  assert.equal(
    verifyStripeWebhookSignature(body, `t=${ts},v1=${sig}`, secret, { nowSec: ts + 10 }).ok,
    true
  );
  assert.equal(
    verifyStripeWebhookSignature(body + " ", `t=${ts},v1=${sig}`, secret, { nowSec: ts + 10 }).ok,
    false
  );
  assert.equal(
    verifyStripeWebhookSignature(body, `t=${ts},v1=${sig}`, secret, { nowSec: ts + 600 }).ok,
    false
  );
});
