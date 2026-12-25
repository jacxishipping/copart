/**
 * Shared zero-dependency Cloudflare R2 / S3 image archiver (plain ESM).
 * Used by the Docker worker (`worker/index.mjs`) for automatic photo archiving
 * when lots sell or match alerts, using identical SigV4 signing as Next.js.
 */
import { createHash, createHmac } from "node:crypto";

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986Path(p) {
  return p
    .split("/")
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join("/");
}

export function getR2Config() {
  const endpoint = (process.env.R2_ENDPOINT ?? "").trim().replace(/\/+$/, "");
  const bucket = (process.env.R2_BUCKET ?? "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID ?? "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY ?? "").trim();
  const publicUrl = (process.env.R2_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const region = (process.env.R2_REGION ?? "auto").trim() || "auto";
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    publicUrl: publicUrl || `${endpoint}/${bucket}`,
    region,
  };
}

function signPut({ endpoint, bucket, key, accessKeyId, secretAccessKey, region, contentType, payloadHash }) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const fullUrl = new URL(`${endpoint}/${bucket}/${key.replace(/^\/+/, "")}`);
  const canonicalUri = encodeRfc3986Path(fullUrl.pathname);
  const cacheControl = "public, max-age=31536000, immutable";
  const hdrs = {
    "cache-control": cacheControl,
    "content-type": contentType,
    host: fullUrl.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const keys = Object.keys(hdrs).sort();
  const canonicalHeaders = keys.map((k) => `${k}:${hdrs[k]}\n`).join("");
  const signedHeaders = keys.join(";");
  const canonicalRequest = ["PUT", canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const kSigning = hmacSha256(
    hmacSha256(hmacSha256(hmacSha256(`AWS4${secretAccessKey}`, dateStamp), region), "s3"),
    "aws4_request"
  );
  const sig = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  return {
    url: `${fullUrl.origin}${canonicalUri}`,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`,
    },
  };
}

function extFromCt(ct) {
  const l = ct.toLowerCase();
  if (l.includes("png")) return "png";
  if (l.includes("webp")) return "webp";
  return "jpg";
}

/**
 * Archive up to `maxImages` photos for a lot into Cloudflare R2 and persist
 * `extra.archived_images` in Postgres. Skips lots already archived.
 */
export async function archiveLotIfNeeded(prisma, lotNumber, maxImages = 12) {
  const cfg = getR2Config();
  if (!cfg) return { skipped: true, reason: "r2_not_configured" };
  const lot = await prisma.lot.findUnique({
    where: { lotNumber },
    select: { lotNumber: true, images: true, extra: true },
  });
  if (!lot) return { skipped: true, reason: "not_found" };
  const extra = lot.extra && typeof lot.extra === "object" && !Array.isArray(lot.extra) ? lot.extra : {};
  if (Array.isArray(extra.archived_images) && extra.archived_images.length > 0) {
    return { skipped: true, reason: "already_archived", archivedUrls: extra.archived_images };
  }
  const hires = Array.isArray(extra.image_hires) ? extra.image_hires.filter((u) => typeof u === "string") : [];
  const base = Array.isArray(lot.images) ? lot.images.filter((u) => typeof u === "string") : [];
  const urls = [...new Set((hires.length ? hires : base).filter((u) => /^https?:\/\//i.test(u)))].slice(0, maxImages);
  if (!urls.length) return { skipped: true, reason: "no_images" };

  const archivedUrls = [];
  for (let i = 0; i < urls.length; i++) {
    try {
      const resp = await fetch(urls[i], {
        signal: AbortSignal.timeout(10_000),
        headers: { "User-Agent": "Copart-API-Archiver/1.0" },
      });
      if (!resp.ok) continue;
      const ct = (resp.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim();
      if (!ct.toLowerCase().startsWith("image/")) continue;
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (!buf.byteLength || buf.byteLength > 10 * 1024 * 1024) continue;
      const key = `lots/${lotNumber}/${String(i + 1).padStart(2, "0")}.${extFromCt(ct)}`;
      const signed = signPut({
        ...cfg,
        key,
        contentType: ct,
        payloadHash: sha256Hex(buf),
      });
      const put = await fetch(signed.url, {
        method: "PUT",
        headers: signed.headers,
        body: buf,
        signal: AbortSignal.timeout(12_000),
      });
      if (put.ok) archivedUrls.push(`${cfg.publicUrl}/${key}`);
    } catch {
      /* continue with remaining images */
    }
  }

  if (archivedUrls.length > 0) {
    await prisma.lot.update({
      where: { lotNumber },
      data: {
        extra: {
          ...extra,
          archived_images: archivedUrls,
          archived_at: new Date().toISOString(),
        },
      },
    });
  }
  return { skipped: false, uploadedCount: archivedUrls.length, archivedUrls };
}
