/**
 * Autonomous inbound email reaction runner for the Headquarters Agent mailbox.
 *
 * Security invariants:
 * 1. Only active organisation members (verified via `resolve_org_member_by_email`)
 *    can trigger the agent by email. Non-members, self-emails, auto-responders,
 *    and mailing-list/bulk headers are logged as `ignored` and never replied to.
 * 2. Every tool call runs with the verified member's exact role permissions
 *    (`filterToolsForAuth`), AND all high-impact/financial/external/destructive
 *    tools (`AUTONOMOUS_BLOCKED_TOOLS`) are stripped so the agent can only read
 *    CRM data and perform safe reversible writes (tasks, drafts, timeline notes).
 * 3. Replies are sent solely back to the authenticated sender with
 *    `Auto-Submitted: auto-replied`, `In-Reply-To`, and `References`.
 * 4. Every interaction is recorded in `org_agent_email_runs` and saved as a
 *    private `assistant_threads` conversation owned by the sender so they can
 *    continue or approve sensitive follow-ups inside Headquarters.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from './database.ts'
import {
  type ImapSecurity,
  ImapSyncError,
  type InboundImapMessage,
  isSyntheticImapHost,
  runImapInboxSync,
} from './imap-inbound.ts'
import {
  formatAgentFromHeader,
  type OrgAgentEmailCredentialRow,
  readOrgAgentEmailCredentials,
  resolveOrgAgentEmailAuth,
} from './org-agent-email-credentials.ts'
import {
  generateOutboundMessageId,
  replySubject,
  sendSmtpMail,
  SmtpSendError,
} from './smtp-outbound.ts'
import {
  type AiProviderName,
  DEFAULT_MODELS,
  isAiCompletionStubMode,
  shouldStubAiCompletion,
} from '../api-v1/ai-provider.ts'
import { callTool, listMcpTools, type McpAuth } from '../api-v1/mcp.ts'
import { filterToolsForAuth, type McpToolDef } from '../api-v1/mcp-extended.ts'

type DatabaseClient = SupabaseClient<Database>
type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

export const AUTONOMOUS_BLOCKED_TOOLS = new Set<string>([
  'send_invoice',
  'void_invoice',
  'send_quote',
  'accept_quote',
  'reject_quote',
  'create_payment',
  'allocate_payment',
  'reverse_payment',
  'compose_entity_email',
  'reply_email',
  'send_agent_email',
  'launch_campaign',
  'cancel_campaign',
  'convert_lead',
  'delete_card',
  'delete_email_template',
  'delete_tag',
])

const MAX_INBOUND_PER_CYCLE = 5
const MAX_INBOUND_PER_HOUR_PER_ORG = 20
const MAX_TOOL_STEPS = 6
const MAX_TOOL_RESULT_CHARS = 12_000
const LLM_TIMEOUT_MS = 45_000

const AUTOMATED_SENDER_PATTERNS = [
  /^mailer-daemon@/i,
  /^postmaster@/i,
  /^no-?reply@/i,
  /^do-?not-?reply@/i,
  /^bounce[s+]?@/i,
  /^notifications?@/i,
]

export type InboundSkipReason =
  | 'self_email'
  | 'auto_submitted'
  | 'automated_sender'
  | 'sender_not_org_member'
  | 'rate_limited'
  | 'ai_not_configured'

export interface MatchedOrgMember {
  membership_id: string
  user_id: string
  role: MembershipRole
  display_name: string
  email: string
}

export interface AgentEmailSyncCycleResult {
  claimed: boolean
  scanned: number
  replied: number
  ignored: number
  failed: number
  error_code: string | null
  error_message: string | null
}

/**
 * Pure pre-filter for loop prevention and automated mail suppression.
 * Returns `null` if the message may proceed to org-member verification.
 */
export function classifyInboundSuppression(
  message: Pick<
    InboundImapMessage,
    'from_address' | 'auto_submitted' | 'precedence' | 'list_id'
  >,
  agentAddresses: { email_address: string; reply_to?: string | null },
): InboundSkipReason | null {
  const sender = message.from_address.trim().toLowerCase()
  if (!sender || !sender.includes('@')) return 'automated_sender'

  const selfSet = new Set<string>([agentAddresses.email_address.trim().toLowerCase()])
  if (agentAddresses.reply_to?.trim()) {
    selfSet.add(agentAddresses.reply_to.trim().toLowerCase())
  }
  if (selfSet.has(sender)) return 'self_email'

  const autoSub = message.auto_submitted?.trim().toLowerCase() ?? ''
  if (autoSub && autoSub !== 'no') return 'auto_submitted'

  const prec = message.precedence?.trim().toLowerCase() ?? ''
  if (prec === 'bulk' || prec === 'junk' || prec === 'list' || prec === 'auto_reply') {
    return 'auto_submitted'
  }

  if (message.list_id && message.list_id.trim().length > 0) {
    return 'auto_submitted'
  }

  if (AUTOMATED_SENDER_PATTERNS.some((pattern) => pattern.test(sender))) {
    return 'automated_sender'
  }

  return null
}

/**
 * Selects the safe tool list allowed for autonomous email execution for a
 * verified member: respects their org role via `filterToolsForAuth` AND
 * strips all sensitive/financial/external/destructive tools.
 */
export function filterAutonomousEmailTools(
  allTools: McpToolDef[],
  auth: McpAuth,
): McpToolDef[] {
  return filterToolsForAuth(allTools, auth).filter(
    (tool) => !AUTONOMOUS_BLOCKED_TOOLS.has(tool.name),
  )
}

/**
 * Normalizes MCP JSON Schema definitions so OpenAI, OpenRouter, Anthropic, and
 * Google Gemini all accept them cleanly.
 */
function sanitizeSchemaNode(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { type: 'object', properties: {} }
  }
  const input = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (key === 'type' && Array.isArray(value)) {
      const nonNull = value.filter((v): v is string => typeof v === 'string' && v !== 'null')
      out.type = nonNull[0] ?? 'string'
      continue
    }
    if (key === 'enum' && Array.isArray(value)) {
      const cleaned = value.filter((v) => v !== null)
      if (cleaned.length > 0) out.enum = cleaned
      continue
    }
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(value as Record<string, unknown>)) {
        props[pk] = sanitizeSchemaNode(pv)
      }
      out.properties = props
      continue
    }
    if (key === 'items' && value && typeof value === 'object' && !Array.isArray(value)) {
      out.items = sanitizeSchemaNode(value)
      continue
    }
    if (key === 'additionalProperties' && value && typeof value === 'object' && !Array.isArray(value)) {
      out.additionalProperties = sanitizeSchemaNode(value)
      continue
    }
    out[key] = value
  }
  if (out.type === 'array' && !out.items) {
    out.items = { type: 'object', additionalProperties: true }
  }
  return out
}

function compactToolResultText(result: Record<string, unknown>): string {
  if (Array.isArray(result.content)) {
    const textPart = result.content.find(
      (item) =>
        item &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'text' &&
        typeof (item as { text?: unknown }).text === 'string',
    ) as { text: string } | undefined
    if (textPart) {
      let text = textPart.text.trim()
      try {
        text = JSON.stringify(JSON.parse(text))
      } catch {
        // Keep raw text.
      }
      return text.length > MAX_TOOL_RESULT_CHARS
        ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}… [truncated]`
        : text
    }
  }
  const fallback = JSON.stringify(result)
  return fallback.length > MAX_TOOL_RESULT_CHARS
    ? `${fallback.slice(0, MAX_TOOL_RESULT_CHARS)}… [truncated]`
    : fallback
}

interface LlmToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

interface LlmTurnResult {
  text: string
  toolCalls: LlmToolCall[]
  rawAssistantMessage: unknown
}

type ProviderConfig = {
  provider: AiProviderName
  model: string
  apiKey: string
}

async function resolveOrgAiKeyForService(
  service: DatabaseClient,
  orgId: string,
): Promise<ProviderConfig | null> {
  const { data: integrations, error } = await service
    .from('integrations')
    .select('type,config,status,updated_at')
    .eq('org_id', orgId)
    .eq('status', 'active')
    .is('deleted_at', null)
    .in('type', ['ai_openai', 'ai_anthropic', 'ai_google', 'ai_openrouter'])
    .order('updated_at', { ascending: false })
    .limit(4)

  if (error || !integrations || integrations.length === 0) return null

  const active = integrations[0]
  const rawProvider = typeof active.type === 'string' && active.type.startsWith('ai_')
    ? active.type.slice(3)
    : ''
  if (
    rawProvider !== 'openai' &&
    rawProvider !== 'anthropic' &&
    rawProvider !== 'google' &&
    rawProvider !== 'openrouter'
  ) {
    return null
  }
  const provider: AiProviderName = rawProvider

  const { data: creds, error: credError } = await service.rpc('read_ai_integration_credentials', {
    p_org_id: orgId,
    p_provider: provider,
  })
  if (credError || !creds || typeof creds !== 'object' || Array.isArray(creds)) return null
  const apiKey = (creds as Record<string, unknown>).api_key
  if (typeof apiKey !== 'string' || !apiKey.trim()) return null

  const configObj =
    active.config && typeof active.config === 'object' && !Array.isArray(active.config)
      ? (active.config as Record<string, unknown>)
      : null
  const configuredModel = typeof configObj?.model === 'string' ? configObj.model.trim() : ''
  const model = configuredModel || DEFAULT_MODELS[provider]

  return { provider, model, apiKey: apiKey.trim() }
}

function safeParseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Fallback to empty object.
    }
  }
  return {}
}

async function callOpenAiCompatibleTurn(
  config: ProviderConfig,
  systemPrompt: string,
  messages: unknown[],
  tools: McpToolDef[],
  fetchImpl: typeof fetch,
): Promise<LlmTurnResult> {
  const url = config.provider === 'openrouter'
    ? 'https://openrouter.ai/api/v1/chat/completions'
    : 'https://api.openai.com/v1/chat/completions'
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
    ...(config.provider === 'openrouter'
      ? { 'HTTP-Referer': 'https://headquarters.local', 'X-Title': 'Headquarters' }
      : {}),
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      ...(tools.length > 0
        ? {
          tools: tools.map((t) => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: sanitizeSchemaNode(t.inputSchema),
            },
          })),
        }
        : {}),
    }),
  })
  const raw = await response.text()
  if (!response.ok) {
    throw new Error(`${config.provider} HTTP ${response.status}: ${raw.slice(0, 300)}`)
  }
  const parsed = JSON.parse(raw) as {
    choices?: Array<{
      message?: {
        role?: string
        content?: string | null
        tool_calls?: Array<{
          id?: string
          type?: string
          function?: { name?: string; arguments?: string }
        }>
      }
    }>
  }
  const msg = parsed.choices?.[0]?.message ?? {}
  const toolCalls: LlmToolCall[] = (msg.tool_calls ?? [])
    .filter((tc) => typeof tc.function?.name === 'string' && tc.function.name.trim())
    .map((tc, i) => ({
      id: tc.id || `call_${i}_${crypto.randomUUID().slice(0, 8)}`,
      name: tc.function!.name!,
      args: safeParseArgs(tc.function?.arguments),
    }))
  return {
    text: typeof msg.content === 'string' ? msg.content.trim() : '',
    toolCalls,
    rawAssistantMessage: {
      role: 'assistant',
      content: msg.content ?? null,
      ...(toolCalls.length > 0
        ? {
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          })),
        }
        : {}),
    },
  }
}

async function callAnthropicTurn(
  config: ProviderConfig,
  systemPrompt: string,
  messages: unknown[],
  tools: McpToolDef[],
  fetchImpl: typeof fetch,
): Promise<LlmTurnResult> {
  const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    body: JSON.stringify({
      model: config.model,
      max_tokens: 2048,
      system: systemPrompt,
      messages,
      ...(tools.length > 0
        ? {
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: sanitizeSchemaNode(t.inputSchema),
          })),
        }
        : {}),
    }),
  })
  const raw = await response.text()
  if (!response.ok) {
    throw new Error(`anthropic HTTP ${response.status}: ${raw.slice(0, 300)}`)
  }
  const parsed = JSON.parse(raw) as {
    content?: Array<
      | { type: 'text'; text?: string }
      | { type: 'tool_use'; id?: string; name?: string; input?: unknown }
    >
  }
  const blocks = Array.isArray(parsed.content) ? parsed.content : []
  const text = blocks
    .filter((b): b is { type: 'text'; text?: string } => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n')
    .trim()
  const toolCalls: LlmToolCall[] = blocks
    .filter((b): b is { type: 'tool_use'; id?: string; name?: string; input?: unknown } =>
      b.type === 'tool_use' && typeof b.name === 'string'
    )
    .map((b, i) => ({
      id: b.id || `toolu_${i}_${crypto.randomUUID().slice(0, 8)}`,
      name: b.name!,
      args: safeParseArgs(b.input),
    }))
  return {
    text,
    toolCalls,
    rawAssistantMessage: { role: 'assistant', content: blocks },
  }
}

async function callGoogleTurn(
  config: ProviderConfig,
  systemPrompt: string,
  contents: unknown[],
  tools: McpToolDef[],
  fetchImpl: typeof fetch,
): Promise<LlmTurnResult> {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': config.apiKey,
    },
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      ...(tools.length > 0
        ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: sanitizeSchemaNode(t.inputSchema),
              })),
            },
          ],
        }
        : {}),
    }),
  })
  const raw = await response.text()
  if (!response.ok) {
    throw new Error(`google HTTP ${response.status}: ${raw.slice(0, 300)}`)
  }
  const parsed = JSON.parse(raw) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string
          functionCall?: { name?: string; args?: unknown }
        }>
      }
    }>
  }
  const parts = parsed.candidates?.[0]?.content?.parts ?? []
  const text = parts
    .filter((p) => typeof p.text === 'string')
    .map((p) => p.text!)
    .join('\n')
    .trim()
  const toolCalls: LlmToolCall[] = parts
    .filter((p) => p.functionCall && typeof p.functionCall.name === 'string')
    .map((p, i) => ({
      id: `gcall_${i}_${crypto.randomUUID().slice(0, 8)}`,
      name: p.functionCall!.name!,
      args: safeParseArgs(p.functionCall!.args),
    }))
  return {
    text,
    toolCalls,
    rawAssistantMessage: { role: 'model', parts },
  }
}

export interface RunAgentEmailPromptOptions {
  providerConfig: ProviderConfig
  systemPrompt: string
  userPrompt: string
  tools: McpToolDef[]
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  fetchImpl?: typeof fetch
  maxSteps?: number
}

export interface RunAgentEmailPromptResult {
  replyText: string
  toolCallsUsed: string[]
  blockedTools: string[]
}

/**
 * Runs a bounded multi-step tool-calling loop across any configured AI provider
 * and returns a clean plain-text email reply.
 */
export async function runAgentEmailPromptLoop(
  options: RunAgentEmailPromptOptions,
): Promise<RunAgentEmailPromptResult> {
  const { providerConfig, systemPrompt, userPrompt, tools, executeTool } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const maxSteps = Math.min(Math.max(options.maxSteps ?? MAX_TOOL_STEPS, 1), 8)
  const toolCallsUsed: string[] = []
  const blockedTools: string[] = []

  if (isAiCompletionStubMode() || shouldStubAiCompletion(providerConfig.apiKey)) {
    return {
      replyText:
        `Hello,\n\nI received your email in stub mode and checked your request:\n"${userPrompt.slice(0, 200)}"\n\nBest regards,\nHeadquarters Assistant`,
      toolCallsUsed,
      blockedTools,
    }
  }

  const allowedToolNames = new Set(tools.map((t) => t.name))
  const history: unknown[] = providerConfig.provider === 'google'
    ? [{ role: 'user', parts: [{ text: userPrompt }] }]
    : [{ role: 'user', content: userPrompt }]

  let finalText = ''

  for (let step = 0; step < maxSteps; step++) {
    const turn = providerConfig.provider === 'anthropic'
      ? await callAnthropicTurn(providerConfig, systemPrompt, history, tools, fetchImpl)
      : providerConfig.provider === 'google'
      ? await callGoogleTurn(providerConfig, systemPrompt, history, tools, fetchImpl)
      : await callOpenAiCompatibleTurn(providerConfig, systemPrompt, history, tools, fetchImpl)

    if (turn.text) finalText = turn.text
    if (turn.toolCalls.length === 0) break

    history.push(turn.rawAssistantMessage)

    const toolResults: Array<{ id: string; name: string; content: string }> = []
    for (const call of turn.toolCalls) {
      if (AUTONOMOUS_BLOCKED_TOOLS.has(call.name) || !allowedToolNames.has(call.name)) {
        blockedTools.push(call.name)
        toolResults.push({
          id: call.id,
          name: call.name,
          content: JSON.stringify({
            error:
              `Tool "${call.name}" requires interactive user approval inside Headquarters and cannot run autonomously over email. Tell the user what needs approval and invite them to confirm it in the Headquarters AI Assistant.`,
          }),
        })
        continue
      }

      toolCallsUsed.push(call.name)
      try {
        const res = await executeTool(call.name, call.args)
        toolResults.push({
          id: call.id,
          name: call.name,
          content: compactToolResultText(res),
        })
      } catch (err) {
        toolResults.push({
          id: call.id,
          name: call.name,
          content: JSON.stringify({
            error: err instanceof Error ? err.message : 'Tool execution failed',
          }),
        })
      }
    }

    if (providerConfig.provider === 'anthropic') {
      history.push({
        role: 'user',
        content: toolResults.map((r) => ({
          type: 'tool_result',
          tool_use_id: r.id,
          content: r.content,
        })),
      })
    } else if (providerConfig.provider === 'google') {
      history.push({
        role: 'user',
        parts: toolResults.map((r) => ({
          functionResponse: {
            name: r.name,
            response: { name: r.name, content: r.content },
          },
        })),
      })
    } else {
      for (const r of toolResults) {
        history.push({
          role: 'tool',
          tool_call_id: r.id,
          content: r.content,
        })
      }
    }
  }

  if (!finalText) {
    finalText =
      'I reviewed your email and ran the requested lookups, but did not produce a final summary. Please open this thread in the Headquarters AI Assistant to continue.'
  }

  return { replyText: finalText, toolCallsUsed, blockedTools }
}

export interface AgentEmailOrgInfo {
  name: string
  currency: string
  timezone: string
  legalName?: string | null
  websiteUrl?: string | null
  phone?: string | null
  billingEmail?: string | null
  address?: string | null
  countryCode?: string | null
  businessSummary?: string | null
}

function cleanOrgText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function formatOrgAddressLine(row: Record<string, unknown>): string | null {
  const parts = [
    row.address_line1,
    row.address_line2,
    row.city,
    row.region,
    row.postal_code,
    row.country_code,
  ]
    .map((value) => cleanOrgText(value))
    .filter((value): value is string => value !== null)
  return parts.length > 0 ? parts.join(', ') : null
}

export function buildInboundEmailSystemPrompt(ctx: {
  orgName: string
  currency: string
  timezone: string
  orgProfile?: Omit<AgentEmailOrgInfo, 'name' | 'currency' | 'timezone'> | null
  sender: MatchedOrgMember
  customInstructions: string | null
}): string {
  const today = new Date().toISOString().slice(0, 10)
  const profileLines: string[] = []
  const profile = ctx.orgProfile
  if (
    profile?.legalName &&
    profile.legalName.trim().toLowerCase() !== ctx.orgName.trim().toLowerCase()
  ) {
    profileLines.push(`Legal name: ${profile.legalName.trim()}.`)
  }
  if (profile?.websiteUrl?.trim()) profileLines.push(`Website: ${profile.websiteUrl.trim()}.`)
  if (profile?.phone?.trim()) profileLines.push(`Phone: ${profile.phone.trim()}.`)
  if (profile?.billingEmail?.trim()) {
    profileLines.push(`Billing email: ${profile.billingEmail.trim()}.`)
  }
  if (profile?.address?.trim()) {
    profileLines.push(`Address: ${profile.address.trim()}.`)
  } else if (profile?.countryCode?.trim()) {
    profileLines.push(`Country: ${profile.countryCode.trim()}.`)
  }

  const lines = [
    `You are the AI Business Assistant for ${ctx.orgName} inside Headquarters, responding to an email sent by verified team member ${ctx.sender.display_name} (${ctx.sender.email}, role: ${ctx.sender.role}).`,
    `Today's date (UTC): ${today}. Default currency: ${ctx.currency}. Timezone: ${ctx.timezone}.`,
    ...(profileLines.length > 0 ? [profileLines.join(' ')] : []),
    `Sender membership_id: ${ctx.sender.membership_id}.`,
    ...(profile?.businessSummary?.trim()
      ? ['', `About this organisation:`, profile.businessSummary.trim()]
      : []),
    ``,
    `Email reply rules:`,
    `1. Reply in clean, concise plain text suitable for email (no JSON-render \`\`\`spec blocks or raw markdown tables).`,
    `2. Use your available CRM tools to look up live facts before answering — never guess figures, dates, or names.`,
    `3. You may perform safe reversible actions allowed by your tools (such as creating/updating tasks, timeline notes, or draft records) when clearly requested by the team member.`,
    `4. High-impact external, financial-final, or destructive actions (sending invoices/quotes/emails, recording/allocating/reversing payments, voiding invoices, deleting records, converting leads, launching campaigns) are disabled over email. If the sender asks for one, prepare any helpful read/draft details and clearly note that they can approve and run the action in their Headquarters AI Assistant thread.`,
    ...(ctx.customInstructions ? ['', `Organisation instructions:`, ctx.customInstructions] : []),
  ]
  return lines.join('\n')
}

async function saveInboundAssistantThread(
  service: DatabaseClient,
  orgId: string,
  sender: MatchedOrgMember,
  inboundSubject: string,
  inboundBody: string,
  replyText: string,
): Promise<string | null> {
  try {
    const title = `Email: ${(inboundSubject || '(no subject)').trim()}`.slice(0, 200)
    const { data: thread, error: threadError } = await service
      .from('assistant_threads')
      .insert({
        org_id: orgId,
        owner_membership_id: sender.membership_id,
        created_by: sender.user_id,
        updated_by: sender.user_id,
        title,
        last_message_at: new Date().toISOString(),
      })
      .select('id')
      .single()

    if (threadError || !thread?.id) return null

    const userText = `Subject: ${inboundSubject || '(no subject)'}\n\n${inboundBody.slice(0, 8000)}`
    const nowIso = new Date().toISOString()
    await service.from('assistant_messages').insert([
      {
        org_id: orgId,
        thread_id: thread.id,
        owner_membership_id: sender.membership_id,
        message_key: `email-in-${crypto.randomUUID()}`,
        role: 'user',
        parts: [{ type: 'text', text: userText }] as unknown as Json,
        position: 0,
        updated_at: nowIso,
      },
      {
        org_id: orgId,
        thread_id: thread.id,
        owner_membership_id: sender.membership_id,
        message_key: `email-out-${crypto.randomUUID()}`,
        role: 'assistant',
        parts: [{ type: 'text', text: replyText }] as unknown as Json,
        position: 1,
        updated_at: nowIso,
      },
    ])
    return thread.id
  } catch {
    return null
  }
}

function serviceRoleClient(): DatabaseClient {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) {
    throw new Error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing')
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function processSingleInboundMessage(
  service: DatabaseClient,
  creds: OrgAgentEmailCredentialRow,
  orgInfo: AgentEmailOrgInfo,
  message: InboundImapMessage,
): Promise<'replied' | 'ignored' | 'failed' | 'duplicate'> {
  const senderEmail = message.from_address.trim().toLowerCase()
  const providerMessageId = message.provider_message_id.trim()

  // Claim deduplication row first so concurrent retries never double-reply.
  const { data: runRow, error: insertError } = await service
    .from('org_agent_email_runs')
    .insert({
      org_id: creds.org_id,
      account_id: creds.id,
      direction: 'inbound',
      provider_message_id: providerMessageId,
      in_reply_to_message_id: providerMessageId,
      sender_email: senderEmail || null,
      recipient_emails: [creds.email_address],
      subject: message.subject.slice(0, 300),
      status: 'processing',
    })
    .select('id')
    .single()

  if (insertError || !runRow) {
    if (insertError?.code === '23505') return 'duplicate'
    throw new Error(
      `Failed to create agent email run: ${insertError?.code ?? insertError?.message ?? 'no row'}`,
    )
  }

  const runId = runRow.id

  const finishRun = async (patch: Database['public']['Tables']['org_agent_email_runs']['Update']) => {
    const completedAt = new Date().toISOString()
    const { error } = await service
      .from('org_agent_email_runs')
      .update({ ...patch, completed_at: completedAt })
      .eq('id', runId)
    if (error && 'body_preview' in patch) {
      const { body_preview: _drop, ...fallbackPatch } = patch
      await service
        .from('org_agent_email_runs')
        .update({ ...fallbackPatch, completed_at: completedAt })
        .eq('id', runId)
    }
  }

  try {
    const suppression = classifyInboundSuppression(message, creds)
    if (suppression) {
      await finishRun({ status: 'ignored', ignore_reason: suppression })
      return 'ignored'
    }

    const { data: matchedRaw, error: matchError } = await service.rpc(
      'resolve_org_member_by_email',
      { p_org_id: creds.org_id, p_email: senderEmail },
    )
    if (matchError) {
      throw new Error(`Member lookup failed: ${matchError.code ?? matchError.message}`)
    }
    if (!matchedRaw || typeof matchedRaw !== 'object') {
      await finishRun({ status: 'ignored', ignore_reason: 'sender_not_org_member' })
      return 'ignored'
    }
    const sender = matchedRaw as unknown as MatchedOrgMember

    // Per-org hourly rate limit against runaway email loops / spend.
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { count: recentCount } = await service
      .from('org_agent_email_runs')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', creds.org_id)
      .eq('direction', 'inbound')
      .eq('status', 'replied')
      .gte('created_at', oneHourAgo)

    if ((recentCount ?? 0) >= MAX_INBOUND_PER_HOUR_PER_ORG) {
      await finishRun({
        status: 'ignored',
        ignore_reason: 'rate_limited',
        matched_membership_id: sender.membership_id,
        matched_role: sender.role,
      })
      return 'ignored'
    }

    const aiConfig = await resolveOrgAiKeyForService(service, creds.org_id)
    if (!aiConfig) {
      await finishRun({
        status: 'ignored',
        ignore_reason: 'ai_not_configured',
        matched_membership_id: sender.membership_id,
        matched_role: sender.role,
      })
      return 'ignored'
    }

    const mcpAuth: McpAuth = {
      db: service,
      userId: sender.user_id,
      membership: { id: sender.membership_id, role: sender.role },
      orgId: creds.org_id,
      actorType: 'api_key',
      apiKeyId: null,
    }
    const allowedTools = filterAutonomousEmailTools(listMcpTools(), mcpAuth)

    const systemPrompt = buildInboundEmailSystemPrompt({
      orgName: orgInfo.name,
      currency: orgInfo.currency,
      timezone: orgInfo.timezone,
      orgProfile: {
        legalName: orgInfo.legalName,
        websiteUrl: orgInfo.websiteUrl,
        phone: orgInfo.phone,
        billingEmail: orgInfo.billingEmail,
        address: orgInfo.address,
        countryCode: orgInfo.countryCode,
        businessSummary: orgInfo.businessSummary,
      },
      sender,
      customInstructions: creds.inbound_instructions,
    })

    const userPrompt = [
      `From: ${sender.display_name} <${sender.email}>`,
      `Subject: ${message.subject || '(no subject)'}`,
      ``,
      message.body_text.trim().slice(0, 12_000) || '(empty email body)',
    ].join('\n')

    const { replyText, toolCallsUsed, blockedTools } = await runAgentEmailPromptLoop({
      providerConfig: aiConfig,
      systemPrompt,
      userPrompt,
      tools: allowedTools,
      executeTool: (name, args) =>
        callTool(mcpAuth, name, args, `agent-email-${runId.slice(0, 8)}`),
    })

    const resolvedAuth = await resolveOrgAgentEmailAuth(service, creds.org_id, creds)
    if (!resolvedAuth) {
      throw new Error('Agent SMTP credentials are not configured')
    }

    const outboundMessageId = generateOutboundMessageId(creds.email_address)
    await sendSmtpMail({
      host: creds.smtp_host,
      port: creds.smtp_port,
      security: creds.smtp_security,
      auth: resolvedAuth.smtpAuth,
      from: formatAgentFromHeader(creds),
      to: sender.email,
      replyTo: creds.reply_to ?? creds.email_address,
      autoSubmitted: 'auto-replied',
      subject: replySubject(message.subject),
      bodyText: replyText,
      messageId: outboundMessageId,
      inReplyTo: providerMessageId,
      references: message.provider_thread_id || providerMessageId,
    })

    const threadId = await saveInboundAssistantThread(
      service,
      creds.org_id,
      sender,
      message.subject,
      message.body_text,
      replyText,
    )

    await finishRun({
      status: 'replied',
      matched_membership_id: sender.membership_id,
      matched_role: sender.role,
      outbound_message_id: outboundMessageId,
      recipient_emails: [sender.email],
      body_preview: replyText.trim().slice(0, 1000) || null,
      tool_calls_used: [...new Set(toolCallsUsed)],
      blocked_tools: [...new Set(blockedTools)],
      assistant_thread_id: threadId,
    })
    return 'replied'
  } catch (err) {
    const messageText = err instanceof SmtpSendError
      ? `${err.code}: ${err.message}`
      : err instanceof Error
      ? err.message
      : 'Inbound agent email processing failed'
    await finishRun({
      status: 'failed',
      error_message: messageText.slice(0, 500),
    })
    return 'failed'
  }
}

/**
 * Claims a sync lease for an active inbound-enabled agent mailbox, fetches new
 * IMAP messages since the stored UID cursor, and reacts to emails from active
 * organisation members.
 */
export async function runAgentEmailSyncCycle(
  accountId: string,
  holder: string,
): Promise<AgentEmailSyncCycleResult> {
  const service = serviceRoleClient()
  const { data: claim, error: claimError } = await service.rpc('claim_agent_email_sync_lease', {
    p_account_id: accountId,
    p_holder: holder,
    p_lease_seconds: 120,
  })
  if (claimError || !claim || typeof claim !== 'object') {
    return {
      claimed: false,
      scanned: 0,
      replied: 0,
      ignored: 0,
      failed: 0,
      error_code: 'lease_error',
      error_message: claimError?.message ?? 'Could not claim sync lease',
    }
  }
  const claimed = claim as Record<string, unknown>
  if (claimed.claimed !== true) {
    return {
      claimed: false,
      scanned: 0,
      replied: 0,
      ignored: 0,
      failed: 0,
      error_code: String(claimed.reason ?? 'not_claimed'),
      error_message: null,
    }
  }

  const orgId = String(claimed.org_id ?? '')
  let uidvalidity: number | null = claimed.sync_uidvalidity == null
    ? null
    : Number(claimed.sync_uidvalidity)
  let highUid: number | null = claimed.sync_high_uid == null ? null : Number(claimed.sync_high_uid)
  let catchupComplete = claimed.sync_catchup_complete === true
  let scanned = 0
  let replied = 0
  let ignored = 0
  let failed = 0
  let errorCode: string | null = null
  let errorMessage: string | null = null

  try {
    const creds = await readOrgAgentEmailCredentials(service, orgId)
    const resolvedAuth = creds ? await resolveOrgAgentEmailAuth(service, orgId, creds) : null
    if (!creds || !creds.inbound_enabled || !creds.imap_host || !creds.imap_port) {
      errorCode = 'imap_not_configured'
      errorMessage = 'Inbound IMAP settings are incomplete'
    } else if (!resolvedAuth?.imapAuth) {
      errorCode = 'credentials_missing'
      errorMessage = 'IMAP credentials are missing'
    } else if (isSyntheticImapHost(creds.imap_host)) {
      // Synthetic host short-circuit for automated tests & staging proofs.
      catchupComplete = true
      uidvalidity = uidvalidity ?? 1
    } else {
      const baseOrgSelect =
        'name,legal_name,default_currency,timezone,website_url,phone,billing_email,address_line1,address_line2,city,region,postal_code,country_code'
      let { data: orgRow, error: orgError } = await service
        .from('organisations')
        .select(`${baseOrgSelect},business_summary`)
        .eq('id', orgId)
        .maybeSingle()

      if (orgError) {
        const fallback = await service
          .from('organisations')
          .select(baseOrgSelect)
          .eq('id', orgId)
          .maybeSingle()
        orgRow = fallback.data as typeof orgRow
      }

      const orgRecord = (orgRow ?? {}) as Record<string, unknown>
      const orgInfo: AgentEmailOrgInfo = {
        name: cleanOrgText(orgRecord.name) ?? 'Your Organisation',
        currency: cleanOrgText(orgRecord.default_currency) ?? 'GBP',
        timezone: cleanOrgText(orgRecord.timezone) ?? 'UTC',
        legalName: cleanOrgText(orgRecord.legal_name),
        websiteUrl: cleanOrgText(orgRecord.website_url),
        phone: cleanOrgText(orgRecord.phone),
        billingEmail: cleanOrgText(orgRecord.billing_email),
        address: formatOrgAddressLine(orgRecord),
        countryCode: cleanOrgText(orgRecord.country_code),
        businessSummary: cleanOrgText(orgRecord.business_summary),
      }

      const imapSecurity: ImapSecurity = creds.imap_security
      const syncResult = await runImapInboxSync({
        host: creds.imap_host,
        port: creds.imap_port,
        security: imapSecurity,
        auth: resolvedAuth.imapAuth,
        lookbackDays: 2,
        maxMessages: MAX_INBOUND_PER_CYCLE,
        maxBodyBytes: 65_536,
        cursor: {
          uidvalidity,
          highUid,
          lowUid: null,
          catchupComplete,
        },
      })

      uidvalidity = syncResult.uidvalidity
      highUid = syncResult.cursor.highUid
      catchupComplete = syncResult.cursor.catchupComplete

      // On the very first sync of an existing inbox, advance the high-water UID
      // without retroactively replying to historical emails.
      const isInitialBaseline = claimed.sync_high_uid == null && claimed.sync_catchup_complete !== true
      if (!isInitialBaseline) {
        for (const msg of syncResult.messages.slice(0, MAX_INBOUND_PER_CYCLE)) {
          scanned++
          const outcome = await processSingleInboundMessage(service, creds, orgInfo, msg)
          if (outcome === 'replied') replied++
          else if (outcome === 'ignored') ignored++
          else if (outcome === 'failed') failed++
        }
      }
    }
  } catch (err) {
    if (err instanceof ImapSyncError) {
      errorCode = err.code
      errorMessage = err.message
    } else {
      errorCode = 'sync_failed'
      errorMessage = err instanceof Error ? err.message : 'Agent email sync failed'
    }
  } finally {
    await service.rpc('release_agent_email_sync_lease', {
      p_account_id: accountId,
      p_holder: holder,
      p_uidvalidity: uidvalidity,
      p_high_uid: highUid,
      p_catchup_complete: catchupComplete,
      p_error_code: errorCode,
      p_error_message: errorMessage,
    })
  }

  return {
    claimed: true,
    scanned,
    replied,
    ignored,
    failed,
    error_code: errorCode,
    error_message: errorMessage,
  }
}
