# Multi-stage build: the panel image stays small, and the worker reuses the
# same Python environment so one compose file can run both processes.

# ---------- python deps ----------
FROM python:3.12-slim AS pybase
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg unzip \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/scraper
COPY scraper/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt \
    && pip install --no-cache-dir playwright \
    && python -m playwright install --with-deps chromium

# ---------- node deps ----------
FROM node:22-slim AS nodebase
WORKDIR /app/admin
COPY admin/package.json admin/package-lock.json* ./
RUN npm ci || npm install

# ---------- build ----------
FROM nodebase AS build
COPY admin/prisma ./prisma
RUN npx prisma generate
COPY admin ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---------- runtime: panel ----------
FROM node:22-slim AS panel
WORKDIR /app/admin
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=nodebase /app/admin/node_modules ./node_modules
# node_modules comes from nodebase, which runs BEFORE `prisma generate`.
# Overlay the generated client so the panel can actually construct a
# PrismaClient at runtime (import/seed scripts and server code).
COPY --from=build /app/admin/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/admin/node_modules/@prisma ./node_modules/@prisma
COPY --from=build /app/admin/.next ./.next
# public/ is optional in this project; make the copy tolerant of its absence.
RUN mkdir -p ./public
COPY --from=build /app/admin/public/ ./public/
COPY --from=build /app/admin/prisma ./prisma
COPY --from=build /app/admin/package.json ./package.json
COPY --from=build /app/admin/next.config.mjs ./next.config.mjs
# Operations scripts (import-sqlite, seed-admin) are run inside this image
# by deploy.sh via `docker compose run --rm panel ...`.
COPY --from=build /app/admin/scripts ./scripts
EXPOSE 3000
CMD ["npx", "next", "start", "-p", "3000"]

# ---------- runtime: worker ----------
FROM python:3.12-slim AS worker
ENV PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Use the same Node major as the panel/build stages. Debian's apt node is v20
# while node_modules (incl. better-sqlite3's native binding) is built against
# node:22, which fails at runtime with ERR_DLOPEN_FAILED.
COPY --from=nodebase /usr/local/bin/node /usr/local/bin/node
COPY --from=nodebase /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && node -v
WORKDIR /app
COPY --from=pybase /usr/local/lib/python3.12/site-packages /usr/local/lib/python3.12/site-packages
COPY --from=pybase /usr/local/bin /usr/local/bin
COPY scraper ./scraper
COPY admin/worker ./admin/worker
COPY admin/prisma ./admin/prisma
# shared/ holds the query and alert logic the worker and the panel both use.
# It is plain ESM with no build step because this image has no TypeScript
# loader and does not copy src/.
COPY admin/shared ./admin/shared
# The worker runs the importer after each scrape to push the scraper's SQLite
# catalog into Postgres; without these the sync step cannot execute.
COPY admin/scripts ./admin/scripts
WORKDIR /app/admin
COPY --from=nodebase /app/admin/node_modules ./node_modules
COPY admin/package.json ./package.json
COPY --from=build /app/admin/node_modules/.prisma ./node_modules/.prisma
# The worker imports @prisma/client at runtime; the generated client lives
# beside it in node_modules.
COPY --from=build /app/admin/node_modules/@prisma ./node_modules/@prisma
ENV SCRAPER_DIR=/app/scraper
CMD ["node", "worker/index.mjs"]
