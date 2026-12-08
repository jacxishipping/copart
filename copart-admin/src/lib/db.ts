import "server-only";
import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

// Reuse the client across hot reloads and serverless invocations.
if (!globalForPrisma.prisma) globalForPrisma.prisma = prisma;

/** Guard for routes that must not run on an ephemeral/serverless host. */
export function workerReachable(): boolean {
  return Boolean(process.env.WORKER_URL);
}
