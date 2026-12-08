#!/usr/bin/env bash
# One-shot deploy for a single VPS.
#
# Run from the directory that holds BOTH `admin/` and `scraper/`:
#
#   ./admin/scripts/deploy.sh
#
# Assumes .env is filled in (see .env.production.example) and that
# seed/copart.db exists for the first import.
set -euo pipefail

cd "$(dirname "$0")/../.."          # repo root (parent of admin/)
ADMIN=admin

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

[ -f "$ADMIN/.env" ] || { echo "missing $ADMIN/.env (copy .env.production.example)"; exit 1; }

if grep -qE '^(POSTGRES_PASSWORD|AUTH_SECRET|BROWSERLESS_TOKEN)=""' "$ADMIN/.env"; then
  echo "one of POSTGRES_PASSWORD / AUTH_SECRET / BROWSERLESS_TOKEN is still empty in $ADMIN/.env"
  exit 1
fi

compose() { docker compose --project-directory "$ADMIN" -f "$ADMIN/docker-compose.yml" "$@"; }

say "building images"
compose build

say "starting database and browserless"
compose up -d db browserless

say "waiting for postgres"
until compose exec -T db pg_isready -U copart -d copart >/dev/null 2>&1; do sleep 2; done

say "applying schema"
compose run --rm panel npx prisma db push

if [ -f "$ADMIN/seed/copart.db" ] && [ "${SKIP_IMPORT:-0}" != "1" ]; then
  say "importing catalog from seed/copart.db (about 9 min for 462k lots)"
  compose run --rm panel node scripts/import-sqlite.mjs /seed/copart.db
else
  say "no seed/copart.db (or SKIP_IMPORT=1) - skipping import"
fi

if [ -n "${ADMIN_EMAIL:-}" ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
  say "seeding admin user $ADMIN_EMAIL"
  compose run --rm panel node scripts/seed-admin.mjs "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
else
  say "set ADMIN_EMAIL and ADMIN_PASSWORD to seed a user, e.g."
  echo "  ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='...' ./admin/scripts/deploy.sh"
fi

say "starting the full stack"
compose up -d

say "status"
compose ps
echo
echo "Panel: https://$(grep -E '^APP_DOMAIN=' "$ADMIN/.env" | cut -d= -f2 | tr -d '"')"
