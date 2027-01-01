import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../_shared/database.ts'
import {
  type ClaimedAssistantJob,
  executeClaimedAssistantJob,
} from '../_shared/assistant-job-runner.ts'
import {
  ApiError,
  etag,
  isStrictIsoTimestamp,
  jsonBody,
  jsonResponse,
  parseLimit,
  parseUuid,
  parseVersion,
} from './http.ts'

type DatabaseClient = SupabaseClient<Database>
type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

const JOB_SELECT =
  'id,org_id,owner_membership_id,created_at,updated_at,version,name,prompt,schedule_type,status,run_at,frequency,interval_count,weekdays,day_of_month,month_of_year,month_end_policy,local_run_time,timezone,start_on,anchor_on,end_on,max_occurrences,delivery_channel,thread_mode,assistant_thread_id,next_run_at,last_run_at,last_run_status,last_error_message,run_count,consecutive_failures,paused_at,completed_at,cancelled_at'

const RUN_SELECT =
  'id,org_id,job_id,occurrence_key,trigger,scheduled_for,started_at,completed_at,status,summary_preview,assistant_thread_id,assistant_message_id,tool_calls_used,blocked_tools,in_app_notified,email_sent,email_run_id,delivery_warning,error_code,error_message,created_at'

const VALID_FREQUENCIES = new Set(['hourly', 'daily', 'weekly', 'monthly', 'yearly'])
const VALID_DELIVERY_CHANNELS = new Set(['auto', 'in_app', 'email', 'both'])
const VALID_THREAD_MODES = new Set(['reuse_thread', 'new_thread'])
const VALID_MONTH_END_POLICIES = new Set(['clamp', 'last_day', 'skip'])
const VALID_JOB_STATUSES = new Set(['active', 'paused', 'completed', 'cancelled'])

function assertCanScheduleAssistantJobs(role: MembershipRole): void {
  if (role === 'readonly' || role === 'billing') {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Only owners, admins, and members can schedule AI assistant jobs',
    )
  }
}

function serviceRoleClient(): DatabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Service credentials are unavailable')
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function databaseError(
  error: { code?: string; message?: string },
  requestId: string,
): ApiError {
  if (error.message?.toLowerCase().includes('version conflict')) {
    return new ApiError(412, 'PRECONDITION_FAILED', error.message)
  }
  if (error.code === '42501') {
    return new ApiError(403, 'FORBIDDEN', error.message ?? 'This action is not permitted')
  }
  if (error.code === 'P0002') {
    return new ApiError(404, 'NOT_FOUND', error.message ?? 'Scheduled job not found')
  }
  if (error.code === '23505') {
    return new ApiError(409, 'CONFLICT', error.message ?? 'Scheduled job is already running')
  }
  if (error.code === '22023') {
    return new ApiError(422, 'VALIDATION_ERROR', error.message ?? 'Validation failed')
  }
  if (error.code === '23514' || error.code === '23503' || error.code === '22007') {
    return new ApiError(422, 'VALIDATION_ERROR', 'Invalid scheduled job parameters')
  }
  console.error('Assistant job DB error', { request_id: requestId, code: error.code })
  return new ApiError(500, 'INTERNAL_ERROR', 'Scheduled job operation failed')
}

function isDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function normalizeLocalTime(raw: string): string | null {
  const trimmed = raw.trim()
  if (/^\d{2}:\d{2}$/.test(trimmed)) return `${trimmed}:00`
  if (/^\d{2}:\d{2}:\d{2}$/.test(trimmed)) return trimmed
  return null
}

function validateWeekdays(raw: unknown): number[] | null {
  if (raw === null || raw === undefined) return null
  if (!Array.isArray(raw)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'weekdays must be an array of ISO weekdays (1–7)', {
      weekdays: 'Must be an array of integers 1 (Mon) through 7 (Sun)',
    })
  }
  const out: number[] = []
  const seen = new Set<number>()
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > 7) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'weekdays values must be integers 1–7', {
        weekdays: 'Values must be 1 (Mon) through 7 (Sun)',
      })
    }
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out.length > 0 ? out.sort((a, b) => a - b) : null
}

async function loadAgentEmailMeta(
  db: DatabaseClient,
  orgId: string,
): Promise<{ agent_email_active: boolean; agent_email_address: string | null }> {
  try {
    const { data } = await db.rpc('get_org_agent_email_account', { p_org_id: orgId })
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const rec = data as Record<string, unknown>
      if (rec.status === 'active' && rec.smtp_credentials_configured === true) {
        return {
          agent_email_active: true,
          agent_email_address: typeof rec.email_address === 'string' ? rec.email_address : null,
        }
      }
    }
  } catch {
    // Degrade cleanly if unavailable.
  }
  return { agent_email_active: false, agent_email_address: null }
}

function validateCreateJobBody(body: Record<string, unknown>): {
  name: string
  prompt: string
  schedule_type: 'once' | 'recurring'
  run_at: string | null
  frequency: string | null
  interval_count: number
  weekdays: number[] | null
  day_of_month: number | null
  month_of_year: number | null
  month_end_policy: string
  local_run_time: string
  timezone: string | null
  start_on: string | null
  end_on: string | null
  max_occurrences: number | null
  delivery_channel: string
  thread_mode: string | null
} {
  const fields: Record<string, string> = {}

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 160) fields.name = 'Must be 1–160 characters'

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt || prompt.length > 8000) fields.prompt = 'Must be 1–8000 characters'

  const scheduleType = typeof body.schedule_type === 'string' ? body.schedule_type.trim() : ''
  if (scheduleType !== 'once' && scheduleType !== 'recurring') {
    fields.schedule_type = 'Must be "once" or "recurring"'
  }

  let runAt: string | null = null
  if (body.run_at !== undefined && body.run_at !== null && body.run_at !== '') {
    if (typeof body.run_at !== 'string' || !isStrictIsoTimestamp(body.run_at.trim())) {
      fields.run_at =
        'Must be an ISO-8601 timestamp with timezone offset (e.g. 2026-12-31T09:00:00Z)'
    } else {
      runAt = body.run_at.trim()
    }
  } else if (scheduleType === 'once') {
    fields.run_at = 'Required for one-time jobs'
  }

  let frequency: string | null = null
  if (scheduleType === 'recurring') {
    const rawFreq = typeof body.frequency === 'string' ? body.frequency.trim() : ''
    if (!VALID_FREQUENCIES.has(rawFreq)) {
      fields.frequency = 'Must be hourly, daily, weekly, monthly, or yearly'
    } else {
      frequency = rawFreq
    }
  }

  let intervalCount = 1
  if (body.interval_count !== undefined && body.interval_count !== null) {
    if (
      typeof body.interval_count !== 'number' ||
      !Number.isInteger(body.interval_count) ||
      body.interval_count < 1 ||
      body.interval_count > 365
    ) {
      fields.interval_count = 'Must be an integer between 1 and 365'
    } else {
      intervalCount = body.interval_count
    }
  }

  let weekdays: number[] | null = null
  try {
    weekdays = validateWeekdays(body.weekdays)
  } catch (err) {
    fields.weekdays = err instanceof Error ? err.message : 'Invalid weekdays'
  }

  let dayOfMonth: number | null = null
  if (body.day_of_month !== undefined && body.day_of_month !== null) {
    if (
      typeof body.day_of_month !== 'number' ||
      !Number.isInteger(body.day_of_month) ||
      body.day_of_month < 1 ||
      body.day_of_month > 31
    ) {
      fields.day_of_month = 'Must be an integer between 1 and 31'
    } else {
      dayOfMonth = body.day_of_month
    }
  }

  let monthOfYear: number | null = null
  if (body.month_of_year !== undefined && body.month_of_year !== null) {
    if (
      typeof body.month_of_year !== 'number' ||
      !Number.isInteger(body.month_of_year) ||
      body.month_of_year < 1 ||
      body.month_of_year > 12
    ) {
      fields.month_of_year = 'Must be an integer between 1 and 12'
    } else {
      monthOfYear = body.month_of_year
    }
  }

  let monthEndPolicy = 'clamp'
  if (body.month_end_policy !== undefined && body.month_end_policy !== null) {
    const raw = typeof body.month_end_policy === 'string' ? body.month_end_policy.trim() : ''
    if (!VALID_MONTH_END_POLICIES.has(raw)) {
      fields.month_end_policy = 'Must be clamp, last_day, or skip'
    } else {
      monthEndPolicy = raw
    }
  }

  let localRunTime = '09:00:00'
  if (
    body.local_run_time !== undefined && body.local_run_time !== null && body.local_run_time !== ''
  ) {
    const normalized = typeof body.local_run_time === 'string'
      ? normalizeLocalTime(body.local_run_time)
      : null
    if (!normalized) {
      fields.local_run_time = 'Must be HH:MM or HH:MM:SS'
    } else {
      localRunTime = normalized
    }
  }

  let timezone: string | null = null
  if (body.timezone !== undefined && body.timezone !== null && body.timezone !== '') {
    if (typeof body.timezone !== 'string' || body.timezone.trim().length > 100) {
      fields.timezone = 'Must be a valid IANA timezone (e.g. Europe/London)'
    } else {
      timezone = body.timezone.trim()
    }
  }

  let startOn: string | null = null
  if (body.start_on !== undefined && body.start_on !== null && body.start_on !== '') {
    if (typeof body.start_on !== 'string' || !isDateString(body.start_on.trim())) {
      fields.start_on = 'Must be YYYY-MM-DD'
    } else {
      startOn = body.start_on.trim()
    }
  }

  let endOn: string | null = null
  if (body.end_on !== undefined && body.end_on !== null && body.end_on !== '') {
    if (typeof body.end_on !== 'string' || !isDateString(body.end_on.trim())) {
      fields.end_on = 'Must be YYYY-MM-DD'
    } else {
      endOn = body.end_on.trim()
    }
  }

  let maxOccurrences: number | null = null
  if (body.max_occurrences !== undefined && body.max_occurrences !== null) {
    if (
      typeof body.max_occurrences !== 'number' ||
      !Number.isInteger(body.max_occurrences) ||
      body.max_occurrences < 1
    ) {
      fields.max_occurrences = 'Must be a positive integer'
    } else {
      maxOccurrences = body.max_occurrences
    }
  }

  let deliveryChannel = 'auto'
  if (
    body.delivery_channel !== undefined && body.delivery_channel !== null &&
    body.delivery_channel !== ''
  ) {
    const raw = typeof body.delivery_channel === 'string' ? body.delivery_channel.trim() : ''
    if (!VALID_DELIVERY_CHANNELS.has(raw)) {
      fields.delivery_channel = 'Must be auto, in_app, email, or both'
    } else {
      deliveryChannel = raw
    }
  }

  let threadMode: string | null = null
  if (body.thread_mode !== undefined && body.thread_mode !== null && body.thread_mode !== '') {
    const raw = typeof body.thread_mode === 'string' ? body.thread_mode.trim() : ''
    if (!VALID_THREAD_MODES.has(raw)) {
      fields.thread_mode = 'Must be reuse_thread or new_thread'
    } else {
      threadMode = raw
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Scheduled job validation failed', fields)
  }

  return {
    name,
    prompt,
    schedule_type: scheduleType as 'once' | 'recurring',
    run_at: runAt,
    frequency,
    interval_count: intervalCount,
    weekdays,
    day_of_month: dayOfMonth,
    month_of_year: monthOfYear,
    month_end_policy: monthEndPolicy,
    local_run_time: localRunTime,
    timezone,
    start_on: startOn,
    end_on: endOn,
    max_occurrences: maxOccurrences,
    delivery_channel: deliveryChannel,
    thread_mode: threadMode,
  }
}

function sanitizePatchBody(body: Record<string, unknown>): Record<string, unknown> {
  const allowed = new Set([
    'name',
    'prompt',
    'schedule_type',
    'status',
    'run_at',
    'frequency',
    'interval_count',
    'weekdays',
    'day_of_month',
    'month_of_year',
    'month_end_policy',
    'local_run_time',
    'timezone',
    'start_on',
    'end_on',
    'max_occurrences',
    'delivery_channel',
    'thread_mode',
  ])
  const fields: Record<string, string> = {}
  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(body)) {
    if (!allowed.has(key)) {
      fields[key] = 'Field is not writable'
      continue
    }
    if (key === 'run_at' && value !== null && value !== '') {
      if (typeof value !== 'string' || !isStrictIsoTimestamp(value.trim())) {
        fields.run_at = 'Must be an ISO-8601 timestamp with timezone offset'
        continue
      }
      out[key] = value.trim()
      continue
    }
    if (key === 'local_run_time' && value !== null && value !== '') {
      const normalized = typeof value === 'string' ? normalizeLocalTime(value) : null
      if (!normalized) {
        fields.local_run_time = 'Must be HH:MM or HH:MM:SS'
        continue
      }
      out[key] = normalized
      continue
    }
    if (key === 'weekdays') {
      try {
        out[key] = validateWeekdays(value)
      } catch (err) {
        fields.weekdays = err instanceof Error ? err.message : 'Invalid weekdays'
      }
      continue
    }
    if ((key === 'start_on' || key === 'end_on') && value !== null && value !== '') {
      if (typeof value !== 'string' || !isDateString(value.trim())) {
        fields[key] = 'Must be YYYY-MM-DD'
        continue
      }
      out[key] = value.trim()
      continue
    }
    out[key] = value
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Scheduled job update validation failed', fields)
  }
  if (Object.keys(out).length === 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'At least one field must be provided to update')
  }
  return out
}

export async function handleAssistantJobs(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  role: MembershipRole,
  membershipId: string,
  requestId: string,
): Promise<Response> {
  assertCanScheduleAssistantJobs(role)

  // GET / POST /api/v1/assistant/jobs
  if (path === '/api/v1/assistant/jobs') {
    if (req.method === 'GET') {
      const url = new URL(req.url)
      const limit = parseLimit(url.searchParams.get('limit'), { fallback: 50, max: 100 })
      const statusParam = url.searchParams.get('status')?.trim() ?? ''
      if (statusParam && !VALID_JOB_STATUSES.has(statusParam)) {
        throw new ApiError(422, 'VALIDATION_ERROR', 'status filter is invalid', {
          status: 'Must be active, paused, completed, or cancelled',
        })
      }

      let query = db
        .from('assistant_scheduled_jobs')
        .select(JOB_SELECT)
        .eq('org_id', orgId)
        .eq('owner_membership_id', membershipId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit)

      if (statusParam) {
        query = query.eq(
          'status',
          statusParam as 'active' | 'paused' | 'completed' | 'cancelled',
        )
      }

      const [{ data, error }, emailMeta] = await Promise.all([
        query,
        loadAgentEmailMeta(db, orgId),
      ])
      if (error) throw databaseError(error, requestId)

      return jsonResponse(
        {
          data: data ?? [],
          meta: emailMeta,
        },
        200,
        requestId,
      )
    }

    if (req.method === 'POST') {
      const validated = validateCreateJobBody(await jsonBody(req))
      const { data, error } = await db.rpc('create_assistant_scheduled_job', {
        p_org_id: orgId,
        p_name: validated.name,
        p_prompt: validated.prompt,
        p_schedule_type: validated.schedule_type,
        p_run_at: validated.run_at,
        p_frequency: validated.frequency,
        p_interval_count: validated.interval_count,
        p_weekdays: validated.weekdays,
        p_day_of_month: validated.day_of_month,
        p_month_of_year: validated.month_of_year,
        p_month_end_policy: validated.month_end_policy,
        p_local_run_time: validated.local_run_time,
        p_timezone: validated.timezone,
        p_start_on: validated.start_on,
        p_end_on: validated.end_on,
        p_max_occurrences: validated.max_occurrences,
        p_delivery_channel: validated.delivery_channel,
        p_thread_mode: validated.thread_mode,
      })
      if (error) throw databaseError(error, requestId)
      const job = data as Record<string, unknown> & { id: string; version: number }
      return jsonResponse({ data: job }, 201, requestId, {
        etag: etag(job.version),
        location: `/api/v1/assistant/jobs/${job.id}`,
      })
    }

    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for assistant jobs')
  }

  // POST /api/v1/assistant/jobs/:id/run
  const runMatch = path.match(/^\/api\/v1\/assistant\/jobs\/([^/]+)\/run$/)
  if (runMatch) {
    if (req.method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
    const jobId = parseUuid(runMatch[1], 'job_id')
    const service = serviceRoleClient()
    const { data: claimRaw, error: claimError } = await service.rpc('claim_manual_assistant_job', {
      p_org_id: orgId,
      p_job_id: jobId,
      p_owner_membership_id: membershipId,
      p_claimed_by: `manual:${requestId}`,
      p_lease_seconds: 180,
    })
    if (claimError) throw databaseError(claimError, requestId)
    if (!claimRaw || typeof claimRaw !== 'object') {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Could not start manual job run')
    }

    const result = await executeClaimedAssistantJob(
      service,
      claimRaw as unknown as ClaimedAssistantJob,
    )
    return jsonResponse({ data: result }, 200, requestId)
  }

  // GET / PATCH / DELETE /api/v1/assistant/jobs/:id
  const jobMatch = path.match(/^\/api\/v1\/assistant\/jobs\/([^/]+)$/)
  if (jobMatch) {
    const jobId = parseUuid(jobMatch[1], 'job_id')

    if (req.method === 'GET') {
      const { data: job, error: jobError } = await db
        .from('assistant_scheduled_jobs')
        .select(JOB_SELECT)
        .eq('id', jobId)
        .eq('org_id', orgId)
        .eq('owner_membership_id', membershipId)
        .is('deleted_at', null)
        .maybeSingle()

      if (jobError) throw databaseError(jobError, requestId)
      if (!job) throw new ApiError(404, 'NOT_FOUND', 'Scheduled job not found')

      const { data: runs, error: runsError } = await db
        .from('assistant_job_runs')
        .select(RUN_SELECT)
        .eq('job_id', jobId)
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(25)

      if (runsError) throw databaseError(runsError, requestId)

      return jsonResponse(
        {
          data: {
            ...job,
            runs: runs ?? [],
          },
        },
        200,
        requestId,
        { etag: etag(job.version) },
      )
    }

    if (req.method === 'PATCH') {
      const version = parseVersion(req)
      const patch = sanitizePatchBody(await jsonBody(req))
      const { data, error } = await db.rpc('update_assistant_scheduled_job', {
        p_org_id: orgId,
        p_job_id: jobId,
        p_expected_version: version,
        p_patch: patch as Json,
      })
      if (error) throw databaseError(error, requestId)
      const job = data as Record<string, unknown> & { version: number }
      return jsonResponse({ data: job }, 200, requestId, { etag: etag(job.version) })
    }

    if (req.method === 'DELETE') {
      const version = parseVersion(req)
      const { data, error } = await db.rpc('delete_assistant_scheduled_job', {
        p_org_id: orgId,
        p_job_id: jobId,
        p_expected_version: version,
      })
      if (error) throw databaseError(error, requestId)
      return jsonResponse({ data }, 200, requestId)
    }

    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for assistant job')
  }

  throw new ApiError(404, 'NOT_FOUND', 'Route not found')
}
