import { FACET_FIELDS, SORTABLE } from "../../shared/filters.mjs";
import { WEBHOOK_EVENTS } from "../../shared/notify.mjs";

export type OpenApiParam = {
  name: string;
  in: "path" | "query";
  required?: boolean;
  description: string;
  schema: { type: string; enum?: string[]; default?: unknown };
  example?: string;
};

export type OpenApiOperation = {
  tags: string[];
  summary: string;
  description?: string;
  security?: Array<Record<string, string[]>>;
  "x-scope"?: string | null;
  parameters?: OpenApiParam[];
  requestBody?: {
    required?: boolean;
    content: {
      "application/json": {
        schema: Record<string, unknown>;
        example?: unknown;
      };
    };
  };
  responses: Record<string, { description: string }>;
};

const LOT_FILTER_PARAMS: OpenApiParam[] = [
  { name: "q", in: "query", description: "Free-text search across lot number, VIN, make, model, trim, description", schema: { type: "string" }, example: "camry" },
  ...Object.keys(FACET_FIELDS).map((k) => ({
    name: k,
    in: "query" as const,
    description: `Filter by ${k} (repeatable, case-insensitive)`,
    schema: { type: "string" },
  })),
  { name: "vin", in: "query", description: "VIN prefix filter (case-insensitive)", schema: { type: "string" } },
  { name: "yearMin", in: "query", description: "Minimum model year", schema: { type: "integer" } },
  { name: "yearMax", in: "query", description: "Maximum model year", schema: { type: "integer" } },
  { name: "milesMin", in: "query", description: "Minimum odometer mileage", schema: { type: "integer" } },
  { name: "milesMax", in: "query", description: "Maximum odometer mileage", schema: { type: "integer" } },
  { name: "bidMin", in: "query", description: "Minimum current bid (USD)", schema: { type: "number" } },
  { name: "bidMax", in: "query", description: "Maximum current bid (USD)", schema: { type: "number" } },
  { name: "buyNowMin", in: "query", description: "Minimum Buy It Now price (USD)", schema: { type: "number" } },
  { name: "buyNowMax", in: "query", description: "Maximum Buy It Now price (USD)", schema: { type: "number" } },
  { name: "retailMin", in: "query", description: "Minimum estimated retail value (USD)", schema: { type: "number" } },
  { name: "retailMax", in: "query", description: "Maximum estimated retail value (USD)", schema: { type: "number" } },
  { name: "dateFrom", in: "query", description: "Auction date start (YYYY-MM-DD)", schema: { type: "string" } },
  { name: "dateTo", in: "query", description: "Auction date end (YYYY-MM-DD)", schema: { type: "string" } },
  { name: "enriched", in: "query", description: "Set to 1 to return only detail-enriched lots", schema: { type: "string", enum: ["1"] } },
  { name: "hasBuyNow", in: "query", description: "Set to 1 to return only lots with Buy It Now > 0", schema: { type: "string", enum: ["1"] } },
  { name: "hasImages", in: "query", description: "Set to 1 to return only lots with images", schema: { type: "string", enum: ["1"] } },
  { name: "fields", in: "query", description: "summary (default) or full (includes media, announcements, damageReport)", schema: { type: "string", enum: ["summary", "full"], default: "summary" } },
  { name: "sort", in: "query", description: "Sort column or 'soon' for upcoming auctions", schema: { type: "string", enum: ["soon", ...SORTABLE], default: "scrapedAt" } },
  { name: "dir", in: "query", description: "Sort direction", schema: { type: "string", enum: ["asc", "desc"], default: "desc" } },
  { name: "page", in: "query", description: "Page number (1-based)", schema: { type: "integer", default: 1 } },
  { name: "perPage", in: "query", description: "Items per page (1-200)", schema: { type: "integer", default: 50 } },
  { name: "cursor", in: "query", description: "Keyset cursor (last lotNumber from meta.nextCursor) for fast deep pagination", schema: { type: "string" } },
];

const AUTH_REQUIRED: Array<Record<string, string[]>> = [
  { BearerAuth: [] },
  { ApiKeyAuth: [] },
];

export function buildOpenApiSpec(serverUrl = "") {
  const paths: Record<string, Record<string, OpenApiOperation>> = {
    "/api/v1/health": {
      get: {
        tags: ["System"],
        summary: "API health & catalog freshness",
        description: "Public health check reporting database connectivity, total lots/sales, and last scrape timestamp.",
        "x-scope": null,
        responses: { "200": { description: "Healthy" }, "503": { description: "Database unavailable" } },
      },
    },
    "/api/v1/health/browserless": {
      post: {
        tags: ["System"],
        summary: "Test CDP connectivity to Browserless",
        description: "Performs a real CDP handshake against the supplied URL, saved Settings browserlessUrl, or BROWSERLESS_URL env var and returns Chromium version and latency (tokens are always redacted).",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string", description: "Optional override ws(s):// or http(s):// CDP URL to test before saving" },
                },
              },
              example: { url: "wss://chrome.browserless.io?token=YOUR_TOKEN" },
            },
          },
        },
        responses: {
          "200": { description: "Connected (or unconfigured status)" },
          "502": { description: "Browserless endpoint unreachable or rejected handshake" },
        },
      },
    },
    "/api/v1/health/proxy": {
      post: {
        tags: ["System"],
        summary: "Test outbound connectivity through configured or supplied proxy",
        description: "Tests HTTP CONNECT or SOCKS5 proxy connectivity and returns masked proxy URL, latency, and detected exit IP.",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string", description: "Optional override proxy URL (http/https/socks5)" },
                },
              },
              example: { url: "http://user:pass@proxy.example.com:8080" },
            },
          },
        },
        responses: {
          "200": { description: "Connected (or unconfigured status)" },
          "502": { description: "Proxy unreachable or rejected handshake" },
        },
      },
    },
    "/api/v1/postman.json": {
      get: {
        tags: ["System"],
        summary: "Download ready-to-import Postman v2.1 collection",
        "x-scope": null,
        responses: { "200": { description: "Postman v2.1 JSON collection" } },
      },
    },

    "/api/v1/lots": {
      get: {
        tags: ["Lots"],
        summary: "Search and filter Copart lots",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: LOT_FILTER_PARAMS,
        responses: { "200": { description: "Paginated lots list" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/v1/lots/batch": {
      post: {
        tags: ["Lots"],
        summary: "Batch lookup up to 100 lots by lotNumber",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["lotNumbers"],
                properties: {
                  lotNumbers: { type: "array", items: { type: "string" }, maxItems: 100 },
                  fields: { type: "string", enum: ["summary", "full"] },
                },
              },
              example: { lotNumbers: ["77057916", "67277156"], fields: "summary" },
            },
          },
        },
        responses: { "200": { description: "Matched lots and list of missing lotNumbers" }, "400": { description: "Invalid lotNumbers" } },
      },
    },
    "/api/v1/lots/export": {
      get: {
        tags: ["Lots"],
        summary: "Export filtered lots (CSV, JSON, or NDJSON)",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "format", in: "query", description: "Output format", schema: { type: "string", enum: ["csv", "json", "ndjson"], default: "csv" } },
          { name: "limit", in: "query", description: "Row limit (max 50,000 for CSV; 10,000 for JSON/NDJSON)", schema: { type: "integer" } },
          ...LOT_FILTER_PARAMS.filter((p) => !["page", "perPage", "fields"].includes(p.name)),
        ],
        responses: { "200": { description: "Exported catalog rows" }, "400": { description: "Invalid format" } },
      },
    },
    "/api/v1/lots/{lotNumber}": {
      get: {
        tags: ["Lots"],
        summary: "Get full detail for a single lot",
        description: "Returns full vehicle specs, structured media (gallery, thumbs, hi-res, engine video), vehicle announcements, condition-report damage panels, sale info, recent bids, and price summary.",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Copart lot number", schema: { type: "string" }, example: "77057916" },
        ],
        responses: { "200": { description: "Full lot record" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/lots/{lotNumber}/bids": {
      get: {
        tags: ["Lots"],
        summary: "Get paginated bid history for a lot",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Copart lot number", schema: { type: "string" }, example: "77057916" },
          { name: "page", in: "query", description: "Page number", schema: { type: "integer", default: 1 } },
          { name: "perPage", in: "query", description: "Items per page (1-200)", schema: { type: "integer", default: 50 } },
        ],
        responses: { "200": { description: "Paginated bid history" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/lots/{lotNumber}/prices": {
      get: {
        tags: ["Lots"],
        summary: "Get observed price timeline and summary for a lot",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Copart lot number", schema: { type: "string" }, example: "77057916" },
          { name: "limit", in: "query", description: "Max points (1-1000)", schema: { type: "integer", default: 500 } },
        ],
        responses: { "200": { description: "Price points and min/max/change summary" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/lots/{lotNumber}/similar": {
      get: {
        tags: ["Lots"],
        summary: "Find comparable lots (same make, model, ±2 model years)",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Reference lot number", schema: { type: "string" }, example: "77057916" },
          { name: "limit", in: "query", description: "Max comparable lots (1-50)", schema: { type: "integer", default: 10 } },
        ],
        responses: { "200": { description: "Comparable lots list" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/lots/{lotNumber}/refresh": {
      post: {
        tags: ["Lots"],
        summary: "Queue an on-demand live refresh/enrichment for a lot",
        description: "Queues a prioritized 'refresh' job on the scraper worker to live-fetch full Solr details, gallery images, announcements, and damage panels from Copart and sync to Postgres.",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Numeric Copart lot number (5-12 digits)", schema: { type: "string" }, example: "77057916" },
        ],
        responses: { "202": { description: "Refresh job queued with pollUrl" }, "400": { description: "Invalid lot number" } },
      },
    },

    "/api/v1/lots/{lotNumber}/estimate": {
      get: {
        tags: ["Lots"],
        summary: "Calculate Copart out-the-door fees, equity, and recommended max bid",
        description: "Computes Copart buyer fee tier, virtual live-bid fee, gate/environmental/title fees, optional shipping, estimated equity vs retailValue, and recommended max bid for a target margin.",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Copart lot number", schema: { type: "string" }, example: "77057916" },
          { name: "bid", in: "query", description: "Override bid amount in USD (defaults to lot currentBid)", schema: { type: "number" } },
          { name: "shipping", in: "query", description: "Estimated tow/transport shipping cost in USD", schema: { type: "number" } },
          { name: "targetMarginPct", in: "query", description: "Target margin below retailValue % (default 35)", schema: { type: "number", default: 35 } },
        ],
        responses: { "200": { description: "Full out-the-door fee breakdown and buy-now estimate" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/deals": {
      get: {
        tags: ["Market Intelligence"],
        summary: "Find top undervalued Copart deals scored 0-100",
        description: "Scores active lots by net out-the-door discount below retailValue plus condition and keys bonuses.",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "minDiscountPct", in: "query", description: "Minimum net discount % (default 25)", schema: { type: "number", default: 25 } },
          { name: "minRetail", in: "query", description: "Minimum retailValue USD (default 5000)", schema: { type: "number", default: 5000 } },
          { name: "maxBid", in: "query", description: "Maximum currentBid USD", schema: { type: "number" } },
          { name: "shipping", in: "query", description: "Estimated shipping USD included in net cost", schema: { type: "number", default: 0 } },
          { name: "make", in: "query", description: "Filter by make", schema: { type: "string" } },
          { name: "state", in: "query", description: "Filter by yard state", schema: { type: "string" } },
          { name: "damage", in: "query", description: "Filter by primary damage", schema: { type: "string" } },
          { name: "page", in: "query", description: "Page number", schema: { type: "integer", default: 1 } },
          { name: "perPage", in: "query", description: "Items per page (1-100)", schema: { type: "integer", default: 25 } },
        ],
        responses: { "200": { description: "Scored deals list with fee breakdown" } },
      },
    },
    "/api/v1/market/comps": {
      get: {
        tags: ["Market Intelligence"],
        summary: "Get active & sold market comparables and price percentiles",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "make", in: "query", required: true, description: "Vehicle make", schema: { type: "string" }, example: "TOYOTA" },
          { name: "model", in: "query", required: true, description: "Vehicle model", schema: { type: "string" }, example: "CAMRY" },
          { name: "year", in: "query", description: "Center model year", schema: { type: "integer" }, example: "2021" },
          { name: "yearDelta", in: "query", description: "± year window (default 2)", schema: { type: "integer", default: 2 } },
          { name: "damage", in: "query", description: "Optional damage filter", schema: { type: "string" } },
          { name: "limit", in: "query", description: "Max sample comps returned (1-50)", schema: { type: "integer", default: 15 } },
        ],
        responses: { "200": { description: "Percentile stats (avg/median/p25/p75/sold) and sample comps" }, "400": { description: "Missing make/model" } },
      },
    },
    "/api/v1/vin/{vin}": {
      get: {
        tags: ["VIN"],
        summary: "Lookup lots by full or masked VIN",
        description: "Supports exact 17-character VINs as well as 6+ character VIN prefixes (trailing '*' mask allowed).",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "vin", in: "path", required: true, description: "Full or prefix VIN (6-17 chars)", schema: { type: "string" }, example: "4T1BF1FK" },
          { name: "fields", in: "query", description: "summary or full", schema: { type: "string", enum: ["summary", "full"], default: "summary" } },
        ],
        responses: { "200": { description: "Matching lots" }, "400": { description: "Invalid VIN" } },
      },
    },

    "/api/v1/vin/{vin}/decode": {
      get: {
        tags: ["VIN"],
        summary: "Decode a VIN via NHTSA vPIC + open safety recalls (7-day cache)",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "vin", in: "path", required: true, description: "Full 17-character or 6+ char prefix VIN", schema: { type: "string" }, example: "4T1BF1FK5GU123456" },
          { name: "refresh", in: "query", description: "Set to 1 to bypass 7-day cache", schema: { type: "string", enum: ["1"] } },
        ],
        responses: { "200": { description: "Decoded vehicle specs and open NHTSA recalls" }, "400": { description: "Invalid VIN" } },
      },
    },

    "/api/v1/sales": {
      get: {
        tags: ["Sales"],
        summary: "List auction calendar sales",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "q", in: "query", description: "Search sale ID, yard name, or state", schema: { type: "string" } },
          { name: "state", in: "query", description: "Region/state filter", schema: { type: "string" } },
          { name: "yard", in: "query", description: "Yard number filter", schema: { type: "string" } },
          { name: "status", in: "query", description: "Sale status (e.g. LIVE, Future)", schema: { type: "string" } },
          { name: "dateFrom", in: "query", description: "Start date (YYYY-MM-DD)", schema: { type: "string" } },
          { name: "dateTo", in: "query", description: "End date (YYYY-MM-DD)", schema: { type: "string" } },
          { name: "sort", in: "query", description: "Sort column", schema: { type: "string", enum: ["saleDate", "inventoryCount", "yardName", "state", "scrapedAt"], default: "saleDate" } },
          { name: "dir", in: "query", description: "Sort direction", schema: { type: "string", enum: ["asc", "desc"], default: "asc" } },
          { name: "page", in: "query", description: "Page number", schema: { type: "integer", default: 1 } },
          { name: "perPage", in: "query", description: "Items per page (1-200)", schema: { type: "integer", default: 50 } },
        ],
        responses: { "200": { description: "Paginated sales list" } },
      },
    },
    "/api/v1/sales/{id}": {
      get: {
        tags: ["Sales"],
        summary: "Get a single auction sale by ID",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "id", in: "path", required: true, description: "Sale ID", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Sale detail with live lot count" }, "404": { description: "Sale not found" } },
      },
    },
    "/api/v1/sales/{id}/lots": {
      get: {
        tags: ["Sales"],
        summary: "List lots belonging to a specific sale",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "id", in: "path", required: true, description: "Sale ID", schema: { type: "string" } },
          ...LOT_FILTER_PARAMS.filter((p) => p.name !== "saleId"),
        ],
        responses: { "200": { description: "Paginated lots in the sale" }, "404": { description: "Sale not found" } },
      },
    },

    "/api/v1/yards": {
      get: {
        tags: ["Yards"],
        summary: "List Copart yards with inventory counts and average bids",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "state", in: "query", description: "2-letter yard state code (e.g. CA, TX)", schema: { type: "string" } },
          { name: "q", in: "query", description: "Search yard number, name, or state", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Aggregated yards list" } },
      },
    },
    "/api/v1/yards/{yardNumber}/lots": {
      get: {
        tags: ["Yards"],
        summary: "List lots at a specific yard",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "yardNumber", in: "path", required: true, description: "Copart yard number", schema: { type: "string" }, example: "855" },
          ...LOT_FILTER_PARAMS.filter((p) => p.name !== "yard"),
        ],
        responses: { "200": { description: "Paginated lots at the yard" } },
      },
    },

    "/api/v1/makes": {
      get: {
        tags: ["Taxonomy"],
        summary: "List vehicle makes with lot counts and average current bid",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "q", in: "query", description: "Substring filter on make", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Makes taxonomy list" } },
      },
    },
    "/api/v1/makes/{make}/models": {
      get: {
        tags: ["Taxonomy"],
        summary: "List models for a specific make with counts and year bounds",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "make", in: "path", required: true, description: "Vehicle make", schema: { type: "string" }, example: "TOYOTA" },
          { name: "q", in: "query", description: "Substring filter on model", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Models taxonomy list" } },
      },
    },
    "/api/v1/facets": {
      get: {
        tags: ["Taxonomy"],
        summary: "Get catalog facet counts and mileage histogram bands",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        responses: { "200": { description: "Cached facet counts and mileage bands" } },
      },
    },
    "/api/v1/stats": {
      get: {
        tags: ["Taxonomy"],
        summary: "Get overall catalog statistics and coverage metrics",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        responses: { "200": { description: "Catalog summary metrics, top makes, and top states" } },
      },
    },

    "/api/v1/watches": {
      get: {
        tags: ["Watches"],
        summary: "List caller's watched lots",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        responses: { "200": { description: "Watched lots with belowTarget flags" } },
      },
      post: {
        tags: ["Watches"],
        summary: "Add or update a watched lot with optional target price",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["lotNumber"],
                properties: {
                  lotNumber: { type: "string" },
                  targetPrice: { type: "number", nullable: true },
                  note: { type: "string", nullable: true },
                },
              },
              example: { lotNumber: "77057916", targetPrice: 6500, note: "Clean rear" },
            },
          },
        },
        responses: { "201": { description: "Watch created" }, "200": { description: "Watch updated" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/watches/{lotNumber}": {
      delete: {
        tags: ["Watches"],
        summary: "Remove a lot from the watchlist",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "Lot number", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Watch removed" }, "404": { description: "Watch not found" } },
      },
    },

    "/api/v1/searches": {
      get: {
        tags: ["Saved Searches"],
        summary: "List caller's saved searches",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        responses: { "200": { description: "Saved searches list" } },
      },
      post: {
        tags: ["Saved Searches"],
        summary: "Create a saved search",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string" },
                  filters: { type: "object" },
                  alertsOn: { type: "boolean" },
                },
              },
              example: { name: "CA Hybrid Toyotas", filters: { make: "TOYOTA", state: "CA", fuel: "HYBRID ENGINE" }, alertsOn: true },
            },
          },
        },
        responses: { "201": { description: "Saved search created" } },
      },
    },
    "/api/v1/searches/{id}": {
      get: {
        tags: ["Saved Searches"],
        summary: "Get a saved search by ID",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [{ name: "id", in: "path", required: true, description: "Saved search ID", schema: { type: "string" } }],
        responses: { "200": { description: "Saved search" }, "404": { description: "Not found" } },
      },
      patch: {
        tags: ["Saved Searches"],
        summary: "Update a saved search name, filters, or alertsOn",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        parameters: [{ name: "id", in: "path", required: true, description: "Saved search ID", schema: { type: "string" } }],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { name: { type: "string" }, filters: { type: "object" }, alertsOn: { type: "boolean" } },
              },
              example: { alertsOn: true },
            },
          },
        },
        responses: { "200": { description: "Updated saved search" }, "404": { description: "Not found" } },
      },
      delete: {
        tags: ["Saved Searches"],
        summary: "Delete a saved search",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        parameters: [{ name: "id", in: "path", required: true, description: "Saved search ID", schema: { type: "string" } }],
        responses: { "200": { description: "Deleted" }, "404": { description: "Not found" } },
      },
    },

    "/api/v1/alerts": {
      get: {
        tags: ["Alerts"],
        summary: "List caller's alerts",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "limit", in: "query", description: "Max alerts (1-100)", schema: { type: "integer", default: 30 } },
          { name: "unsentOnly", in: "query", description: "Set to 1 to return only unsent alerts", schema: { type: "string", enum: ["1"] } },
        ],
        responses: { "200": { description: "Alerts list" } },
      },
    },
    "/api/v1/alerts/evaluate": {
      post: {
        tags: ["Alerts"],
        summary: "Evaluate watches and saved searches for caller immediately",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        responses: { "200": { description: "Evaluation summary (created, sent, failed, skipped)" } },
      },
    },

    "/api/v1/webhooks": {
      get: {
        tags: ["Webhooks"],
        summary: "List configured outbound webhooks (masked URLs, never exposes secrets)",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        responses: { "200": { description: "Webhook list" } },
      },
      post: {
        tags: ["Webhooks"],
        summary: "Register an outbound webhook (Discord, Slack, Telegram, or HMAC-signed generic)",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["kind", "url"],
                properties: {
                  kind: { type: "string", enum: ["discord", "slack", "telegram", "generic"] },
                  url: { type: "string" },
                  chatId: { type: "string", nullable: true },
                  secret: { type: "string", minLength: 16 },
                  generateSecret: { type: "boolean" },
                  events: { type: "array", items: { type: "string", enum: [...WEBHOOK_EVENTS] } },
                },
              },
              example: {
                kind: "generic",
                url: "https://hooks.example.com/copart",
                generateSecret: true,
                events: ["watch_target", "search_match"],
              },
            },
          },
        },
        responses: { "201": { description: "Webhook registered (secret shown once if set/generated)" }, "400": { description: "Validation error or blocked URL" } },
      },
    },
    "/api/v1/webhooks/{id}": {
      patch: {
        tags: ["Webhooks"],
        summary: "Enable/disable or update events on a webhook",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        parameters: [{ name: "id", in: "path", required: true, description: "Webhook ID", schema: { type: "string" } }],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  enabled: { type: "boolean" },
                  events: { type: "array", items: { type: "string", enum: [...WEBHOOK_EVENTS] } },
                },
              },
              example: { enabled: true },
            },
          },
        },
        responses: { "200": { description: "Webhook updated" }, "404": { description: "Not found" } },
      },
      delete: {
        tags: ["Webhooks"],
        summary: "Delete a webhook",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        parameters: [{ name: "id", in: "path", required: true, description: "Webhook ID", schema: { type: "string" } }],
        responses: { "200": { description: "Webhook deleted" }, "404": { description: "Not found" } },
      },
    },
    "/api/v1/webhooks/{id}/test": {
      post: {
        tags: ["Webhooks"],
        summary: "Send a signed test delivery to an existing webhook",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        parameters: [{ name: "id", in: "path", required: true, description: "Webhook ID", schema: { type: "string" } }],
        responses: { "200": { description: "Delivery succeeded" }, "502": { description: "Upstream webhook rejected delivery" } },
      },
    },

    "/api/v1/webhooks/{id}/deliveries": {
      get: {
        tags: ["Webhooks"],
        summary: "List outbound delivery attempts, HTTP statuses, and errors for a webhook",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "id", in: "path", required: true, description: "Webhook ID", schema: { type: "string" } },
          { name: "page", in: "query", description: "Page number", schema: { type: "integer", default: 1 } },
          { name: "perPage", in: "query", description: "Items per page (1-100)", schema: { type: "integer", default: 30 } },
        ],
        responses: { "200": { description: "Paginated delivery attempt log" }, "404": { description: "Not found" } },
      },
    },

    "/api/v1/jobs": {
      get: {
        tags: ["Jobs"],
        summary: "List scraper job definitions, schedules, and recent runs",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [{ name: "limit", in: "query", description: "Max runs (1-100)", schema: { type: "integer", default: 40 } }],
        responses: { "200": { description: "Job definitions, schedules, and runs" } },
      },
      post: {
        tags: ["Jobs"],
        summary: "Enqueue a scraper job (catalog, incremental, enrich, or refresh)",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["job"],
                properties: {
                  job: { type: "string", enum: ["catalog", "incremental", "enrich", "refresh", "sniper"] },
                  maxLots: { type: "integer" },
                  maxYards: { type: "integer" },
                  yards: { type: "array", items: { type: "string" }, maxItems: 100 },
                  states: { type: "array", items: { type: "string" }, maxItems: 60 },
                  lotNumbers: { type: "array", items: { type: "string" }, maxItems: 50 },
                  shards: {
                    type: "integer",
                    minimum: 1,
                    maximum: 16,
                    description: "Optional BullMQ parallel yard shards (2-16) for catalog/incremental crawls",
                  },
                  skipExisting: {
                    type: "boolean",
                    description: "Skip already-fetched lots during catalog crawls (enrichment is always unaffected)",
                  },
                },
              },
              example: { job: "refresh", lotNumbers: ["77057916"] },
            },
          },
        },
        responses: { "202": { description: "Job queued" }, "409": { description: "Job already active" } },
      },
    },
    "/api/v1/jobs/{id}": {
      get: {
        tags: ["Jobs"],
        summary: "Get job run status, progress counts, and log tail",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [{ name: "id", in: "path", required: true, description: "Job run ID", schema: { type: "string" } }],
        responses: { "200": { description: "Job run record" }, "404": { description: "Not found" } },
      },
      delete: {
        tags: ["Jobs"],
        summary: "Cancel a queued or running job",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        parameters: [{ name: "id", in: "path", required: true, description: "Job run ID", schema: { type: "string" } }],
        responses: { "200": { description: "Job cancelled" }, "409": { description: "Job not cancellable" } },
      },
    },
    "/api/v1/stream": {
      get: {
        tags: ["Realtime"],
        summary: "Subscribe to real-time platform events via Server-Sent Events (SSE)",
        description:
          "Streams live job.queued, job.started, job.log, job.finished, catalog.synced, and worker heartbeat events over text/event-stream using Redis Pub/Sub (with automatic DB fallback).",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          {
            name: "events",
            in: "query",
            description: "Comma-separated event filter (e.g. job.finished,catalog.synced)",
            schema: { type: "string" },
            example: "job.finished,catalog.synced",
          },
        ],
        responses: {
          "200": { description: "text/event-stream SSE event stream" },
        },
      },
    },
    "/api/v1/lots/{lotNumber}/archive-images": {
      post: {
        tags: ["Lots"],
        summary: "Archive a lot's photos permanently to Cloudflare R2 / S3 storage",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        parameters: [
          {
            name: "lotNumber",
            in: "path",
            required: true,
            description: "6-12 digit Copart lot number",
            schema: { type: "string" },
            example: "77057916",
          },
        ],
        responses: {
          "200": { description: "Archived CDN image URLs saved to extra.archived_images" },
          "404": { description: "Lot not found" },
          "503": { description: "R2 storage not configured" },
        },
      },
    },
    "/api/v1/rpc/copart.v1.CopartService/StreamLots": {
      post: {
        tags: ["RPC"],
        summary: "ConnectRPC-compatible NDJSON bulk lot streaming (up to 50,000 lots)",
        description:
          "Streams filtered lots in keyset cursor batches of 500 over application/x-ndjson without buffering the entire result set. Matches proto/copart/v1/copart.proto CopartService.StreamLots.",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  q: { type: "string" },
                  make: { type: "string" },
                  model: { type: "string" },
                  state: { type: "string" },
                  damage: { type: "string" },
                  yearMin: { type: "integer" },
                  yearMax: { type: "integer" },
                  bidMin: { type: "number" },
                  bidMax: { type: "number" },
                  runsAndDrives: { type: "boolean" },
                  hasKeys: { type: "boolean" },
                  limit: { type: "integer", default: 5000, maximum: 50000 },
                  fields: { type: "string", enum: ["summary", "full"], default: "summary" },
                },
              },
              example: { make: "TOYOTA", state: "CA", limit: 1000 },
            },
          },
        },
        responses: {
          "200": { description: "Newline-delimited JSON stream of LotSummary or LotDetail records" },
        },
      },
    },
    "/api/v1/search/reindex": {
      post: {
        tags: ["Catalog"],
        summary: "Trigger a full or incremental Meilisearch reindex from Postgres",
        security: AUTH_REQUIRED,
        "x-scope": "jobs",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  since: {
                    type: "string",
                    description: "Optional ISO timestamp for incremental reindex",
                  },
                },
              },
              example: {},
            },
          },
        },
        responses: {
          "202": { description: "Reindex started in background" },
          "503": { description: "Meilisearch not configured" },
        },
      },
    },
    "/api/v1/search/suggest": {
      get: {
        tags: ["Catalog"],
        summary: "Instant typo-tolerant search autocomplete and dynamic facet counts",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "q", in: "query", description: "Search query text", schema: { type: "string" }, example: "toyta camry" },
          { name: "limit", in: "query", description: "Max suggested lots (1-25)", schema: { type: "integer", default: 10 } },
        ],
        responses: { "200": { description: "Suggested lots + facet counts (Meilisearch or Postgres)" } },
      },
    },
    "/api/v1/lots/{lotNumber}/analyze": {
      post: {
        tags: ["Lots"],
        summary: "AI & heuristic damage, repair-cost, risk-flag, and Buy/Consider/Pass analysis",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        parameters: [
          { name: "lotNumber", in: "path", required: true, description: "6-12 digit lot number", schema: { type: "string" }, example: "77057916" },
        ],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  bid: { type: "number" },
                  shipping: { type: "number" },
                  targetMarginPct: { type: "number" },
                  useVision: { type: "boolean" },
                },
              },
              example: { shipping: 650, targetMarginPct: 25 },
            },
          },
        },
        responses: { "200": { description: "Repair range, risk flags, maxSafeBid, and BUY/CONSIDER/PASS verdict" }, "404": { description: "Lot not found" } },
      },
    },
    "/api/v1/ingest/lots": {
      post: {
        tags: ["Catalog"],
        summary: "Normalize and ingest multi-auction lots (Copart or IAAI) into Postgres and Meilisearch",
        security: AUTH_REQUIRED,
        "x-scope": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["source", "lots"],
                properties: {
                  source: { type: "string", enum: ["copart", "iaai"] },
                  lots: { type: "array", items: { type: "object" }, maxItems: 500 },
                },
              },
              example: {
                source: "iaai",
                lots: [{ stockNumber: "41234567", year: 2022, make: "TOYOTA", model: "CAMRY", primaryDamage: "Front End", acv: 22500, currentBid: 6400 }],
              },
            },
          },
        },
        responses: { "202": { description: "Normalized lots upserted and indexed" } },
      },
    },
    "/api/v1/billing/plans": {
      get: {
        tags: ["Billing"],
        summary: "List API subscription plans, quotas, rate limits, and caller usage",
        responses: { "200": { description: "Plan catalog and optional caller usage summary" } },
      },
    },
    "/api/v1/billing/checkout": {
      post: {
        tags: ["Billing"],
        summary: "Create a Stripe Checkout Session to upgrade API plan tier",
        security: AUTH_REQUIRED,
        "x-scope": "read",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["plan"],
                properties: {
                  plan: { type: "string", enum: ["pro", "business", "enterprise"] },
                  successUrl: { type: "string" },
                  cancelUrl: { type: "string" },
                },
              },
              example: { plan: "pro" },
            },
          },
        },
        responses: {
          "201": { description: "Stripe checkoutUrl returned" },
          "503": { description: "Stripe not configured" },
        },
      },
    },
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "Copart Catalog & Auction REST API",
      version: "1.0.0",
      description:
        "Full REST API for searching Copart vehicles, VIN lookups, auction sales, yards, makes/models, bid & price histories, watchlists, HMAC-signed webhooks, and on-demand live lot refreshes.",
    },
    servers: [{ url: serverUrl || "/" }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "API key passed as 'Authorization: Bearer cpk_live_...'",
        },
        ApiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "X-API-Key",
          description: "API key passed via 'X-API-Key: cpk_live_...'",
        },
      },
      schemas: {
        ErrorEnvelope: {
          type: "object",
          properties: {
            error: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: {},
              },
            },
            requestId: { type: "string" },
          },
        },
      },
    },
    paths,
  };
}

/** Generate a Postman v2.1.0 collection directly from the live OpenAPI spec. */
export function buildPostmanCollection(serverUrl = "https://your-host") {
  const spec = buildOpenApiSpec(serverUrl);
  const byTag = new Map<string, unknown[]>();

  for (const [rawPath, ops] of Object.entries(spec.paths)) {
    for (const [m, op] of Object.entries(ops)) {
      const method = m.toUpperCase();
      const tag = op.tags?.[0] ?? "General";
      const pathWithVars = rawPath.replace(/\{([^}]+)\}/g, ":$1");
      const pathParams = (op.parameters ?? [])
        .filter((p) => p.in === "path")
        .map((p) => ({
          key: p.name,
          value: p.example ?? "",
          description: p.description,
        }));
      const queryParams = (op.parameters ?? [])
        .filter((p) => p.in === "query")
        .map((p) => ({
          key: p.name,
          value: p.example ?? "",
          description: p.description,
          disabled: !p.required,
        }));
      const exBody = op.requestBody?.content?.["application/json"]?.example;

      const item = {
        name: `${method} ${rawPath.replace(/^\/api\/v1/, "")} — ${op.summary}`,
        request: {
          method,
          header: exBody ? [{ key: "Content-Type", value: "application/json" }] : [],
          url: {
            raw: `{{baseUrl}}${pathWithVars}`,
            host: ["{{baseUrl}}"],
            path: pathWithVars.replace(/^\//, "").split("/"),
            ...(queryParams.length ? { query: queryParams } : {}),
            ...(pathParams.length ? { variable: pathParams } : {}),
          },
          ...(exBody
            ? {
                body: {
                  mode: "raw",
                  raw: JSON.stringify(exBody, null, 2),
                  options: { raw: { language: "json" } },
                },
              }
            : {}),
          description: op.description ?? op.summary,
        },
      };

      const folder = byTag.get(tag) ?? [];
      folder.push(item);
      byTag.set(tag, folder);
    }
  }

  return {
    info: {
      name: spec.info.title,
      description: spec.info.description,
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    auth: {
      type: "bearer",
      bearer: [{ key: "token", value: "{{apiKey}}", type: "string" }],
    },
    variable: [
      { key: "baseUrl", value: serverUrl || "https://your-host" },
      { key: "apiKey", value: "cpk_live_REPLACE_ME" },
    ],
    item: [...byTag.entries()].map(([name, item]) => ({ name, item })),
  };
}
