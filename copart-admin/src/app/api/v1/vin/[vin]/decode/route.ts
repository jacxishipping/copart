import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";
import { validateVinParam } from "@/lib/v1-validators";
import { decodeVinWithCache } from "@/lib/vin-decoder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(
  req: Request,
  ctx: { params: Promise<{ vin: string }> }
) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const { vin: rawVin } = await ctx.params;
    const parsed = validateVinParam(decodeURIComponent(rawVin));
    if (!parsed.ok) {
      throw new ApiV1Error(400, "INVALID_VIN", parsed.message);
    }
    const refresh = url.searchParams.get("refresh") === "1";
    const decoded = await decodeVinWithCache(parsed.vin, refresh);
    return {
      data: decoded,
      meta: {
        vin: parsed.vin,
        isFullVin: parsed.isExact,
        source: "NHTSA vPIC",
      },
    };
  });
}
