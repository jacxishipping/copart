#!/usr/bin/env node
/**
 * Create or update an admin user.
 *
 *   node scripts/seed-admin.mjs admin@example.com 'a-long-password'
 *
 * Uses the same bcrypt cost (12) as the login path, so credentials created
 * here work identically through the web form.
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const email = (process.argv[2] ?? "").trim().toLowerCase();
const password = process.argv[3] ?? "";
const role = (process.argv[4] ?? "admin").trim();

if (!email || !password) {
  console.error("usage: node scripts/seed-admin.mjs <email> <password> [role]");
  process.exit(1);
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("invalid email");
  process.exit(1);
}
if (!["admin", "operator", "viewer"].includes(role)) {
  console.error("role must be admin|operator|viewer");
  process.exit(1);
}
if (password.length < 12) {
  console.error("password must be at least 12 characters");
  process.exit(1);
}

const passwordHash = await bcrypt.hash(password, 12);

const user = await prisma.user.upsert({
  where: { email },
  create: { email, passwordHash, role },
  update: { passwordHash, role },
  select: { id: true, email: true, role: true, createdAt: true },
});

console.log(`ready: ${user.email} (${user.role}) id=${user.id}`);
await prisma.$disconnect();
