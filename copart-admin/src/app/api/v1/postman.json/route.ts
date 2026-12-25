import { NextResponse } from "next/server";
import { buildPostmanCollection } from "@/lib/openapi";
import { corsHeaders, corsPreflight } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  const origin = new URL(req.url).origin;
  const col = buildPostmanCollection(origin);
  return NextResponse.json(col, {
    headers: {
      ...corsHeaders(),
      "content-disposition": 'attachment; filename="copart-api.postman_collection.json"',
      "cache-control": "public, max-age=60",
    },
  });
}
