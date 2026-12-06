# syntax=docker/dockerfile:1

# Self-hosted Edge Functions image for Headquarters (api-v1 + background cron workers).
#
# Works both:
# - Standalone on Docker Compose / Railway / Coolify / Dokploy (runs the bundled
#   `/home/deno/functions/main` router on port 9000), and
# - Inside a self-hosted Supabase stack such as Tramline (which may mount its own
#   router or override the start command — keep `VERIFY_JWT=false` since each
#   Headquarters function validates its own JWT, API key, or cron secret).
FROM supabase/edge-runtime:v1.79.2@sha256:24e7dcf98a5da18ee8bbb2f7ed9de8852bdc482a276d07a4a28312fc12b91deb

COPY supabase/functions /home/deno/functions
COPY docker/edge-runtime/main /home/deno/functions/main

EXPOSE 9000

CMD ["start", "--main-service", "/home/deno/functions/main"]
