# syntax=docker/dockerfile:1

# The Edge Functions, for the `functions` service of the Supabase stack on Tramline. That service
# brings its own router (and runs `edge-runtime start`); this image adds the functions, where the
# router looks for them. Every push to main then deploys them.
#
# On Tramline: functions service → Settings → Source → Connect a repository (this one), then
# Build → Builder: Dockerfile, Dockerfile path: functions.Dockerfile.
FROM supabase/edge-runtime:v1.79.2@sha256:24e7dcf98a5da18ee8bbb2f7ed9de8852bdc482a276d07a4a28312fc12b91deb

COPY supabase/functions /home/deno/functions
