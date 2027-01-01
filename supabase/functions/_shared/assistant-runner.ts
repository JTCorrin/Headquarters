/**
 * Shared autonomous AI Assistant runner used by both:
 * 1. Inbound Agent Email reactions (`agent-email-runner.ts`)
 * 2. Scheduled AI Assistant jobs (`assistant-job-runner.ts`)
 *
 * Security invariants:
 * - Every tool call runs with the verified org member's live role via `filterToolsForAuth`.
 * - High-impact external, financial-final, destructive, and recursive-scheduling tools
 *   (`AUTONOMOUS_BLOCKED_TOOLS`) are stripped so autonomous runs can only read CRM data
 *   and perform safe reversible writes (tasks, timeline notes, draft records, documents/folders).
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.ts'
import {
  type AiProviderName,
  DEFAULT_MODELS,
  isAiCompletionStubMode,
  shouldStubAiCompletion,
} from '../api-v1/ai-provider.ts'
import type { McpAuth } from '../api-v1/mcp.ts'
import { filterToolsForAuth, type McpToolDef } from '../api-v1/mcp-extended.ts'

export type DatabaseClient = SupabaseClient<Database>
export type MembershipRole = Database['public']['Tables']['memberships']['Row']['role']

export const AUTONOMOUS_BLOCKED_TOOLS = new Set<string>([
  'send_invoice',
  'mark_invoice_sent',
  'void_invoice',
  'delete_invoice_draft',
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
  'activate_recurring_invoice',
  'pause_recurring_invoice',
  'resume_recurring_invoice',
  'cancel_recurring_invoice',
  'convert_lead',
  'delete_card',
  'delete_email_template',
  'delete_tag',
  'create_assistant_job',
  'update_assistant_job',
  'delete_assistant_job',
  'ask_ai_assistant',
])

const MAX_TOOL_RESULT_CHARS = 12_000
const LLM_TIMEOUT_MS = 45_000

export interface MatchedOrgMember {
  membership_id: string
  user_id: string
  role: MembershipRole
  display_name: string
  email: string
}

export interface AgentOrgInfo {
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

export type ProviderConfig = {
  provider: AiProviderName
  model: string
  apiKey: string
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

export function filterAutonomousTools(
  allTools: McpToolDef[],
  auth: McpAuth,
  options?: { allowExtraTools?: ReadonlySet<string> },
): McpToolDef[] {
  const extra = options?.allowExtraTools
  return filterToolsForAuth(allTools, auth).filter(
    (tool) => !AUTONOMOUS_BLOCKED_TOOLS.has(tool.name) || Boolean(extra?.has(tool.name)),
  )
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

export async function loadAgentOrgInfo(
  service: DatabaseClient,
  orgId: string,
): Promise<AgentOrgInfo> {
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
  return {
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
}

export async function resolveOrgAiKeyForService(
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
    if (
      key === 'additionalProperties' && value && typeof value === 'object' && !Array.isArray(value)
    ) {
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
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${
    encodeURIComponent(config.model)
  }:generateContent`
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

export interface PriorConversationMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface RunAutonomousPromptOptions {
  providerConfig: ProviderConfig
  systemPrompt: string
  userPrompt: string
  priorMessages?: PriorConversationMessage[]
  tools: McpToolDef[]
  allowExtraTools?: ReadonlySet<string>
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  fetchImpl?: typeof fetch
  maxSteps?: number
  stubReplyPrefix?: string
  emptyFallbackText?: string
  blockedToolReason?: string
}

/**
 * Builds provider-normalized initial chat history from optional prior thread
 * turns followed by the new user prompt. Adjacent same-role turns are merged
 * and leading assistant turns are dropped so Anthropic and Gemini accept the
 * conversation without role-order errors.
 */
export function buildInitialLlmHistory(
  provider: AiProviderName,
  priorMessages: PriorConversationMessage[] | undefined,
  userPrompt: string,
): unknown[] {
  const normalized: PriorConversationMessage[] = []
  for (const msg of priorMessages ?? []) {
    const text = typeof msg.text === 'string' ? msg.text.trim() : ''
    if (!text) continue
    if (normalized.length === 0 && msg.role === 'assistant') continue
    const prev = normalized[normalized.length - 1]
    if (prev && prev.role === msg.role) {
      prev.text = `${prev.text}\n\n${text}`
    } else {
      normalized.push({ role: msg.role, text })
    }
  }

  const trimmedPrompt = userPrompt.trim()
  const prev = normalized[normalized.length - 1]
  if (prev && prev.role === 'user') {
    prev.text = `${prev.text}\n\n${trimmedPrompt}`
  } else {
    normalized.push({ role: 'user', text: trimmedPrompt })
  }

  if (provider === 'google') {
    return normalized.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.text }],
    }))
  }
  return normalized.map((m) => ({
    role: m.role,
    content: m.text,
  }))
}

export interface RunAutonomousPromptResult {
  replyText: string
  toolCallsUsed: string[]
  blockedTools: string[]
}

/**
 * Runs a bounded multi-step tool-calling loop across any configured AI provider.
 */
export async function runAutonomousPromptLoop(
  options: RunAutonomousPromptOptions,
): Promise<RunAutonomousPromptResult> {
  const { providerConfig, systemPrompt, userPrompt, tools, executeTool } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const maxSteps = Math.min(Math.max(options.maxSteps ?? 6, 1), 10)
  const toolCallsUsed: string[] = []
  const blockedTools: string[] = []

  if (isAiCompletionStubMode() || shouldStubAiCompletion(providerConfig.apiKey)) {
    const prefix = options.stubReplyPrefix ?? 'I received your request in stub mode'
    return {
      replyText: `Hello,\n\n${prefix}:\n"${
        userPrompt.slice(0, 200)
      }"\n\nBest regards,\nHeadquarters Assistant`,
      toolCallsUsed,
      blockedTools,
    }
  }

  const allowedToolNames = new Set(tools.map((t) => t.name))
  const history: unknown[] = buildInitialLlmHistory(
    providerConfig.provider,
    options.priorMessages,
    userPrompt,
  )

  const blockedReason = options.blockedToolReason ??
    'requires interactive user approval inside Headquarters and cannot run autonomously. Tell the user what needs approval and invite them to confirm it in the Headquarters AI Assistant.'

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
      const blockedByPolicy = AUTONOMOUS_BLOCKED_TOOLS.has(call.name) &&
        !options.allowExtraTools?.has(call.name)
      if (blockedByPolicy || !allowedToolNames.has(call.name)) {
        blockedTools.push(call.name)
        toolResults.push({
          id: call.id,
          name: call.name,
          content: JSON.stringify({
            error: `Tool "${call.name}" ${blockedReason}`,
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
    finalText = options.emptyFallbackText ??
      'I ran the requested lookups, but did not produce a final summary. Please open this thread in the Headquarters AI Assistant to continue.'
  }

  return { replyText: finalText, toolCallsUsed, blockedTools }
}
