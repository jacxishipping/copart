import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { buildOpenApiSpec } from "../src/lib/openapi.ts";

function walkRoutes(dir, baseDir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkRoutes(full, baseDir));
    } else if (name === "route.ts") {
      const rel = path.relative(baseDir, dir).replace(/\\/g, "/");
      if (rel === "openapi.json") continue;
      const openApiPath =
        "/api/v1/" +
        rel
          .split("/")
          .map((seg) =>
            seg.startsWith("[") && seg.endsWith("]") ? `{${seg.slice(1, -1)}}` : seg
          )
          .join("/");
      const src = readFileSync(full, "utf8");
      const methods = ["GET", "POST", "PATCH", "DELETE"].filter((m) =>
        new RegExp(`export\\s+(async\\s+)?function\\s+${m}\\b`).test(src)
      );
      out.push({ path: openApiPath, methods });
    }
  }
  return out;
}

test("buildOpenApiSpec produces OpenAPI 3.1.0 with security schemes and covers every /api/v1 route on disk", () => {
  const spec = buildOpenApiSpec("https://api.example.com");
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.components?.securitySchemes?.BearerAuth);
  assert.ok(spec.components?.securitySchemes?.ApiKeyAuth);

  const v1Root = path.resolve(import.meta.dirname, "../src/app/api/v1");
  const diskRoutes = walkRoutes(v1Root, v1Root);
  assert.ok(diskRoutes.length >= 25, `Expected at least 25 v1 routes, found ${diskRoutes.length}`);

  for (const r of diskRoutes) {
    const item = spec.paths?.[r.path];
    assert.ok(item, `Missing OpenAPI path entry for ${r.path}`);
    for (const m of r.methods) {
      assert.ok(
        item[m.toLowerCase()],
        `Missing OpenAPI method ${m} for ${r.path}`
      );
    }
  }
});
