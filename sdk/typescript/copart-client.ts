/**
 * Zero-dependency TypeScript / JavaScript client for the Copart REST API (/api/v1).
 *
 * Usage:
 *   const client = new CopartApiClient({
 *     baseUrl: "https://copart-api-fpr3.onrender.com",
 *     apiKey: process.env.COPART_API_KEY!,
 *   });
 *   const { data: lots, meta } = await client.searchLots({ make: "TOYOTA", perPage: 25 });
 *   const { data: estimate } = await client.estimateLot("77057916", { shipping: 650 });
 */

import type {
  ApiEnvelope,
  ArchiveImagesData,
  CostEstimate,
  DealLot,
  HealthData,
  LotDetail,
  LotSummary,
  MarketCompsData,
  SaleSummary,
  SearchLotsQuery,
  StreamLotsRequest,
  VinDecodeData,
  YardSummary,
} from "./schema";

export type * from "./schema";

export type CopartClientConfig = {
  baseUrl: string;
  apiKey: string;
};

export class CopartApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export class CopartApiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(cfg: CopartClientConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    this.apiKey = cfg.apiKey;
  }

  private async request<T>(
    method: string,
    path: string,
    opts?: { query?: Record<string, string | number | boolean | undefined>; body?: unknown }
  ): Promise<ApiEnvelope<T>> {
    const u = new URL(`${this.baseUrl}${path}`);
    if (opts?.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
      }
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (opts?.body !== undefined) headers["Content-Type"] = "application/json";

    const res = await fetch(u.toString(), {
      method,
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = (await res.json()) as ApiEnvelope<T> & {
      error?: { code?: string; message?: string };
    };
    if (!res.ok) {
      throw new CopartApiError(
        res.status,
        json.error?.code ?? "HTTP_ERROR",
        json.error?.message ?? `HTTP ${res.status}`,
        json.requestId
      );
    }
    return json;
  }

  health() {
    return this.request<HealthData>("GET", "/api/v1/health");
  }

  searchLots(query?: SearchLotsQuery) {
    return this.request<LotSummary[]>("GET", "/api/v1/lots", {
      query: query as Record<string, string | number | boolean | undefined>,
    });
  }

  batchLots(lotNumbers: string[], fields: "summary" | "full" = "summary") {
    return this.request<LotSummary[]>("POST", "/api/v1/lots/batch", {
      body: { lotNumbers, fields },
    });
  }

  getLot(lotNumber: string) {
    return this.request<LotDetail>("GET", `/api/v1/lots/${encodeURIComponent(lotNumber)}`);
  }

  estimateLot(lotNumber: string, query?: { bid?: number; shipping?: number; targetMarginPct?: number }) {
    return this.request<{ lot: Record<string, unknown>; estimate: CostEstimate }>(
      "GET",
      `/api/v1/lots/${encodeURIComponent(lotNumber)}/estimate`,
      { query }
    );
  }

  archiveLotImages(lotNumber: string) {
    return this.request<ArchiveImagesData>(
      "POST",
      `/api/v1/lots/${encodeURIComponent(lotNumber)}/archive-images`
    );
  }

  refreshLot(lotNumber: string) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/api/v1/lots/${encodeURIComponent(lotNumber)}/refresh`
    );
  }

  lookupVin(vin: string, fields: "summary" | "full" = "summary") {
    return this.request<LotSummary[]>(
      "GET",
      `/api/v1/vin/${encodeURIComponent(vin)}`,
      { query: { fields } }
    );
  }

  decodeVin(vin: string, refresh = false) {
    return this.request<VinDecodeData>(
      "GET",
      `/api/v1/vin/${encodeURIComponent(vin)}/decode`,
      { query: refresh ? { refresh: "1" } : undefined }
    );
  }

  findDeals(query?: {
    minDiscountPct?: number;
    minRetail?: number;
    maxBid?: number;
    make?: string;
    state?: string;
    page?: number;
    perPage?: number;
  }) {
    return this.request<DealLot[]>("GET", "/api/v1/deals", { query });
  }

  marketComps(query: { make: string; model: string; year?: number; damage?: string }) {
    return this.request<MarketCompsData>("GET", "/api/v1/market/comps", { query });
  }

  listSales(query?: Record<string, string | number | undefined>) {
    return this.request<SaleSummary[]>("GET", "/api/v1/sales", { query });
  }

  listYards(query?: { state?: string; q?: string }) {
    return this.request<YardSummary[]>("GET", "/api/v1/yards", { query });
  }

  triggerJob(body: {
    job: "catalog" | "incremental" | "enrich" | "refresh";
    yards?: string[];
    states?: string[];
    maxYards?: number;
    maxLots?: number;
    lotNumbers?: string[];
  }) {
    return this.request<Record<string, unknown>>("POST", "/api/v1/jobs", { body });
  }

  getJob(runId: string) {
    return this.request<Record<string, unknown>>("GET", `/api/v1/jobs/${encodeURIComponent(runId)}`);
  }

  async graphql<T = Record<string, unknown>>(
    query: string,
    variables?: Record<string, unknown>
  ): Promise<{ data?: T; errors?: Array<{ message: string; extensions?: Record<string, unknown> }> }> {
    const res = await fetch(`${this.baseUrl}/api/graphql`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    return res.json();
  }

  /**
   * High-throughput NDJSON streaming RPC (ConnectRPC-compatible) over up to 50,000 lots.
   */
  async *streamLots(filter: StreamLotsRequest = {}): AsyncGenerator<LotSummary> {
    const res = await fetch(`${this.baseUrl}/api/v1/rpc/copart.v1.CopartService/StreamLots`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(filter),
    });
    if (!res.ok || !res.body) {
      throw new CopartApiError(res.status, "STREAM_FAILED", `StreamLots failed with HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) yield JSON.parse(trimmed) as LotSummary;
      }
    }
    if (buffer.trim()) {
      yield JSON.parse(buffer.trim()) as LotSummary;
    }
  }
}
