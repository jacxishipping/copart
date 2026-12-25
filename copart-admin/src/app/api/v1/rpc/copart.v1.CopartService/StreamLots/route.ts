import { prisma } from "@/lib/db";
import { buildLotWhere } from "@/lib/lot-query";
import {
  ApiV1Error,
  LOT_SUMMARY_SELECT,
  corsHeaders,
  corsPreflight,
  serializeLotDetail,
  serializeLotSummary,
  withApiV1,
} from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

const MAX_STREAM_LOTS = 50_000;
const BATCH_SIZE = 500;

/**
 * POST /api/v1/rpc/copart.v1.CopartService/StreamLots
 * ConnectRPC-compatible server-streaming endpoint emitting filtered lots as
 * newline-delimited JSON (application/x-ndjson) in keyset cursor batches of 500
 * (up to 50,000 lots per stream) without buffering the full result set in memory.
 */
export function POST(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ requestId }) => {
    let body: Record<string, unknown> = {};
    const raw = await req.text();
    if (raw.trim()) {
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new ApiV1Error(400, "INVALID_JSON", "Request body must be valid JSON.");
      }
    }

    const sp = new URLSearchParams();
    const mappings: Array<[string, string]> = [
      ["q", "q"],
      ["make", "make"],
      ["model", "model"],
      ["state", "state"],
      ["damage", "damage"],
      ["yearMin", "yearMin"],
      ["year_min", "yearMin"],
      ["yearMax", "yearMax"],
      ["year_max", "yearMax"],
      ["bidMin", "bidMin"],
      ["bid_min", "bidMin"],
      ["bidMax", "bidMax"],
      ["bid_max", "bidMax"],
    ];
    for (const [inKey, outKey] of mappings) {
      const val = body[inKey];
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        sp.set(outKey, String(val).trim());
      }
    }
    if (body.runsAndDrives === true || body.runs_and_drives === true) sp.set("runs", "1");
    if (body.hasKeys === true || body.has_keys === true) sp.set("hasKeys", "1");

    const limitRaw = Number(body.limit ?? 5000);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(MAX_STREAM_LOTS, Math.trunc(limitRaw)))
      : 5000;
    const full = body.fields === "full";
    const where = buildLotWhere(sp);
    const encoder = new TextEncoder();

    let cancelled = false;
    req.signal.addEventListener("abort", () => {
      cancelled = true;
    });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let emitted = 0;
        let cursorLot: string | null = null;
        try {
          while (!cancelled && emitted < limit) {
            const take = Math.min(BATCH_SIZE, limit - emitted);
            const rows: Array<Record<string, unknown> & { lotNumber: string }> = full
              ? ((await prisma.lot.findMany({
                  where,
                  orderBy: { lotNumber: "asc" },
                  take,
                  ...(cursorLot ? { cursor: { lotNumber: cursorLot }, skip: 1 } : {}),
                } as never)) as unknown as Array<Record<string, unknown> & { lotNumber: string }>)
              : ((await prisma.lot.findMany({
                  where,
                  orderBy: { lotNumber: "asc" },
                  take,
                  ...(cursorLot ? { cursor: { lotNumber: cursorLot }, skip: 1 } : {}),
                  select: LOT_SUMMARY_SELECT,
                } as never)) as unknown as Array<Record<string, unknown> & { lotNumber: string }>);

            if (rows.length === 0) break;

            const lines: string[] = [];
            for (const row of rows) {
              const serialized = full
                ? serializeLotDetail(row)
                : serializeLotSummary(row);
              lines.push(JSON.stringify(serialized));
            }
            controller.enqueue(encoder.encode(lines.join("\n") + "\n"));
            emitted += rows.length;
            cursorLot = rows[rows.length - 1].lotNumber;
            if (rows.length < take) break;
          }
        } catch (e) {
          if (!cancelled) {
            controller.enqueue(
              encoder.encode(
                JSON.stringify({
                  error: {
                    code: "STREAM_ERROR",
                    message: e instanceof Error ? e.message : "Stream interrupted",
                  },
                }) + "\n"
              )
            );
          }
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
      cancel() {
        cancelled = true;
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders(),
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
        "X-RPC-Service": "copart.v1.CopartService",
        "X-RPC-Method": "StreamLots",
        "X-Stream-Limit": String(limit),
      },
    });
  });
}
