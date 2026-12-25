import { NextResponse } from "next/server";
import { HttpError, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { EVENTS_CHANNEL, createRedisSubscriber } from "@/lib/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * GET /api/jobs/[id]/stream
 * Streams live logs and status transitions for a single JobRun via SSE.
 * Uses Redis Pub/Sub for instant chunks when available, with a DB poll fallback.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await requireRole("viewer");
  } catch (e) {
    if (e instanceof HttpError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await ctx.params;
  const initial = await prisma.jobRun.findUnique({ where: { id } });
  if (!initial) {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }

  const encoder = new TextEncoder();
  const sub = createRedisSubscriber();
  let closed = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (pollTimer) clearInterval(pollTimer);
    if (pingTimer) clearInterval(pingTimer);
    if (sub) {
      sub.unsubscribe(EVENTS_CHANNEL).catch(() => {});
      sub.disconnect();
    }
  };

  const isTerminal = (status: string) =>
    status === "succeeded" || status === "failed" || status === "cancelled";

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (frame: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(frame));
        } catch {
          cleanup();
        }
      };

      const closeStream = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      send(sse("snapshot", initial));
      if (isTerminal(initial.status)) {
        closeStream();
        return;
      }

      if (sub) {
        sub.subscribe(EVENTS_CHANNEL).catch(() => {});
        sub.on("message", async (_ch: string, raw: string) => {
          if (closed) return;
          try {
            const msg = JSON.parse(raw) as {
              type?: string;
              payload?: Record<string, unknown>;
            };
            const p = msg.payload ?? {};
            if (p.runId !== id) return;
            if (msg.type === "job.log" && typeof p.chunk === "string") {
              send(sse("log", { chunk: p.chunk }));
            } else if (msg.type === "job.started" || msg.type === "job.finished") {
              const latest = await prisma.jobRun.findUnique({ where: { id } });
              if (latest) {
                send(sse("snapshot", latest));
                if (isTerminal(latest.status)) closeStream();
              }
            }
          } catch {
            /* ignore malformed event */
          }
        });
      }

      // DB reconciliation poll (faster when Redis is absent, slower safety net when Redis is active).
      let lastLogLen = (initial.log ?? "").length;
      let lastStatus = initial.status;
      pollTimer = setInterval(async () => {
        if (closed) return;
        try {
          const latest = await prisma.jobRun.findUnique({ where: { id } });
          if (!latest) return;
          const nextLogLen = (latest.log ?? "").length;
          if (latest.status !== lastStatus || nextLogLen !== lastLogLen) {
            lastStatus = latest.status;
            lastLogLen = nextLogLen;
            send(sse("snapshot", latest));
          }
          if (isTerminal(latest.status)) closeStream();
        } catch {
          /* ignore transient poll error */
        }
      }, sub ? 8000 : 2500);

      pingTimer = setInterval(() => {
        send(`: ping ${Date.now()}\n\n`);
      }, 15_000);

      req.signal.addEventListener("abort", closeStream);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
