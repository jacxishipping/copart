import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Allowlist of sortable columns — never interpolate user input into SQL. */
const SORTABLE = new Set([
  "auctionDate",
  "currentBid",
  "retailValue",
  "odometer",
  "year",
  "make",
  "model",
  "damage",
  "yardState",
  "scrapedAt",
  "lotNumber",
]);

const PAGE_MAX = 200;

function n(v: string | null, def: number): number {
  const x = Number(v);
  return Number.isFinite(x) ? x : def;
}

export async function GET(req: Request) {
  try {
    await requireRole("viewer");
    const u = new URL(req.url);
    const q = u.searchParams;

    const page = Math.max(1, n(q.get("page"), 1));
    const perPage = Math.min(PAGE_MAX, Math.max(1, n(q.get("perPage"), 50)));
    const sortRaw = q.get("sort") ?? "scrapedAt";
    const sort = SORTABLE.has(sortRaw) ? sortRaw : "scrapedAt";
    const dir = q.get("dir") === "asc" ? "asc" : "desc";

    const where: Record<string, unknown> = {};
    const search = (q.get("q") ?? "").trim();
    if (search) {
      where.OR = [
        { lotNumber: { contains: search, mode: "insensitive" } },
        { vin: { contains: search, mode: "insensitive" } },
        { make: { contains: search, mode: "insensitive" } },
        { model: { contains: search, mode: "insensitive" } },
        { trim: { contains: search, mode: "insensitive" } },
        { lotDescription: { contains: search, mode: "insensitive" } },
      ];
    }

    const make = q.get("make");
    if (make) where.make = { equals: make, mode: "insensitive" };

    const state = q.get("state");
    if (state) where.yardState = { equals: state, mode: "insensitive" };

    const damage = q.get("damage");
    if (damage) where.damage = { equals: damage, mode: "insensitive" };

    if (q.get("enriched") === "1") where.detailEnriched = 1;

    const [total, rows] = await Promise.all([
      prisma.lot.count({ where }),
      prisma.lot.findMany({
        where,
        orderBy: { [sort]: dir },
        skip: (page - 1) * perPage,
        take: perPage,
        select: {
          lotNumber: true,
          year: true,
          make: true,
          model: true,
          trim: true,
          damage: true,
          odometer: true,
          currentBid: true,
          retailValue: true,
          minBid: true,
          auctionDate: true,
          yardName: true,
          yardState: true,
          titleState: true,
          imageCount: true,
          detailEnriched: true,
          vin: true,
          lotUrl: true,
        },
      }),
    ]);

    return NextResponse.json({
      total,
      page,
      perPage,
      pages: Math.max(1, Math.ceil(total / perPage)),
      sort,
      dir,
      rows,
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
