import { prisma } from "@/lib/db";
import { isValidLotNumber } from "@/lib/lot-query";
import { archiveLotImagesToR2, isR2Configured } from "@/lib/storage-r2";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

/**
 * POST /api/v1/lots/[lotNumber]/archive-images
 * Downloads and permanently archives a lot's Copart photos into Cloudflare R2 / S3
 * and saves the CDN URLs under `extra.archived_images`.
 */
export function POST(
  req: Request,
  ctx: { params: Promise<{ lotNumber: string }> }
) {
  return withApiV1(req, { scope: "jobs" }, async () => {
    const { lotNumber } = await ctx.params;
    if (!isValidLotNumber(lotNumber)) {
      throw new ApiV1Error(
        400,
        "INVALID_LOT_NUMBER",
        "lotNumber must be 6-12 digits."
      );
    }

    if (!isR2Configured()) {
      throw new ApiV1Error(
        503,
        "R2_NOT_CONFIGURED",
        "Cloudflare R2 / S3 storage is not configured. Set R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and optional R2_PUBLIC_URL."
      );
    }

    const lot = await prisma.lot.findUnique({ where: { lotNumber } });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} not found.`);
    }

    const extra =
      lot.extra && typeof lot.extra === "object" && !Array.isArray(lot.extra)
        ? (lot.extra as Record<string, unknown>)
        : {};
    const hires = Array.isArray(extra.image_hires)
      ? extra.image_hires.filter((u): u is string => typeof u === "string")
      : [];
    const base = Array.isArray(lot.images)
      ? lot.images.filter((u): u is string => typeof u === "string")
      : [];
    const sourceUrls = hires.length > 0 ? hires : base;

    if (!sourceUrls.length) {
      throw new ApiV1Error(
        400,
        "NO_IMAGES",
        `Lot ${lotNumber} has no image URLs to archive.`
      );
    }

    const result = await archiveLotImagesToR2(lotNumber, sourceUrls);

    if (result.archivedUrls.length > 0) {
      await prisma.lot.update({
        where: { lotNumber },
        data: {
          extra: {
            ...extra,
            archived_images: result.archivedUrls,
            archived_at: new Date().toISOString(),
          },
        },
      });
    }

    return {
      data: {
        lotNumber,
        sourceCount: sourceUrls.length,
        uploadedCount: result.uploadedCount,
        archivedUrls: result.archivedUrls,
        failed: result.failed,
      },
    };
  });
}
