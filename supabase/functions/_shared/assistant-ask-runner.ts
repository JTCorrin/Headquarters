/**
 * Delegated `ask_ai_assistant` runner for external MCP API-key clients.
 *
 * Security & reliability invariants:
 * 1. Only callable by external org API keys with `owner`, `admin`, or `member`
 *    role (never `readonly`, `billing`, user JWT sessions, or recursive calls).
 * 2. Runs the shared Headquarters AI runner (`runAutonomousPromptLoop`) with
 *    live CRM tools scoped to the API key's role, explicitly opting into
 *    `send_agent_email` while keeping all other high-impact financial,
 *    destructive, personal-mailbox, and recursive tools blocked.
 * 3. Persists every exchange in `assistant_threads` / `assistant_messages`
 *    owned by the API key's active creator membership (supporting `thread_id`
 *    follow-ups) and links sent `org_agent_email_runs` to that thread.
 * 4. Creates an in-app bell notification (`assistant.email_sent`) whenever
 *    the Assistant sends an email during the request.
 */

import { createClient } from '@supabase/supabase-js'
import type { Database, Json } from './database.ts'
import {
  type AgentOrgInfo,
  type DatabaseClient,
  filterAutonomousTools,
  loadAgentOrgInfo,
  type PriorConversationMessage,
  resolveOrgAiKeyForService,
  runAutonomousPromptLoop,
} from './assistant-runner.ts'
import { buildAppThreadUrl } from './assistant-job-runner.ts'
import { resolveOrgAgentEmailAuth } from './org-agent-email-credentials.ts'
import { ApiError, parseUuid } from '../api-v1/http.ts'
import type { McpAuth } from '../api-v1/mcp.ts'
import type { McpToolDef } from '../api-v1/mcp-extended.ts'

const PLACEHOLDER_MEMBERSHIP_ID = '00000000-0000-4000-8000-000000000000'
const MAX_ASK_TOOL_STEPS = 8
const MAX_PRIOR_MESSAGES = 20

export const DELEGATED_ASK_EXTRA_TOOLS: ReadonlySet<string> = new Set(['send_agent_email'])

export interface ValidatedAskAssistantArgs {
  prompt: string
  context: string | null
  threadId: string | null
  title: string | null
}

export interface DelegatedSentEmail {
  email_run_id: string | null
  from: string | null
  to: string[]
  cc: string[]
  subject: string
  message_id: string | null
  attachment?: string
}

export interface AskAssistantResult {
  reply: string
  thread_id: string | null
  thread_url: string | null
  emails_sent: DelegatedSentEmail[]
  tool_calls_used: string[]
  blocked_tools: string[]
  notification_sent: boolean
}

export interface AskAssistantDeps {
  listTools: () => McpToolDef[]
  executeTool: (
    auth: McpAuth,
    name: string,
    args: Record<string, unknown>,
    requestId: string,
  ) => Promise<Record<string, unknown>>
  serviceClient?: DatabaseClient
  fetchImpl?: typeof fetch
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

export function validateAskAssistantArgs(
  args: Record<string, unknown>,
): ValidatedAskAssistantArgs {
  const fields: Record<string, string> = {}
  const allowed = new Set(['prompt', 'context', 'thread_id', 'title'])
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      fields[key] = 'Unknown field'
    }
  }

  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  if (!prompt || prompt.length > 8000) {
    fields.prompt = 'Must be a non-empty string up to 8000 characters'
  }

  let context: string | null = null
  if ('context' in args && args.context !== null && args.context !== undefined) {
    if (typeof args.context !== 'string') {
      fields.context = 'Must be a string or null'
    } else if (args.context.length > 16000) {
      fields.context = 'Must be 16000 characters or fewer'
    } else {
      const trimmed = args.context.trim()
      context = trimmed.length > 0 ? trimmed : null
    }
  }

  let threadId: string | null = null
  if ('thread_id' in args && args.thread_id !== null && args.thread_id !== undefined) {
    if (typeof args.thread_id !== 'string' || !args.thread_id.trim()) {
      fields.thread_id = 'Must be a UUID string or null'
    } else {
      try {
        threadId = parseUuid(args.thread_id.trim(), 'thread_id')
      } catch {
        fields.thread_id = 'Must be a valid UUID'
      }
    }
  }

  let title: string | null = null
  if ('title' in args && args.title !== null && args.title !== undefined) {
    if (typeof args.title !== 'string') {
      fields.title = 'Must be a string or null'
    } else if (args.title.trim().length > 160) {
      fields.title = 'Must be 160 characters or fewer'
    } else {
      const trimmed = args.title.replace(/\s+/g, ' ').trim()
      title = trimmed.length > 0 ? trimmed : null
    }
  }

  if (Object.keys(fields).length > 0) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'ask_ai_assistant validation failed',
      fields,
    )
  }

  return { prompt, context, threadId, title }
}

export function deriveAskThreadTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim()
  if (!singleLine) return 'External agent request'
  const truncated = singleLine.length > 72 ? `${singleLine.slice(0, 71).trimEnd()}…` : singleLine
  return `Agent: ${truncated}`.slice(0, 200)
}

export function buildAskAssistantUserPrompt(prompt: string, context: string | null): string {
  if (!context) return prompt
  return `${prompt}\n\nContext provided by the external agent:\n${context}`
}

export function buildAskAssistantSystemPrompt(ctx: {
  org: AgentOrgInfo
  role: string
  creatorName?: string | null
  creatorEmail?: string | null
  creatorMembershipId?: string | null
  agentEmailAddress?: string | null
}): string {
  const nowIso = new Date().toISOString()
  const today = nowIso.slice(0, 10)
  const profileLines: string[] = []
  if (
    ctx.org.legalName &&
    ctx.org.legalName.trim().toLowerCase() !== ctx.org.name.trim().toLowerCase()
  ) {
    profileLines.push(`Legal name: ${ctx.org.legalName.trim()}.`)
  }
  if (ctx.org.websiteUrl?.trim()) profileLines.push(`Website: ${ctx.org.websiteUrl.trim()}.`)
  if (ctx.org.phone?.trim()) profileLines.push(`Phone: ${ctx.org.phone.trim()}.`)
  if (ctx.org.billingEmail?.trim()) {
    profileLines.push(`Billing email: ${ctx.org.billingEmail.trim()}.`)
  }
  if (ctx.org.address?.trim()) {
    profileLines.push(`Address: ${ctx.org.address.trim()}.`)
  } else if (ctx.org.countryCode?.trim()) {
    profileLines.push(`Country: ${ctx.org.countryCode.trim()}.`)
  }

  const actorSummary = ctx.creatorName || ctx.creatorEmail
    ? `API key creator: ${ctx.creatorName ?? 'Team member'}${
      ctx.creatorEmail ? ` (${ctx.creatorEmail})` : ''
    }, role: ${ctx.role}${
      ctx.creatorMembershipId ? `, membership_id: ${ctx.creatorMembershipId}` : ''
    }.`
    : `API key role: ${ctx.role}.`

  const agentEmailLine = ctx.agentEmailAddress
    ? `Agent email mailbox: ${ctx.agentEmailAddress} (active — you may send emails to teammates or external recipients via \`send_agent_email\`).`
    : `Agent email mailbox: NOT configured or inactive (an Owner or Admin must configure it under Organisation → Integrations → Agent email before emails can be sent).`

  return [
    `You are the AI Business Assistant for ${ctx.org.name} inside Headquarters, fulfilling a delegated request from an external MCP client/desktop agent.`,
    `Current UTC time: ${nowIso} (date: ${today}). Default currency: ${ctx.org.currency}. Timezone: ${ctx.org.timezone}.`,
    ...(profileLines.length > 0 ? [profileLines.join(' ')] : []),
    actorSummary,
    agentEmailLine,
    ...(ctx.org.businessSummary?.trim()
      ? ['', 'About this organisation:', ctx.org.businessSummary.trim()]
      : []),
    '',
    'Delegated assistant operating rules:',
    '1. Use your CRM tools (`search_crm`, `list_contacts`, `list_clients`, `list_org_members`, `list_documents`, etc.) to verify live facts, names, balances, and email addresses before acting or replying — never guess or fabricate details.',
    '2. When asked to send an email, resolve the exact recipient email address(es) from the provided context or CRM records (never invent an email address), compose a clear, well-structured, professional email incorporating the requested context, and send it using `send_agent_email`.',
    'For an explicitly requested invoice PDF copy, call get_invoice_pdf without include_content, then pass the returned invoice_pdf to send_agent_email with only the requested addresses. For "email me the PDF", use the API key creator email if known, even if they are not a saved invoice recipient. Check the returned attachment filename. This leaves invoice status unchanged. Stop on failure and never substitute a text-only email.',
    '3. If a recipient email address cannot be resolved unambiguously from the context or CRM, or if Agent Email is not configured, do NOT guess — clearly explain what is missing so the caller can provide it.',
    '4. You may perform safe reversible CRM actions allowed by your tools (such as creating tasks, adding/updating timeline notes, creating draft records, or organizing/uploading documents) when requested.',
    '5. High-impact financial-final, destructive, personal-mailbox, or scheduling actions (issuing invoices/quotes, recording/allocating/reversing payments, voiding invoices, deleting records, converting leads, launching campaigns, using personal mailboxes) remain disabled here. If requested, explain that they require interactive approval in Headquarters.',
    '6. Return a clear, concise plain-text summary of what you found or did — including exact recipients and subject for any email sent (avoid raw ```spec JSON blocks).',
  ].join('\n')
}

export function extractSentEmailRecord(
  toolResult: Record<string, unknown>,
): DelegatedSentEmail | null {
  if (toolResult.isError === true) return null
  if (!Array.isArray(toolResult.content)) return null
  const textPart = toolResult.content.find(
    (item) =>
      item &&
      typeof item === 'object' &&
      (item as { type?: unknown }).type === 'text' &&
      typeof (item as { text?: unknown }).text === 'string',
  ) as { text: string } | undefined
  if (!textPart) return null

  try {
    const parsed = JSON.parse(textPart.text) as Record<string, unknown>
    if (parsed.sent !== true) return null
    const to = Array.isArray(parsed.to)
      ? parsed.to.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const cc = Array.isArray(parsed.cc)
      ? parsed.cc.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const subject = typeof parsed.subject === 'string' ? parsed.subject : '(no subject)'
    return {
      email_run_id: typeof parsed.email_run_id === 'string' ? parsed.email_run_id : null,
      from: typeof parsed.from === 'string' ? parsed.from : null,
      to,
      cc,
      subject,
      ...(typeof parsed.attachment === 'string' ? { attachment: parsed.attachment } : {}),
      message_id: typeof parsed.message_id === 'string' ? parsed.message_id : null,
    }
  } catch {
    return null
  }
}

function extractMessageText(parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  return parts
    .filter(
      (part): part is { type: string; text: string } =>
        Boolean(
          part &&
            typeof part === 'object' &&
            (part as { type?: unknown }).type === 'text' &&
            typeof (part as { text?: unknown }).text === 'string',
        ),
    )
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

async function resolveCreatorInfo(
  service: DatabaseClient,
  userId: string,
): Promise<{ displayName: string | null; email: string | null }> {
  let displayName: string | null = null
  let email: string | null = null

  try {
    const { data: profile } = await service
      .from('profiles')
      .select('display_name')
      .eq('id', userId)
      .maybeSingle()
    if (profile && typeof profile.display_name === 'string' && profile.display_name.trim()) {
      displayName = profile.display_name.trim()
    }
  } catch {
    // Best-effort lookup.
  }

  try {
    const { data: userData } = await service.auth.admin.getUserById(userId)
    const rawEmail = userData?.user?.email
    if (typeof rawEmail === 'string' && rawEmail.trim()) {
      email = rawEmail.trim().toLowerCase()
    }
  } catch {
    // Best-effort lookup.
  }

  return { displayName, email }
}

export async function runAskAssistant(
  auth: McpAuth,
  rawArgs: Record<string, unknown>,
  requestId: string,
  deps: AskAssistantDeps,
): Promise<AskAssistantResult> {
  if (auth.actorType !== 'api_key') {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'ask_ai_assistant is only available to external API-key MCP clients',
    )
  }
  if (auth.allowDelegatedAgentEmail) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Recursive ask_ai_assistant calls are not allowed',
    )
  }
  const role = auth.membership.role
  if (role !== 'owner' && role !== 'admin' && role !== 'member') {
    throw new ApiError(
      403,
      'FORBIDDEN',
      `API key role "${role}" cannot invoke ask_ai_assistant`,
    )
  }

  const validated = validateAskAssistantArgs(rawArgs)
  const service = deps.serviceClient ?? serviceRoleClient()
  const orgId = auth.orgId

  const hasOwnerMembership = Boolean(
    auth.userId &&
      auth.membership.id &&
      auth.membership.id !== PLACEHOLDER_MEMBERSHIP_ID,
  )
  const ownerMembershipId = hasOwnerMembership ? auth.membership.id : null
  const ownerUserId = hasOwnerMembership ? auth.userId : null

  let existingThreadId: string | null = null
  let nextPosition = 0
  let priorMessages: PriorConversationMessage[] = []

  if (validated.threadId) {
    if (!ownerMembershipId) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Continuing an assistant thread requires an API key linked to an active organisation member',
      )
    }

    const { data: existingThread, error: threadError } = await service
      .from('assistant_threads')
      .select('id')
      .eq('id', validated.threadId)
      .eq('org_id', orgId)
      .eq('owner_membership_id', ownerMembershipId)
      .is('deleted_at', null)
      .maybeSingle()

    if (threadError || !existingThread?.id) {
      throw new ApiError(404, 'NOT_FOUND', 'Assistant thread not found')
    }
    existingThreadId = existingThread.id

    const { data: recentRows } = await service
      .from('assistant_messages')
      .select('role,parts,position')
      .eq('thread_id', existingThreadId)
      .eq('org_id', orgId)
      .order('position', { ascending: false })
      .limit(MAX_PRIOR_MESSAGES)

    if (Array.isArray(recentRows) && recentRows.length > 0) {
      const highestPos = recentRows[0]?.position
      nextPosition = typeof highestPos === 'number' ? highestPos + 1 : recentRows.length
      priorMessages = [...recentRows]
        .reverse()
        .filter((row) => row.role === 'user' || row.role === 'assistant')
        .map((row) => ({
          role: row.role as 'user' | 'assistant',
          text: extractMessageText(row.parts),
        }))
        .filter((row) => row.text.length > 0)
    }
  }

  const aiConfig = await resolveOrgAiKeyForService(service, orgId)
  if (!aiConfig) {
    throw new ApiError(
      409,
      'CONFLICT',
      'No active AI provider is configured for this organisation. Connect one under Organisation → Integrations.',
    )
  }

  const [orgInfo, resolvedEmailAuth, creatorInfo] = await Promise.all([
    loadAgentOrgInfo(service, orgId),
    resolveOrgAgentEmailAuth(service, orgId).catch(() => null),
    ownerUserId
      ? resolveCreatorInfo(service, ownerUserId)
      : Promise.resolve({ displayName: null, email: null }),
  ])

  const agentEmailAddress = resolvedEmailAuth && resolvedEmailAuth.creds.status === 'active'
    ? resolvedEmailAuth.creds.email_address
    : null

  const innerAuth: McpAuth = {
    db: service,
    userId: ownerUserId,
    membership: auth.membership,
    orgId,
    actorType: 'api_key',
    apiKeyId: auth.apiKeyId,
    allowDelegatedAgentEmail: true,
  }

  const allowedTools = filterAutonomousTools(deps.listTools(), innerAuth, {
    allowExtraTools: DELEGATED_ASK_EXTRA_TOOLS,
  })

  const systemPrompt = buildAskAssistantSystemPrompt({
    org: orgInfo,
    role,
    creatorName: creatorInfo.displayName,
    creatorEmail: creatorInfo.email,
    creatorMembershipId: ownerMembershipId,
    agentEmailAddress,
  })

  const userPrompt = buildAskAssistantUserPrompt(validated.prompt, validated.context)
  const emailsSent: DelegatedSentEmail[] = []

  const { replyText, toolCallsUsed, blockedTools } = await runAutonomousPromptLoop({
    providerConfig: aiConfig,
    systemPrompt,
    userPrompt,
    priorMessages,
    tools: allowedTools,
    allowExtraTools: DELEGATED_ASK_EXTRA_TOOLS,
    maxSteps: MAX_ASK_TOOL_STEPS,
    fetchImpl: deps.fetchImpl,
    stubReplyPrefix: 'I received your delegated external agent request in stub mode',
    emptyFallbackText:
      'I completed the requested CRM lookups, but did not produce a written summary. Open the Assistant thread in Headquarters to review.',
    executeTool: async (name, toolArgs) => {
      const result = await deps.executeTool(
        innerAuth,
        name,
        toolArgs,
        `${requestId}-ask`,
      )
      if (name === 'send_agent_email') {
        const sent = extractSentEmailRecord(result)
        if (sent) {
          emailsSent.push(sent)
        }
      }
      return result
    },
  })

  const uniqueTools = [...new Set(toolCallsUsed)]
  const uniqueBlocked = [...new Set(blockedTools)]

  let threadId: string | null = existingThreadId
  if (ownerMembershipId && ownerUserId) {
    try {
      const nowIso = new Date().toISOString()
      if (!threadId) {
        const threadTitle = validated.title ?? deriveAskThreadTitle(validated.prompt)
        const { data: createdThread } = await service
          .from('assistant_threads')
          .insert({
            org_id: orgId,
            owner_membership_id: ownerMembershipId,
            created_by: ownerUserId,
            updated_by: ownerUserId,
            title: threadTitle,
            last_message_at: nowIso,
          })
          .select('id')
          .single()
        if (createdThread?.id) {
          threadId = createdThread.id
          nextPosition = 0
        }
      } else {
        await service
          .from('assistant_threads')
          .update({ last_message_at: nowIso, updated_by: ownerUserId })
          .eq('id', threadId)
          .eq('org_id', orgId)
      }

      if (threadId) {
        const runKey = crypto.randomUUID()
        const persistedPrompt = `[External agent request]\n\n${userPrompt.slice(0, 20000)}`
        await service.from('assistant_messages').insert([
          {
            org_id: orgId,
            thread_id: threadId,
            owner_membership_id: ownerMembershipId,
            message_key: `ask-prompt-${runKey}`,
            role: 'user',
            parts: [{ type: 'text', text: persistedPrompt }] as unknown as Json,
            position: nextPosition,
            updated_at: nowIso,
          },
          {
            org_id: orgId,
            thread_id: threadId,
            owner_membership_id: ownerMembershipId,
            message_key: `ask-reply-${runKey}`,
            role: 'assistant',
            parts: [{ type: 'text', text: replyText }] as unknown as Json,
            position: nextPosition + 1,
            updated_at: nowIso,
          },
        ])
      }
    } catch (err) {
      console.error('Failed to persist ask_ai_assistant thread messages', {
        request_id: requestId,
        message: err instanceof Error ? err.message : 'unknown',
      })
    }
  }

  // Link any sent Agent Email runs back to the Assistant thread.
  if (threadId && emailsSent.length > 0) {
    const emailRunIds = emailsSent
      .map((e) => e.email_run_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    if (emailRunIds.length > 0) {
      try {
        await service
          .from('org_agent_email_runs')
          .update({ assistant_thread_id: threadId })
          .eq('org_id', orgId)
          .in('id', emailRunIds)
      } catch {
        // Best-effort link.
      }
    }
  }

  // Create an in-app bell notification whenever an email was sent.
  let notificationSent = false
  if (ownerMembershipId && emailsSent.length > 0) {
    for (const sent of emailsSent) {
      try {
        const recipientsLabel = sent.to.length > 0 ? sent.to.join(', ') : 'recipient'
        const title = `Agent emailed ${recipientsLabel}`.slice(0, 200)
        const body = `Subject: ${sent.subject}`.slice(0, 500)
        const { error: notifError } = await service.rpc('create_assistant_email_notification', {
          p_org_id: orgId,
          p_recipient_membership_id: ownerMembershipId,
          p_source_id: sent.email_run_id ?? crypto.randomUUID(),
          p_title: title,
          p_body: body,
          p_payload: {
            ...(threadId ? { thread_id: threadId } : {}),
            ...(sent.email_run_id ? { email_run_id: sent.email_run_id } : {}),
            to: sent.to,
            cc: sent.cc,
            subject: sent.subject,
          } as unknown as Json,
        })
        if (!notifError) {
          notificationSent = true
        }
      } catch {
        // Best-effort notification.
      }
    }
  }

  return {
    reply: replyText,
    thread_id: threadId,
    thread_url: buildAppThreadUrl(threadId),
    emails_sent: emailsSent,
    tool_calls_used: uniqueTools,
    blocked_tools: uniqueBlocked,
    notification_sent: notificationSent,
  }
}
