import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../_shared/database.ts'
import { DEFAULT_MODELS, resolveActiveAiProvider } from './ai-provider.ts'
import { ApiError, jsonBody, jsonResponse, parseLimit, parseUuid } from './http.ts'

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
): Promise<Response> {
  if (req.method !== 'POST') {
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
  }
  const expectedSecret = Deno.env.get('ASSISTANT_INTERNAL_SECRET')?.trim() ?? ''
  const providedSecret = req.headers.get('x-assistant-internal-secret')?.trim() ?? ''
  if (!expectedSecret || !providedSecret || !constantTimeEquals(providedSecret, expectedSecret)) {
    throw new ApiError(403, 'FORBIDDEN', 'Internal assistant secret is missing or invalid')
  }

  // Billing members still have org read access; resolve org provider for any active member.
  void role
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
  return jsonResponse(
    {
      data: {
        provider: active.provider,
        model,
        api_key: apiKey.trim(),
      },
    },
    200,
    requestId,
  )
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
      const body = await jsonBody(req).catch(() => ({}))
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
    const body = await jsonBody(req)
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
      const role = rec.role === 'user' || rec.role === 'assistant' || rec.role === 'system'
        ? rec.role
        : 'assistant'
      const messageKey = typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 128)
        : `msg-${index}`
      const parts = Array.isArray(rec.parts) ? (rec.parts as Json) : ([] as Json)
      return {
        org_id: orgId,
        thread_id: threadId,
        owner_membership_id: membershipId,
        message_key: messageKey,
        role,
        parts,
        position: index,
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

    const patch: Record<string, unknown> = {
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
