import { NextResponse } from "next/server";
import { buildOpenApiSpec } from "@/lib/openapi";
import { corsHeaders, corsPreflight } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  const origin = new URL(req.url).origin;
  return NextResponse.json(buildOpenApiSpec(origin), {
    headers: {
      ...corsHeaders(),
      "cache-control": "public, max-age=60",
    },
  });
}
