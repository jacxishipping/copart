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

# Derive Caddy's site address if the operator left it blank: a real hostname
# gets automatic Let's Encrypt TLS, but a bare IP cannot, so it must be served
# over plain HTTP or Caddy would retry ACME and never come up.
if ! grep -qE '^SITE_ADDR="?[^"]' "$ADMIN/.env"; then
  domain=$(grep -E '^APP_DOMAIN=' "$ADMIN/.env" | cut -d= -f2- | tr -d '"' | tr -d "'")
  case "$domain" in
    *[!0-9.]*|'') addr="$domain" ;;      # hostname, or empty (validated later)
    # Bare IP: no TLS possible, and binding to :80 accepts any Host header so
    # health checks and direct IP access both work.
    *)            addr=":80" ;;
  esac
  sed -i "s|^SITE_ADDR=.*|SITE_ADDR=\"$addr\"|" "$ADMIN/.env"
  echo "derived SITE_ADDR=$addr from APP_DOMAIN=$domain"

  # Plain HTTP cannot carry a Secure cookie; without this, login appears to
  # succeed but no session is stored and every page bounces back to /login.
  if [ "$addr" = ":80" ] && ! grep -qE '^COOKIE_SECURE=' "$ADMIN/.env"; then
    echo 'COOKIE_SECURE="false"' >> "$ADMIN/.env"
    echo "set COOKIE_SECURE=false (plain HTTP)"
  fi
fi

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
scheme="https"
if grep -qE '^SITE_ADDR="?(:80|http://)' "$ADMIN/.env"; then scheme="http"; fi
echo "Panel: $scheme://$(grep -E '^APP_DOMAIN=' "$ADMIN/.env" | cut -d= -f2 | tr -d '"')"
