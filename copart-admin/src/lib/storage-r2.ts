import "server-only";
import { sha256Hex, signS3PutRequest } from "./r2-sigv4";

export type R2Config = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl: string;
  region: string;
};

export function getR2Config(): R2Config | null {
  const endpoint = (process.env.R2_ENDPOINT ?? "").trim().replace(/\/+$/, "");
  const bucket = (process.env.R2_BUCKET ?? "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID ?? "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY ?? "").trim();
  const publicUrl = (process.env.R2_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const region = (process.env.R2_REGION ?? "auto").trim() || "auto";

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    publicUrl: publicUrl || `${endpoint}/${bucket}`,
    region,
  };
}

export function isR2Configured(): boolean {
  return getR2Config() !== null;
}

function extFromContentType(ct: string): string {
  const lower = ct.toLowerCase();
  if (lower.includes("png")) return "png";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("avif")) return "avif";
  if (lower.includes("gif")) return "gif";
  return "jpg";
}

function isAllowedImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".internal")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type ArchiveLotImagesResult = {
  archivedUrls: string[];
  uploadedCount: number;
  failed: Array<{ sourceUrl: string; reason: string }>;
};

const MAX_IMAGES = 25;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function archiveLotImagesToR2(
  lotNumber: string,
  imageUrls: string[]
): Promise<ArchiveLotImagesResult> {
  const cfg = getR2Config();
  if (!cfg) {
    throw new Error("R2 storage is not configured.");
  }

  const uniqueUrls = [...new Set(imageUrls.filter((u) => typeof u === "string" && u.trim()))]
    .slice(0, MAX_IMAGES);

  const archivedUrls: string[] = [];
  const failed: Array<{ sourceUrl: string; reason: string }> = [];
  let uploadedCount = 0;

  for (let i = 0; i < uniqueUrls.length; i++) {
    const sourceUrl = uniqueUrls[i];
    if (!isAllowedImageUrl(sourceUrl)) {
      failed.push({ sourceUrl, reason: "disallowed URL" });
      continue;
    }
    try {
      const resp = await fetch(sourceUrl, {
        signal: AbortSignal.timeout(12_000),
        headers: { "User-Agent": "Copart-API-Archiver/1.0" },
      });
      if (!resp.ok) {
        failed.push({ sourceUrl, reason: `HTTP ${resp.status}` });
        continue;
      }
      const contentType = (resp.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim();
      if (!contentType.toLowerCase().startsWith("image/")) {
        failed.push({ sourceUrl, reason: `non-image content-type (${contentType})` });
        continue;
      }
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) {
        failed.push({ sourceUrl, reason: `invalid image size (${buf.byteLength} bytes)` });
        continue;
      }

      const ext = extFromContentType(contentType);
      const key = `lots/${lotNumber}/${String(i + 1).padStart(2, "0")}.${ext}`;
      const payloadHash = sha256Hex(buf);
      const signed = signS3PutRequest({
        endpoint: cfg.endpoint,
        bucket: cfg.bucket,
        key,
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        region: cfg.region,
        contentType,
        payloadHash,
        cacheControl: "public, max-age=31536000, immutable",
      });

      const put = await fetch(signed.url, {
        method: "PUT",
        headers: signed.headers,
        body: buf,
        signal: AbortSignal.timeout(15_000),
      });
      if (!put.ok) {
        failed.push({ sourceUrl, reason: `R2 PUT HTTP ${put.status}` });
        continue;
      }
      archivedUrls.push(`${cfg.publicUrl}/${key}`);
      uploadedCount++;
    } catch (e) {
      failed.push({
        sourceUrl,
        reason: e instanceof Error ? e.message : "archive error",
      });
    }
  }

  return { archivedUrls, uploadedCount, failed };
}
