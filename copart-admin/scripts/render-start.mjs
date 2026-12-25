#!/usr/bin/env node
/**
 * Render web service entrypoint.
 *
 * 1. Pushes the Prisma schema idempotently so tables and indexes exist even on
 *    free plans (where Render preDeployCommand is unavailable).
 * 2. If ADMIN_EMAIL and ADMIN_PASSWORD are provided in the environment, seeds
 *    or updates that admin user idempotently.
 * 3. Starts Next.js bound to 0.0.0.0:$PORT and forwards termination signals.
 */
import { spawn, spawnSync } from "node:child_process";

const port = process.env.PORT || "10000";

function runStep(cmd, args, label) {
  console.log(`[render-start] ${label}...`);
  const res = spawnSync(cmd, args, { stdio: "inherit", env: process.env });
  if (res.error) {
    console.error(`[render-start] ${label} spawn error:`, res.error.message);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`[render-start] ${label} exited with code ${res.status}`);
    process.exit(res.status ?? 1);
  }
}

runStep("npx", ["prisma", "db", "push", "--skip-generate"], "prisma db push");
runStep(process.execPath, ["scripts/ensure-indexes.mjs"], "ensure pg_trgm search indexes");

const adminEmail = (process.env.ADMIN_EMAIL ?? "").trim();
const adminPassword = process.env.ADMIN_PASSWORD ?? "";
if (adminEmail && adminPassword) {
  runStep(
    process.execPath,
    ["scripts/seed-admin.mjs", adminEmail, adminPassword, "admin"],
    "seed admin user"
  );
}

console.log(`[render-start] starting Next.js on 0.0.0.0:${port}...`);
const child = spawn(
  "npx",
  ["next", "start", "-H", "0.0.0.0", "-p", port],
  { stdio: "inherit", env: process.env }
);

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    child.kill(sig);
  });
}

child.on("close", (code) => {
  process.exit(code ?? 0);
});
