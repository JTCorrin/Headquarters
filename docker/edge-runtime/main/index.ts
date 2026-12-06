/**
 * Self-hosted Supabase Edge Runtime main router for Headquarters.
 *
 * Kept outside `supabase/functions/` so `supabase functions deploy` (Supabase Cloud)
 * does not deploy a function named `main`. Baked into `/home/deno/functions/main`
 * by `functions.Dockerfile` for standalone Docker / Railway / Coolify / Dokploy
 * deployments; platforms that mount their own router or override CMD replace it cleanly.
 *
 * Every Headquarters function validates its own auth (user JWT, org API key, or
 * cron shared secret — matching `verify_jwt = false` in `supabase/config.toml`),
 * so this router forwards requests directly to the target user worker.
 */

declare const EdgeRuntime: {
  userWorkers: {
    create(options: {
      servicePath: string
      memoryLimitMb?: number
      workerTimeoutMs?: number
      noModuleCache?: boolean
      importMapPath?: string
      forceCreate?: boolean
      envVars?: Array<[string, string]>
    }): Promise<{ fetch(req: Request): Promise<Response> }>
  }
}

const FUNCTIONS_ROOT = '/home/deno/functions'
const WORKER_MEMORY_LIMIT_MB = 256
const WORKER_TIMEOUT_MS = 120_000

const RESERVED_DIRS = new Set(['main', '_shared'])
const VALID_SLUG = /^[a-z0-9][a-z0-9_-]*$/i

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function extractServiceName(pathname: string): string | null {
  const stripped = pathname.startsWith('/functions/v1/')
    ? pathname.slice('/functions/v1/'.length)
    : pathname.replace(/^\/+/, '')
  const firstSegment = stripped.split('/')[0] ?? ''
  if (!firstSegment || RESERVED_DIRS.has(firstSegment) || !VALID_SLUG.test(firstSegment)) {
    return null
  }
  return firstSegment
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await Deno.stat(filePath)
    return true
  } catch {
    return false
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  const url = new URL(req.url)

  if (url.pathname === '/' || url.pathname === '/_internal/health') {
    return jsonResponse({ ok: true })
  }

  const serviceName = extractServiceName(url.pathname)
  if (!serviceName) {
    return jsonResponse({ error: 'Function not found' }, 404)
  }

  const servicePath = `${FUNCTIONS_ROOT}/${serviceName}`
  if (!(await pathExists(`${servicePath}/index.ts`))) {
    return jsonResponse({ error: `Function "${serviceName}" not found` }, 404)
  }

  const denoJsonPath = `${servicePath}/deno.json`
  const importMapPath = (await pathExists(denoJsonPath)) ? denoJsonPath : undefined

  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath,
      memoryLimitMb: WORKER_MEMORY_LIMIT_MB,
      workerTimeoutMs: WORKER_TIMEOUT_MS,
      noModuleCache: false,
      forceCreate: false,
      ...(importMapPath ? { importMapPath } : {}),
      envVars: Object.entries(Deno.env.toObject()),
    })
    return await worker.fetch(req)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[edge-main] Worker "${serviceName}" failed:`, message)
    return jsonResponse({ code: 'BOOT_ERROR', message: 'Function failed to start' }, 503)
  }
})
