/**
 * Zero-dependency AWS Signature Version 4 (AWS4-HMAC-SHA256) request signer
 * for Cloudflare R2 and S3-compatible object storage.
 * Pure TypeScript so Node 26 unit tests can verify signature determinism directly.
 */
import { createHash, createHmac } from "node:crypto";

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986Path(path: string): string {
  return path
    .split("/")
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join("/");
}

export type SignS3PutArgs = {
  endpoint: string;
  bucket: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  contentType: string;
  payloadHash: string;
  cacheControl?: string;
  now?: Date;
};

export function signS3PutRequest(args: SignS3PutArgs): {
  url: string;
  headers: Record<string, string>;
} {
  const region = args.region || "auto";
  const service = "s3";
  const now = args.now ?? new Date();

  const amzDate = now
    .toISOString()
    .replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);

  const base = args.endpoint.replace(/\/+$/, "");
  const cleanKey = args.key.replace(/^\/+/, "");
  const fullUrl = new URL(`${base}/${args.bucket}/${cleanKey}`);
  const canonicalUri = encodeRfc3986Path(fullUrl.pathname);

  const headersToSign: Record<string, string> = {
    host: fullUrl.host,
    "content-type": args.contentType,
    "x-amz-content-sha256": args.payloadHash,
    "x-amz-date": amzDate,
  };
  if (args.cacheControl) {
    headersToSign["cache-control"] = args.cacheControl;
  }

  const sortedKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${headersToSign[k].trim()}\n`)
    .join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    args.payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${args.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${args.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {
    "Content-Type": args.contentType,
    "x-amz-content-sha256": args.payloadHash,
    "x-amz-date": amzDate,
    Authorization: authorization,
  };
  if (args.cacheControl) {
    outHeaders["Cache-Control"] = args.cacheControl;
  }

  return {
    url: `${fullUrl.origin}${canonicalUri}`,
    headers: outHeaders,
  };
}
