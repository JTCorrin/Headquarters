import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../_shared/database.ts'
import {
  type AiProviderName,
  DEFAULT_MODELS,
  isAiCompletionStubMode,
  resolveActiveAiProvider,
  shouldStubAiCompletion,
} from './ai-provider.ts'
import {
  ApiError,
  ASSISTANT_MESSAGES_JSON_BODY_MAX_BYTES,
  jsonBody,
  jsonResponse,
  parseLimit,
  parseUuid,
} from './http.ts'

type DatabaseClient = SupabaseClient<Database>
type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

const THREAD_SELECT =
  'id,org_id,owner_membership_id,created_at,updated_at,version,title,last_message_at'
const MESSAGE_SELECT = 'id,thread_id,message_key,role,parts,position,created_at,updated_at'

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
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

function normalizeTitle(raw: unknown): string {
  if (typeof raw !== 'string') return 'New conversation'
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (!trimmed) return 'New conversation'
  return trimmed.slice(0, 200)
}

export interface AssistantOrgProfile {
  legal_name: string | null
  website_url: string | null
  phone: string | null
  billing_email: string | null
  address: string | null
  country_code: string | null
  business_summary: string | null
}

function cleanOptionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function formatOrgAddress(row: Record<string, unknown>): string | null {
  const parts = [
    row.address_line1,
    row.address_line2,
    row.city,
    row.region,
    row.postal_code,
    row.country_code,
  ]
    .map((value) => cleanOptionalText(value))
    .filter((value): value is string => value !== null)
  return parts.length > 0 ? parts.join(', ') : null
}

async function loadAssistantOrgProfile(
  db: DatabaseClient,
  orgId: string,
): Promise<AssistantOrgProfile | null> {
  const baseSelect =
    'legal_name,website_url,phone,billing_email,address_line1,address_line2,city,region,postal_code,country_code'
  try {
    let { data, error } = await db
      .from('organisations')
      .select(`${baseSelect},business_summary`)
      .eq('id', orgId)
      .maybeSingle()

    if (error) {
      // Degrade cleanly if business_summary migration is still rolling out.
      const fallback = await db
        .from('organisations')
        .select(baseSelect)
        .eq('id', orgId)
        .maybeSingle()
      data = fallback.data as typeof data
      error = fallback.error
    }

    if (error || !data || typeof data !== 'object') return null
    const row = data as Record<string, unknown>
    return {
      legal_name: cleanOptionalText(row.legal_name),
      website_url: cleanOptionalText(row.website_url),
      phone: cleanOptionalText(row.phone),
      billing_email: cleanOptionalText(row.billing_email),
      address: formatOrgAddress(row),
      country_code: cleanOptionalText(row.country_code),
      business_summary: cleanOptionalText(row.business_summary),
    }
  } catch {
    return null
  }
}

async function loadAssistantEmailContext(
  db: DatabaseClient,
  orgId: string,
  userId: string | null,
): Promise<{
  agent_email_configured: boolean
  agent_email_address: string | null
  current_user_email: string | null
  internal_member_emails: string[]
  org_profile: AssistantOrgProfile | null
}> {
  let agentEmailConfigured = false
  let agentEmailAddress: string | null = null
  let currentUserEmail: string | null = null
  const internalEmails: string[] = []

  try {
    const { data: acct } = await db.rpc('get_org_agent_email_account', { p_org_id: orgId })
    if (acct && typeof acct === 'object' && !Array.isArray(acct)) {
      const rec = acct as Record<string, unknown>
      if (rec.status === 'active' && rec.smtp_credentials_configured === true) {
        agentEmailConfigured = true
        agentEmailAddress = typeof rec.email_address === 'string' ? rec.email_address : null
      }
    }
  } catch {
    // Migration may not be applied yet; degrade gracefully.
  }

  try {
    const { data: dir } = await db.rpc('list_org_member_directory', { p_org_id: orgId })
    if (Array.isArray(dir)) {
      const seen = new Set<string>()
      for (const row of dir as Array<Record<string, unknown>>) {
        const email = typeof row.email === 'string' ? row.email.trim().toLowerCase() : ''
        if (!email) continue
        if (!seen.has(email)) {
          seen.add(email)
          internalEmails.push(email)
        }
        if (userId && row.user_id === userId) {
          currentUserEmail = email
        }
      }
    }
  } catch {
    // Degrade gracefully.
  }

  const orgProfile = await loadAssistantOrgProfile(db, orgId)

  return {
    agent_email_configured: agentEmailConfigured,
    agent_email_address: agentEmailAddress,
    current_user_email: currentUserEmail,
    internal_member_emails: internalEmails,
    org_profile: orgProfile,
  }
}

/**
 * Server-to-server credential broker used ONLY by the SvelteKit Node assistant
 * endpoint to resolve the active org's AI provider + Vault API key without ever
 * giving the SvelteKit server SUPABASE_SERVICE_ROLE_KEY or leaking keys to browsers.
 */
export async function handleInternalAiCredentials(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  role: MembershipRole,
  requestId: string,
  userId: string | null = null,
): Promise<Response> {
  if (req.method !== 'POST') {
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
  }
  const expectedSecret = Deno.env.get('ASSISTANT_INTERNAL_SECRET')?.trim() ?? ''
  const providedSecret = req.headers.get('x-assistant-internal-secret')?.trim() ?? ''
  if (!expectedSecret || !providedSecret || !constantTimeEquals(providedSecret, expectedSecret)) {
    throw new ApiError(403, 'FORBIDDEN', 'Internal assistant secret is missing or invalid')
  }

  const active = await resolveActiveAiProvider(db, orgId)
  const service = serviceRoleClient()
  const { data: creds, error: credError } = await service.rpc('read_ai_integration_credentials', {
    p_org_id: orgId,
    p_provider: active.provider,
  })
  if (credError) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not read AI credentials')
  }
  const apiKey = creds && typeof creds === 'object' && !Array.isArray(creds)
    ? (creds as Record<string, unknown>).api_key
    : null
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new ApiError(409, 'CONFLICT', 'AI integration credentials are unavailable')
  }

  const model = active.selectedModel?.trim() || DEFAULT_MODELS[active.provider]
  const emailCtx = await loadAssistantEmailContext(db, orgId, userId)
  return jsonResponse(
    {
      data: {
        provider: active.provider,
        model,
        api_key: apiKey.trim(),
        role,
        ...emailCtx,
      },
    },
    200,
    requestId,
  )
}

/**
 * Resolve the active org AI provider + selected model without exposing secrets.
 * Used by SvelteKit `/api/assistant/chat` so deployments work out of the box
 * with zero extra shared secrets.
 */
export async function handleAssistantProvider(
  req: Request,
  db: DatabaseClient,
  orgId: string,
  role: MembershipRole,
  requestId: string,
  userId: string | null = null,
): Promise<Response> {
  if (req.method !== 'GET') {
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
  }
  const active = await resolveActiveAiProvider(db, orgId)
  const model = active.selectedModel?.trim() || DEFAULT_MODELS[active.provider]
  const emailCtx = await loadAssistantEmailContext(db, orgId, userId)
  return jsonResponse(
    {
      data: {
        provider: active.provider,
        model,
        role,
        stub_mode: isAiCompletionStubMode(),
        ...emailCtx,
      },
    },
    200,
    requestId,
  )
}

/**
 * Strict allowlist mapping `/api/v1/assistant/llm/<provider>/<subpath>` to the
 * real provider inference URL so the proxy cannot be abused as an open SSRF relay.
 */
export function resolveAssistantUpstreamUrl(
  path: string,
  search: string,
): { provider: AiProviderName; url: string } | null {
  const match = path.match(/^\/api\/v1\/assistant\/llm\/(openai|anthropic|google|openrouter)\/(.+)$/)
  if (!match) return null
  const provider = match[1] as AiProviderName
  const subpath = match[2]
  if (subpath.includes('..') || subpath.includes('\\') || subpath.startsWith('/')) {
    return null
  }

  switch (provider) {
    case 'openrouter':
      if (subpath !== 'chat/completions') return null
      return { provider, url: 'https://openrouter.ai/api/v1/chat/completions' }
    case 'openai':
      if (subpath !== 'chat/completions' && subpath !== 'responses') return null
      return { provider, url: `https://api.openai.com/v1/${subpath}` }
    case 'anthropic':
      if (subpath !== 'messages') return null
      return { provider, url: 'https://api.anthropic.com/v1/messages' }
    case 'google': {
      if (!/^models\/[A-Za-z0-9._-]+:(streamGenerateContent|generateContent)$/.test(subpath)) {
        return null
      }
      const incomingParams = new URLSearchParams(search)
      const safeParams = new URLSearchParams()
      if (incomingParams.get('alt') === 'sse') safeParams.set('alt', 'sse')
      const qs = safeParams.toString()
      return {
        provider,
        url: `https://generativelanguage.googleapis.com/v1beta/${subpath}${qs ? `?${qs}` : ''}`,
      }
    }
  }
}

/**
 * Authenticated streaming LLM proxy. Reads the org's Vault API key inside
 * `api-v1` (the key never leaves the Edge Function) and streams the upstream
 * AI provider response back to the SvelteKit assistant endpoint.
 */
export async function handleAssistantLlmProxy(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  role: MembershipRole,
  requestId: string,
): Promise<Response> {
  if (req.method !== 'POST') {
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for assistant LLM proxy')
  }
  void role

  const reqUrl = new URL(req.url)
  const resolved = resolveAssistantUpstreamUrl(path, reqUrl.search)
  if (!resolved) {
    throw new ApiError(404, 'NOT_FOUND', 'Unsupported assistant LLM route')
  }

  // Enforces active org membership + AI integration visibility via user-scoped RPC.
  const active = await resolveActiveAiProvider(db, orgId)
  if (active.provider !== resolved.provider) {
    throw new ApiError(
      409,
      'CONFLICT',
      `Active AI provider is ${active.provider}, not ${resolved.provider}`,
    )
  }

  const service = serviceRoleClient()
  const { data: creds, error: credError } = await service.rpc('read_ai_integration_credentials', {
    p_org_id: orgId,
    p_provider: resolved.provider,
  })
  if (credError) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Could not read AI credentials')
  }
  const apiKey = creds && typeof creds === 'object' && !Array.isArray(creds)
    ? (creds as Record<string, unknown>).api_key
    : null
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new ApiError(409, 'CONFLICT', 'AI integration credentials are unavailable')
  }
  const trimmedKey = apiKey.trim()
  if (shouldStubAiCompletion(trimmedKey)) {
    throw new ApiError(409, 'CONFLICT', 'Test stub API keys cannot be sent to live AI providers')
  }

  const upstreamHeaders = new Headers({
    'content-type': req.headers.get('content-type') || 'application/json',
  })
  const accept = req.headers.get('accept')
  if (accept) upstreamHeaders.set('accept', accept)

  switch (resolved.provider) {
    case 'openai':
      upstreamHeaders.set('authorization', `Bearer ${trimmedKey}`)
      break
    case 'openrouter':
      upstreamHeaders.set('authorization', `Bearer ${trimmedKey}`)
      upstreamHeaders.set('HTTP-Referer', 'https://headquarters.local')
      upstreamHeaders.set('X-Title', 'Headquarters')
      break
    case 'anthropic': {
      upstreamHeaders.set('x-api-key', trimmedKey)
      upstreamHeaders.set(
        'anthropic-version',
        req.headers.get('anthropic-version') || '2023-06-01',
      )
      const beta = req.headers.get('anthropic-beta')
      if (beta) upstreamHeaders.set('anthropic-beta', beta)
      break
    }
    case 'google':
      upstreamHeaders.set('x-goog-api-key', trimmedKey)
      break
  }

  const bodyBytes = await req.arrayBuffer()
  let upstreamResponse: Response
  try {
    upstreamResponse = await fetch(resolved.url, {
      method: 'POST',
      headers: upstreamHeaders,
      body: bodyBytes,
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    console.error('Assistant LLM proxy upstream error', {
      request_id: requestId,
      provider: resolved.provider,
      error: error instanceof Error ? error.name : 'unknown',
    })
    throw new ApiError(502, 'UPSTREAM_ERROR', `${resolved.provider} did not respond`)
  }

  const responseHeaders = new Headers()
  const contentType = upstreamResponse.headers.get('content-type')
  if (contentType) responseHeaders.set('content-type', contentType)
  responseHeaders.set('cache-control', 'no-cache, no-transform')
  responseHeaders.set('x-accel-buffering', 'no')
  responseHeaders.set('x-request-id', requestId)

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  })
}

export async function handleAssistantThreads(
  req: Request,
  db: DatabaseClient,
  path: string,
  orgId: string,
  membershipId: string,
  userId: string,
  requestId: string,
): Promise<Response> {
  // GET / POST /api/v1/assistant/threads
  if (path === '/api/v1/assistant/threads') {
    if (req.method === 'GET') {
      const url = new URL(req.url)
      const limit = parseLimit(url.searchParams.get('limit'), { fallback: 30, max: 100 })
      const { data, error } = await db
        .from('assistant_threads')
        .select(THREAD_SELECT)
        .eq('org_id', orgId)
        .eq('owner_membership_id', membershipId)
        .is('deleted_at', null)
        .order('last_message_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit)
      if (error) {
        console.error('List assistant threads failed', { request_id: requestId, code: error.code })
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not list conversations')
      }
      return jsonResponse({ data: data ?? [] }, 200, requestId)
    }

    if (req.method === 'POST') {
      const body = (await jsonBody(req).catch(() => ({}))) as Record<string, unknown>
      const title = normalizeTitle(body.title)
      const { data, error } = await db
        .from('assistant_threads')
        .insert({
          org_id: orgId,
          owner_membership_id: membershipId,
          created_by: userId,
          updated_by: userId,
          title,
        })
        .select(THREAD_SELECT)
        .single()
      if (error || !data) {
        console.error('Create assistant thread failed', {
          request_id: requestId,
          code: error?.code,
        })
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not create conversation')
      }
      return jsonResponse({ data }, 201, requestId)
    }

    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for assistant threads')
  }

  // PUT /api/v1/assistant/threads/:id/messages
  const messagesMatch = path.match(/^\/api\/v1\/assistant\/threads\/([^/]+)\/messages$/)
  if (messagesMatch) {
    if (req.method !== 'PUT') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for thread messages')
    }
    const threadId = parseUuid(messagesMatch[1], 'thread_id')
    const body = await jsonBody(req, { maxBytes: ASSISTANT_MESSAGES_JSON_BODY_MAX_BYTES })
    const rawMessages = body.messages
    if (!Array.isArray(rawMessages)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'messages must be an array', {
        messages: 'Must be an array',
      })
    }

    // Verify ownership of thread
    const { data: thread, error: threadError } = await db
      .from('assistant_threads')
      .select(THREAD_SELECT)
      .eq('id', threadId)
      .eq('org_id', orgId)
      .eq('owner_membership_id', membershipId)
      .is('deleted_at', null)
      .maybeSingle()
    if (threadError) {
      throw new ApiError(500, 'INTERNAL_ERROR', 'Could not verify conversation')
    }
    if (!thread) {
      throw new ApiError(404, 'NOT_FOUND', 'Conversation not found')
    }

    const rows = rawMessages.slice(0, 200).map((item, index) => {
      const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const role: 'user' | 'assistant' | 'system' =
        rec.role === 'user' || rec.role === 'assistant' || rec.role === 'system'
          ? rec.role
          : 'assistant'
      const messageKey = typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 128)
        : `msg-${index}`
      const parts = Array.isArray(rec.parts) ? (rec.parts as Json) : ([] as Json)
      const position =
        typeof rec.position === 'number' &&
          Number.isInteger(rec.position) &&
          rec.position >= 0 &&
          rec.position < 10_000
          ? rec.position
          : index
      return {
        org_id: orgId,
        thread_id: threadId,
        owner_membership_id: membershipId,
        message_key: messageKey,
        role,
        parts,
        position,
        updated_at: new Date().toISOString(),
      }
    })

    if (rows.length > 0) {
      const { error: upsertError } = await db
        .from('assistant_messages')
        .upsert(rows, { onConflict: 'thread_id,message_key' })
      if (upsertError) {
        console.error('Upsert assistant messages failed', {
          request_id: requestId,
          code: upsertError.code,
        })
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not save conversation messages')
      }
    }

    const patch: Database['public']['Tables']['assistant_threads']['Update'] = {
      last_message_at: new Date().toISOString(),
      updated_by: userId,
    }
    if (typeof body.title === 'string' && body.title.trim()) {
      patch.title = normalizeTitle(body.title)
    }
    await db
      .from('assistant_threads')
      .update(patch)
      .eq('id', threadId)
      .eq('org_id', orgId)
      .eq('owner_membership_id', membershipId)

    return jsonResponse({ data: { saved: rows.length } }, 200, requestId)
  }

  // GET / PATCH / DELETE /api/v1/assistant/threads/:id
  const threadMatch = path.match(/^\/api\/v1\/assistant\/threads\/([^/]+)$/)
  if (threadMatch) {
    const threadId = parseUuid(threadMatch[1], 'thread_id')

    if (req.method === 'GET') {
      const { data: thread, error: threadError } = await db
        .from('assistant_threads')
        .select(THREAD_SELECT)
        .eq('id', threadId)
        .eq('org_id', orgId)
        .eq('owner_membership_id', membershipId)
        .is('deleted_at', null)
        .maybeSingle()
      if (threadError) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not load conversation')
      }
      if (!thread) {
        throw new ApiError(404, 'NOT_FOUND', 'Conversation not found')
      }
      const { data: messages, error: msgError } = await db
        .from('assistant_messages')
        .select(MESSAGE_SELECT)
        .eq('thread_id', threadId)
        .eq('org_id', orgId)
        .order('position', { ascending: true })
        .order('created_at', { ascending: true })
      if (msgError) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not load conversation messages')
      }
      return jsonResponse(
        {
          data: {
            ...thread,
            messages: (messages ?? []).map((m) => ({
              id: m.message_key,
              role: m.role,
              parts: m.parts,
              created_at: m.created_at,
            })),
          },
        },
        200,
        requestId,
      )
    }

    if (req.method === 'PATCH') {
      const body = await jsonBody(req)
      const title = normalizeTitle(body.title)
      const { data, error } = await db
        .from('assistant_threads')
        .update({ title, updated_by: userId })
        .eq('id', threadId)
        .eq('org_id', orgId)
        .eq('owner_membership_id', membershipId)
        .is('deleted_at', null)
        .select(THREAD_SELECT)
        .maybeSingle()
      if (error) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not rename conversation')
      }
      if (!data) {
        throw new ApiError(404, 'NOT_FOUND', 'Conversation not found')
      }
      return jsonResponse({ data }, 200, requestId)
    }

    if (req.method === 'DELETE') {
      const { error } = await db
        .from('assistant_threads')
        .delete()
        .eq('id', threadId)
        .eq('org_id', orgId)
        .eq('owner_membership_id', membershipId)
      if (error) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Could not delete conversation')
      }
      return jsonResponse({ data: { deleted: true, id: threadId } }, 200, requestId)
    }

    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed for assistant thread')
  }

  throw new ApiError(404, 'NOT_FOUND', 'Route not found')
}
