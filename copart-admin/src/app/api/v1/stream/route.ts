import { prisma } from "@/lib/db";
import { EVENTS_CHANNEL, createRedisSubscriber } from "@/lib/redis";
import { corsHeaders, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * GET /api/v1/stream
 * Server-Sent Events (SSE) stream of real-time platform events
 * (job.queued, job.started, job.log, job.finished, catalog.synced, heartbeat).
 * Optional query: ?events=job.finished,catalog.synced
 */
export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url, requestId }) => {
    const filterRaw = (url.searchParams.get("events") ?? "").trim();
    const eventFilter = filterRaw
      ? new Set(
          filterRaw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        )
      : null;

    const encoder = new TextEncoder();
    const sub = createRedisSubscriber();
    const mode = sub ? "redis" : "poll";

    let closed = false;
    let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (sub) {
        sub.unsubscribe(EVENTS_CHANNEL).catch(() => {});
        sub.disconnect();
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };

        send(
          sseFrame("ready", {
            requestId,
            mode,
            events: eventFilter ? [...eventFilter] : ["*"],
            ts: new Date().toISOString(),
          })
        );

        if (sub) {
          sub.subscribe(EVENTS_CHANNEL).catch(() => {});
          sub.on("message", (_channel: string, raw: string) => {
            try {
              const parsed = JSON.parse(raw) as {
                type?: string;
                payload?: unknown;
                ts?: string;
              };
              const evType = parsed.type || "message";
              if (eventFilter && !eventFilter.has(evType)) return;
              send(
                sseFrame(evType, {
                  type: evType,
                  payload: parsed.payload ?? null,
                  ts: parsed.ts ?? new Date().toISOString(),
                })
              );
            } catch {
              /* ignore malformed pubsub frames */
            }
          });
        } else {
          // Fallback when REDIS_URL is unset: emit periodic worker/job snapshots.
          let lastRunSig = "";
          const poll = async () => {
            if (closed) return;
            try {
              const [hb, latestRun] = await Promise.all([
                prisma.workerHeartbeat.findUnique({ where: { id: "default" } }),
                prisma.jobRun.findFirst({
                  orderBy: { createdAt: "desc" },
                  select: {
                    id: true,
                    jobName: true,
                    status: true,
                    lotsWritten: true,
                    finishedAt: true,
                  },
                }),
              ]);
              const sig = latestRun
                ? `${latestRun.id}:${latestRun.status}:${latestRun.lotsWritten ?? 0}`
                : "";
              if (sig && sig !== lastRunSig) {
                lastRunSig = sig;
                const ev =
                  latestRun!.status === "running"
                    ? "job.started"
                    : latestRun!.status === "queued"
                      ? "job.queued"
                      : "job.finished";
                if (!eventFilter || eventFilter.has(ev)) {
                  send(
                    sseFrame(ev, {
                      type: ev,
                      payload: latestRun,
                      ts: new Date().toISOString(),
                    })
                  );
                }
              }
              if (!eventFilter || eventFilter.has("heartbeat")) {
                send(
                  sseFrame("heartbeat", {
                    type: "heartbeat",
                    payload: hb
                      ? {
                          online: Date.now() - hb.lastSeenAt.getTime() < 60_000,
                          status: hb.status,
                          currentJobName: hb.currentJobName,
                        }
                      : { online: false, status: "offline" },
                    ts: new Date().toISOString(),
                  })
                );
              }
            } catch {
              /* ignore transient db poll errors */
            }
          };
          pollTimer = setInterval(() => void poll(), 5000);
        }

        keepAliveTimer = setInterval(() => {
          send(`: ping ${new Date().toISOString()}\n\n`);
        }, 15_000);

        req.signal.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        });
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders(),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Stream-Mode": mode,
      },
    });
  });
}
