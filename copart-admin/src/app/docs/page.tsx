import { buildOpenApiSpec } from "@/lib/openapi";
import { getPrincipal } from "@/lib/auth";
import { DocsClient } from "./docs-client";

export const dynamic = "force-dynamic";

export default async function DocsPage() {
  const spec = buildOpenApiSpec("");
  const principal = await getPrincipal();
  return (
    <DocsClient
      spec={spec as never}
      signedInEmail={principal?.email ?? null}
    />
  );
}
