/**
 * Autonomous inbound email reaction runner for the Headquarters Agent mailbox.
 *
 * Security invariants:
 * 1. Only active organisation members (verified via `resolve_org_member_by_email`)
 *    can trigger the agent by email. External messages wait for human review. Self-emails, auto-responders,
 *    and mailing-list/bulk headers are logged as `ignored` and never replied to.
 * 2. Every tool call runs with the verified member's exact role permissions
 *    (`filterToolsForAuth`), AND all high-impact/financial/external/destructive
 *    tools (`AUTONOMOUS_BLOCKED_TOOLS`) are stripped so the agent can only read
 *    CRM data and perform safe reversible writes (tasks, drafts, timeline notes).
 * 3. Replies are sent solely back to the authenticated sender with
 *    `Auto-Submitted: auto-replied`, `In-Reply-To`, and `References`.
 * 4. Each interaction is recorded in `org_agent_email_runs`. Member replies also have a
 *    private `assistant_threads` conversation owned by the sender so they can
 *    continue or approve sensitive follow-ups inside Headquarters.
 */

import { createClient } from '@supabase/supabase-js'
import type { Database, Json } from './database.ts'
import {
  type AgentOrgInfo,
  AUTONOMOUS_BLOCKED_TOOLS,
  type DatabaseClient,
  filterAutonomousTools,
  loadAgentOrgInfo,
  type MatchedOrgMember,
  resolveOrgAiKeyForService,
  runAutonomousPromptLoop,
  type RunAutonomousPromptOptions,
  type RunAutonomousPromptResult,
} from './assistant-runner.ts'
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
  type SmtpAttachment,
  SmtpSendError,
} from './smtp-outbound.ts'
import { parseUuid } from '../api-v1/http.ts'
import { getInvoicePdfCopy } from '../api-v1/invoices.ts'
import { callTool, listMcpTools, type McpAuth } from '../api-v1/mcp.ts'
import type { McpToolDef } from '../api-v1/mcp-extended.ts'

export { AUTONOMOUS_BLOCKED_TOOLS, type MatchedOrgMember }
export type AgentEmailOrgInfo = AgentOrgInfo
export type RunAgentEmailPromptOptions = RunAutonomousPromptOptions & {
  loadInvoicePdf: (id: string) => Promise<SmtpAttachment>
}
export type RunAgentEmailPromptResult = RunAutonomousPromptResult & {
  attachments: SmtpAttachment[]
}

const MAX_INBOUND_PER_CYCLE = 5
const MAX_INBOUND_PER_HOUR_PER_ORG = 20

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
  | 'rate_limited'
  | 'ai_not_configured'

export interface AgentEmailSyncCycleResult {
  claimed: boolean
  scanned: number
  replied: number
  pending_review: number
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

  const selfSet = new Set<string>([
    agentAddresses.email_address.trim().toLowerCase(),
  ])
  if (agentAddresses.reply_to?.trim()) {
    selfSet.add(agentAddresses.reply_to.trim().toLowerCase())
  }
  if (selfSet.has(sender)) return 'self_email'

  const autoSub = message.auto_submitted?.trim().toLowerCase() ?? ''
  if (autoSub && autoSub !== 'no') return 'auto_submitted'

  const prec = message.precedence?.trim().toLowerCase() ?? ''
  if (
    prec === 'bulk' || prec === 'junk' || prec === 'list' ||
    prec === 'auto_reply'
  ) {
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
  // Only expose the reply attachment when the member has invoice PDF read access.
  return filterAutonomousTools(allTools, auth).map((tool) => {
    if (tool.name !== 'get_invoice_pdf') return tool
    return {
      name: 'attach_invoice_pdf',
      description:
        'Attach one existing invoice PDF to this reply only when the sender asks for a copy. Leaves invoice status unchanged. No other recipients are contacted.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', format: 'uuid' } },
        required: ['id'],
        additionalProperties: false,
      },
    }
  })
}

/**
 * Runs a bounded multi-step tool-calling loop across any configured AI provider
 * and returns a plain-text reply with an optional server-rendered invoice.
 */
export async function runAgentEmailPromptLoop(
  options: RunAgentEmailPromptOptions,
): Promise<RunAgentEmailPromptResult> {
  const attachments: SmtpAttachment[] = []
  let attachedId: string | undefined
  let conflictingIds = false
  const result = await runAutonomousPromptLoop({
    ...options,
    executeTool: async (name, args) => {
      if (name !== 'attach_invoice_pdf') return options.executeTool(name, args)
      if (Object.keys(args).some((key) => key !== 'id')) {
        throw new Error(
          'Only an invoice ID is accepted. Replies go to the sender only.',
        )
      }
      const id = parseUuid(typeof args.id === 'string' ? args.id : null, 'id')
      if (conflictingIds || (attachedId && attachedId !== id)) {
        // Do not guess which of two different invoices the sender wanted.
        conflictingIds = true
        attachments.length = 0
        throw new Error('Only one invoice can be attached per reply.')
      }
      if (!attachedId) {
        attachments.push(await options.loadInvoicePdf(id))
        attachedId = id
      }
      // Keep binary data on the SMTP path and out of the model conversation.
      return { attached: attachments[0].filename }
    },
    stubReplyPrefix: 'I received your email in stub mode and checked your request',
    blockedToolReason:
      'requires interactive user approval inside Headquarters and cannot run autonomously over email. Tell the user what needs approval and invite them to confirm it in the Headquarters AI Assistant.',
    emptyFallbackText:
      'I reviewed your email and ran the requested lookups, but did not produce a final summary. Please open this thread in the Headquarters AI Assistant to continue.',
  })
  if (conflictingIds) {
    result.replyText = 'I can attach one invoice per reply. Which invoice number would you like?'
  } else if (result.toolCallsUsed.includes('attach_invoice_pdf') && !attachments.length) {
    result.replyText = 'I could not attach the invoice PDF. Please check the invoice and try again.'
  }
  return { ...result, attachments }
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
  if (profile?.websiteUrl?.trim()) {
    profileLines.push(`Website: ${profile.websiteUrl.trim()}.`)
  }
  if (profile?.phone?.trim()) {
    profileLines.push(`Phone: ${profile.phone.trim()}.`)
  }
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
    `4. When the sender explicitly asks for an invoice copy (for example "send me the latest invoice PDF"), identify the exact invoice using CRM tools and call attach_invoice_pdf with its ID. Ask for clarification if ambiguous. This attaches one branded copy to this reply, even for a draft or if the sender is not an invoice recipient. Only confirm attachment after success. Never substitute a link for an attachment.`,
    `5. Issuing or marking invoices sent, emailing third parties, sending quotes, recording/allocating/reversing payments, voiding invoices, deleting records, converting leads and launching campaigns are disabled over email. If the sender asks for one, prepare any helpful read/draft details and clearly note that they can approve and run the action in their Headquarters AI Assistant thread.`,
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
    const title = `Email: ${(inboundSubject || '(no subject)').trim()}`.slice(
      0,
      200,
    )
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

export async function processSingleInboundMessage(
  service: DatabaseClient,
  creds: OrgAgentEmailCredentialRow,
  orgInfo: AgentEmailOrgInfo,
  message: InboundImapMessage,
): Promise<'replied' | 'pending_review' | 'ignored' | 'failed' | 'duplicate'> {
  const senderEmail = message.from_address.trim().toLowerCase()
  const providerMessageId = message.provider_message_id.trim()

  const suppression = classifyInboundSuppression(message, creds)
  let sender: MatchedOrgMember | null = null
  if (!suppression) {
    const { data, error } = await service.rpc('resolve_org_member_by_email', {
      p_org_id: creds.org_id,
      p_email: senderEmail,
    })
    if (error) throw new Error('Agent email member lookup failed')
    if (data && typeof data === 'object') sender = data as unknown as MatchedOrgMember
  }
  // Queue external mail in the deduplicating insert, before any AI or SMTP work.
  const external = !suppression && !sender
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
      status: suppression ? 'ignored' : external ? 'pending_review' : 'processing',
      ...(suppression
        ? { ignore_reason: suppression, completed_at: new Date().toISOString() }
        : {}),
      ...(external
        ? {
          review_version: 1,
          inbox_body: message.body_text.replaceAll('\0', ''),
          inbox_truncated: message.body_truncated,
        }
        : {}),
    })
    .select('id')
    .single()

  if (insertError || !runRow) {
    if (insertError?.code === '23505') return 'duplicate'
    throw new Error(
      `Failed to create agent email run: ${insertError?.code ?? insertError?.message ?? 'no row'}`,
    )
  }

  if (suppression) return 'ignored'
  if (!sender) return 'pending_review'
  const runId = runRow.id

  const finishRun = async (
    patch: Database['public']['Tables']['org_agent_email_runs']['Update'],
  ) => {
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
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { count: recentCount } = await service
      .from('org_agent_email_runs')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', creds.org_id)
      .eq('direction', 'inbound')
      .eq('status', 'replied')
      .is('review_version', null)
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

    const requestId = `agent-email-${runId.slice(0, 8)}`
    const { replyText, toolCallsUsed, blockedTools, attachments } = await runAgentEmailPromptLoop({
      providerConfig: aiConfig,
      systemPrompt,
      userPrompt,
      tools: allowedTools,
      executeTool: (name, args) => callTool(mcpAuth, name, args, requestId),
      loadInvoicePdf: (id) =>
        getInvoicePdfCopy(
          service,
          creds.org_id,
          id,
          requestId,
          sender.user_id,
        ),
    })

    const resolvedAuth = await resolveOrgAgentEmailAuth(
      service,
      creds.org_id,
      creds,
    )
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
      attachments,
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

export async function runAgentEmailSyncCycle(
  accountId: string,
  holder: string,
): Promise<AgentEmailSyncCycleResult> {
  const service = serviceRoleClient()
  const { data: claim, error: claimError } = await service.rpc(
    'claim_agent_email_sync_lease',
    {
      p_account_id: accountId,
      p_holder: holder,
      p_lease_seconds: 120,
    },
  )
  if (claimError || !claim || typeof claim !== 'object') {
    return {
      claimed: false,
      scanned: 0,
      replied: 0,
      pending_review: 0,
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
      pending_review: 0,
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
  let pendingReview = 0
  let ignored = 0
  let failed = 0
  let errorCode: string | null = null
  let errorMessage: string | null = null

  try {
    const creds = await readOrgAgentEmailCredentials(service, orgId)
    const resolvedAuth = creds ? await resolveOrgAgentEmailAuth(service, orgId, creds) : null
    if (
      !creds || !creds.inbound_enabled || !creds.imap_host || !creds.imap_port
    ) {
      errorCode = 'imap_not_configured'
      errorMessage = 'Inbound IMAP settings are incomplete'
    } else if (!resolvedAuth?.imapAuth) {
      errorCode = 'credentials_missing'
      errorMessage = 'IMAP credentials are missing'
    } else if (isSyntheticImapHost(creds.imap_host)) {
      catchupComplete = true
      uidvalidity = uidvalidity ?? 1
    } else {
      const orgInfo = await loadAgentOrgInfo(service, orgId)
      const imapSecurity: ImapSecurity = creds.imap_security
      const syncResult = await runImapInboxSync({
        host: creds.imap_host,
        port: creds.imap_port,
        security: imapSecurity,
        auth: resolvedAuth.imapAuth,
        lookbackDays: 2,
        maxMessages: MAX_INBOUND_PER_CYCLE,
        maxBodyBytes: 524_288,
        newOnly: true,
        cursor: {
          uidvalidity,
          highUid,
          lowUid: null,
          catchupComplete,
        },
      })

      for (const msg of syncResult.messages) {
        scanned++
        const outcome = await processSingleInboundMessage(service, creds, orgInfo, msg)
        if (outcome === 'replied') replied++
        else if (outcome === 'pending_review') pendingReview++
        else if (outcome === 'ignored') ignored++
        else if (outcome === 'failed') failed++
      }
      // On an insertion failure retry the batch. Already recorded IDs are deduplicated.
      uidvalidity = syncResult.uidvalidity
      highUid = syncResult.cursor.highUid
      catchupComplete = syncResult.cursor.catchupComplete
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
    pending_review: pendingReview,
    ignored,
    failed,
    error_code: errorCode,
    error_message: errorMessage,
  }
}
