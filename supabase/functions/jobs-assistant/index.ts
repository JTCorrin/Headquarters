/**
 * Edge cron entry for due scheduled AI Assistant jobs.
 * Invoke every minute via pg_cron (`assistant-jobs-every-minute`) or external scheduler
 * with verify_jwt=false + `x-assistant-jobs-cron-secret`.
 */
import { createClient } from '@supabase/supabase-js'
import type { Database } from '../_shared/database.ts'
import { authorizeCronRequest } from '../_shared/cron-auth.ts'
import {
  type AssistantJobExecutionResult,
  type ClaimedAssistantJob,
  executeClaimedAssistantJob,
} from '../_shared/assistant-job-runner.ts'

const MAX_WALL_CLOCK_MS = 90_000
const CLAIM_BATCH_LIMIT = 5

Deno.serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }), {
      status: 405,
    })
  }

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) {
    return new Response(JSON.stringify({ error: 'SERVICE_UNAVAILABLE' }), {
      status: 500,
    })
  }

  const service = createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const auth = authorizeCronRequest(req, {
    envSecret: Deno.env.get('ASSISTANT_JOBS_CRON_SECRET'),
    headerName: 'x-assistant-jobs-cron-secret',
    serviceRoleKey: key,
    missingConfigLog:
      'ASSISTANT_JOBS_CRON_SECRET and SUPABASE_SERVICE_ROLE_KEY are unset; refusing to run',
  })
  if (!auth.ok) {
    // Hosted pg_cron sends the vault secret; accept when RPC confirms it.
    const supplied = req.headers.get('x-assistant-jobs-cron-secret')?.trim() ?? ''
    let vaultOk = false
    if (supplied) {
      const { data, error: verifyError } = await service.rpc(
        'verify_assistant_jobs_cron_secret',
        { p_supplied: supplied },
      )
      if (verifyError) {
        console.error('verify_assistant_jobs_cron_secret failed', {
          code: verifyError.code,
        })
      } else {
        vaultOk = data === true
      }
    }
    if (!vaultOk) {
      return new Response(JSON.stringify({ error: auth.error }), {
        status: auth.status,
      })
    }
  }

  const holder = `cron-${crypto.randomUUID()}`
  const { data: claimedRaw, error: claimError } = await service.rpc(
    'claim_due_assistant_jobs',
    {
      p_limit: CLAIM_BATCH_LIMIT,
      p_claimed_by: holder,
      p_lease_seconds: 180,
    },
  )

  if (claimError) {
    console.error('claim_due_assistant_jobs failed', {
      code: claimError.code,
      message: claimError.message,
    })
    return new Response(JSON.stringify({ error: 'CLAIM_FAILED' }), {
      status: 500,
    })
  }

  const claims = (Array.isArray(claimedRaw) ? claimedRaw : []) as unknown as ClaimedAssistantJob[]
  const results: AssistantJobExecutionResult[] = []
  const startedAt = Date.now()

  for (const claim of claims) {
    if (Date.now() - startedAt > MAX_WALL_CLOCK_MS) {
      break
    }
    const outcome = await executeClaimedAssistantJob(service, claim)
    results.push(outcome)
  }

  const completed = results.filter((r) => r.status === 'completed').length
  const failed = results.filter((r) => r.status === 'failed').length
  const skipped = results.filter((r) => r.status === 'skipped').length

  return new Response(
    JSON.stringify({
      data: {
        claimed: claims.length,
        processed: results.length,
        completed,
        failed,
        skipped,
        results,
      },
    }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  )
})
