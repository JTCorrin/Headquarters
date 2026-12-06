#!/bin/sh
# Pre-deploy hook for Railway, Tramline, Coolify, Dokploy, or CI.
#
# - If DATABASE_URL is set, pushes pending SQL migrations from supabase/migrations/.
# - If SUPABASE_PROJECT_REF and SUPABASE_ACCESS_TOKEN are also set (Supabase Cloud),
#   deploys all Edge Functions via the Supabase Management API (no Docker required).
set -eu

if [ -n "${DATABASE_URL:-}" ]; then
  echo "[pre-deploy] Applying Supabase database migrations..."
  supabase db push --db-url "$DATABASE_URL" --yes
else
  echo "[pre-deploy] DATABASE_URL is not set — skipping database migrations."
fi

if [ -n "${SUPABASE_PROJECT_REF:-}" ] && [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "[pre-deploy] Deploying Edge Functions to Supabase project ${SUPABASE_PROJECT_REF}..."
  supabase functions deploy --project-ref "$SUPABASE_PROJECT_REF" --use-api
fi
