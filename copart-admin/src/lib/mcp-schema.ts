/**
 * Model Context Protocol (MCP) tool definitions & protocol constants.
 * Pure TypeScript (no server-only / DB imports) so unit tests can import it directly.
 */

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export const MCP_SERVER_INFO = {
  name: "copart-api",
  version: "1.0.0",
};

export type McpToolScope = "read" | "write" | "jobs" | "admin";

export type McpToolDef = {
  name: string;
  description: string;
  requiredScope: McpToolScope;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
};

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "search_lots",
    description:
      "Search Copart auction vehicle lots by make, model, year range, damage, state, price, or free-text query.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Free-text search across make, model, trim, VIN, lot number." },
        make: { type: "string", description: "Vehicle make (e.g. TOYOTA, FORD, BMW)." },
        model: { type: "string", description: "Vehicle model (e.g. CAMRY, F-150)." },
        yearMin: { type: "integer", description: "Minimum model year." },
        yearMax: { type: "integer", description: "Maximum model year." },
        damage: { type: "string", description: "Primary damage type (e.g. FRONT END, REAR END)." },
        state: { type: "string", description: "2-letter US state code for yard (e.g. CA, TX)." },
        maxBid: { type: "number", description: "Maximum current bid in USD." },
        runsAndDrives: { type: "boolean", description: "Filter to 'Run and Drive' vehicles." },
        hasKeys: { type: "boolean", description: "Filter to vehicles with keys present." },
        sort: {
          type: "string",
          enum: ["scrapedAt", "currentBid", "buyNow", "retailValue", "year", "odometer", "auctionDate"],
        },
        dir: { type: "string", enum: ["asc", "desc"] },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max lots to return (default 10)." },
      },
    },
  },
  {
    name: "get_lot",
    description:
      "Get complete vehicle details for a specific Copart lotNumber, including images, damage report, announcements, and recent bid history.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        lotNumber: { type: "string", description: "Numeric Copart lot number (6-12 digits)." },
      },
      required: ["lotNumber"],
    },
  },
  {
    name: "estimate_lot_cost",
    description:
      "Calculate total out-the-door Copart cost (buyer fee, virtual bid fee, gate fee, environmental fee, title fee, optional shipping) and estimated equity vs retail value.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        lotNumber: { type: "string", description: "Optional lotNumber to load bid, retailValue, and titleType from catalog." },
        bid: { type: "number", description: "Target bid amount in USD (overrides lot currentBid)." },
        shipping: { type: "number", description: "Estimated transport/shipping cost in USD (default 0)." },
        targetMarginPct: { type: "number", description: "Target margin percentage vs retail value for recommendedMaxBid (default 25)." },
      },
    },
  },
  {
    name: "find_deals",
    description:
      "Find top undervalued Copart auction lots ranked by composite deal score (discount vs retail, runs-and-drives, keys present) after Copart fees.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        make: { type: "string" },
        state: { type: "string" },
        minDiscountPct: { type: "number", description: "Minimum net discount percentage (default 25)." },
        minRetail: { type: "number", description: "Minimum retail value in USD (default 5000)." },
        maxBid: { type: "number", description: "Maximum current bid in USD." },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Number of deals to return (default 10)." },
      },
    },
  },
  {
    name: "market_comps",
    description:
      "Get market comparables (P25, median, P75, average current bids and sold prices) for a given make, model, and optional year/damage.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        make: { type: "string" },
        model: { type: "string" },
        year: { type: "integer" },
        yearDelta: { type: "integer", description: "Year window +/- (default 2)." },
        damage: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Number of sample comp lots (default 10)." },
      },
      required: ["make", "model"],
    },
  },
  {
    name: "decode_vin",
    description:
      "Decode a 17-character VIN using NHTSA vPIC (cached in Postgres) and retrieve open safety recalls plus matching Copart lots.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        vin: { type: "string", description: "17-character Vehicle Identification Number." },
      },
      required: ["vin"],
    },
  },
  {
    name: "list_yards",
    description: "List Copart auction yards with lot counts, active sales count, and average bids.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Optional 2-letter state filter." },
        q: { type: "string", description: "Optional yard name or number search." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Max yards to return (default 25)." },
      },
    },
  },
  {
    name: "list_sales",
    description: "List upcoming and active Copart auction sales.",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Optional 2-letter yard state filter." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max sales to return (default 20)." },
      },
    },
  },
  {
    name: "refresh_lot",
    description:
      "Enqueue an on-demand live scrape refresh for 1 to 20 Copart lot numbers (requires 'jobs' scope).",
    requiredScope: "jobs",
    inputSchema: {
      type: "object",
      properties: {
        lotNumbers: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 20,
          description: "Array of numeric Copart lot numbers to refresh live.",
        },
      },
      required: ["lotNumbers"],
    },
  },
  {
    name: "analyze_lot",
    description:
      "Underwrite a Copart vehicle: estimate repair cost range (low/mid/high), flag risks (salvage, airbags, flood, missing keys), calculate max safe bid, and return a BUY/CONSIDER/PASS verdict (uses Gemini Vision when configured).",
    requiredScope: "read",
    inputSchema: {
      type: "object",
      properties: {
        lotNumber: { type: "string", description: "Numeric Copart lot number (6-12 digits)." },
        bid: { type: "number", description: "Optional target bid override in USD." },
        shipping: { type: "number", description: "Optional transport cost in USD." },
        targetMarginPct: { type: "number", description: "Target profit margin % (default 25)." },
      },
      required: ["lotNumber"],
    },
  },
];

export function listMcpToolsPublic() {
  return MCP_TOOLS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
}

export function findMcpTool(name: string): McpToolDef | undefined {
  return MCP_TOOLS.find((t) => t.name === name);
}
