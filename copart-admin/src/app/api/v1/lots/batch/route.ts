import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  LOT_SUMMARY_SELECT,
  corsPreflight,
  serializeLotDetail,
  serializeLotSummary,
  withApiV1,
} from "@/lib/api-v1";
import { validateBatchLotNumbers } from "@/lib/v1-validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "read" }, async () => {
    const body = await req.json().catch(() => null);
    const parsed = validateBatchLotNumbers(body?.lotNumbers);
    if (!parsed.ok) {
      throw new ApiV1Error(400, "INVALID_LOT_NUMBERS", parsed.message);
    }

    const full = body?.fields === "full";
    const rows = full
      ? await prisma.lot.findMany({ where: { lotNumber: { in: parsed.lotNumbers } } })
      : await prisma.lot.findMany({
          where: { lotNumber: { in: parsed.lotNumbers } },
          select: LOT_SUMMARY_SELECT,
        });

    const byId = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      byId.set(r.lotNumber, r as unknown as Record<string, unknown>);
    }

    const ordered: Record<string, unknown>[] = [];
    const missing: string[] = [];
    for (const ln of parsed.lotNumbers) {
      const hit = byId.get(ln);
      if (hit) {
        ordered.push(full ? serializeLotDetail(hit) : serializeLotSummary(hit));
      } else {
        missing.push(ln);
      }
    }

    return {
      data: ordered,
      meta: {
        requested: parsed.lotNumbers.length,
        found: ordered.length,
        missing,
      },
    };
  });
}
