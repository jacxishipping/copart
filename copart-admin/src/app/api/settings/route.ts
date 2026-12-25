import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, audit, HttpError } from "@/lib/auth";
import { JOB_DEFS, isJobName } from "@/lib/jobs";
import { validateDelayBounds } from "@/lib/proxy-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Only these keys may be written through the settings UI. */
const ALLOWED = new Set([
  "browserlessUrl",
  "proxyUrl",
  "proxyPool",
  "requestDelayMin",
  "requestDelayMax",
  "maxLotWorkers",
  "enrichWorkers",
  "enrichMaxLots",
  "imageDownload",
  "skipExistingLots",
]);

function coerce(key: string, v: unknown): unknown {
  if (["requestDelayMin", "requestDelayMax", "maxLotWorkers", "enrichWorkers", "enrichMaxLots"].includes(key)) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${key} must be a positive number`);
    return n;
  }
  if (key === "imageDownload" || key === "skipExistingLots") return Boolean(v);
  if (v === null || v === undefined) return "";
  if (typeof v !== "string") throw new HttpError(400, `${key} must be a string`);
  return v.trim();
}

export async function GET() {
  try {
    await requireRole("operator");
    const rows = await prisma.setting.findMany();
    const out: Record<string, unknown> = {};
    for (const r of rows) out[r.key] = r.value;
    return NextResponse.json({ settings: out });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function PUT(req: Request) {
  try {
    const p = await requireRole("admin");
    const body = await req.json().catch(() => ({}));
    const entries = Object.entries(body ?? {});
    if (entries.length === 0) {
      return NextResponse.json({ error: "No settings supplied" }, { status: 400 });
    }

    // Validate requestDelayMin <= requestDelayMax using incoming + stored values.
    const existingDelays = await prisma.setting.findMany({
      where: { key: { in: ["requestDelayMin", "requestDelayMax"] } },
    });
    const delayMap = new Map(existingDelays.map((r) => [r.key, r.value]));
    const effMin =
      body?.requestDelayMin !== undefined
        ? coerce("requestDelayMin", body.requestDelayMin)
        : delayMap.get("requestDelayMin");
    const effMax =
      body?.requestDelayMax !== undefined
        ? coerce("requestDelayMax", body.requestDelayMax)
        : delayMap.get("requestDelayMax");
    const delayCheck = validateDelayBounds(effMin, effMax);
    if (!delayCheck.ok) {
      return NextResponse.json({ error: delayCheck.error }, { status: 400 });
    }

    const updated: string[] = [];
    for (const [k, v] of entries) {
      if (!ALLOWED.has(k)) {
        return NextResponse.json({ error: `Unknown setting: ${k}` }, { status: 400 });
      }
      const value = coerce(k, v);
      await prisma.setting.upsert({
        where: { key: k },
        create: { key: k, value: value as never },
        update: { value: value as never },
      });
      updated.push(k);
    }
    await audit(p, "settings.update", undefined, { keys: updated });
    return NextResponse.json({ ok: true, updated });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

/** Toggle a job's schedule (enabled + cron). */
export async function POST(req: Request) {
  try {
    const p = await requireRole("admin");
    const body = await req.json().catch(() => ({}));
    const name = String(body?.job ?? "");
    if (!isJobName(name)) {
      return NextResponse.json({ error: "Unknown job" }, { status: 400 });
    }
    const cron = body?.cron === null ? null : String(body?.cron ?? "").trim();
    if (cron !== null && cron !== "") {
      const parts = cron.split(/\s+/);
      if (parts.length !== 5) {
        return NextResponse.json(
          { error: "Cron must have 5 fields (min hour dom mon dow)." },
          { status: 400 }
        );
      }
    }
    const job = await prisma.job.upsert({
      where: { name },
      create: {
        name,
        cron: cron || null,
        enabled: Boolean(body?.enabled),
      },
      update: { cron: cron || null, enabled: Boolean(body?.enabled) },
    });
    await audit(p, "job.schedule", name, { cron: job.cron, enabled: job.enabled });
    return NextResponse.json({ job, label: JOB_DEFS[name].label });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
