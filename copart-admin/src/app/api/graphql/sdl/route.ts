import { typeDefs } from "@/lib/graphql/type-defs";
import { corsHeaders, corsPreflight } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET() {
  return new Response(typeDefs.trim() + "\n", {
    status: 200,
    headers: {
      ...corsHeaders(),
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": 'inline; filename="copart.graphql"',
      "cache-control": "public, max-age=60",
    },
  });
}
