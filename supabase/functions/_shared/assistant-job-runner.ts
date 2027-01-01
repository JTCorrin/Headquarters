/**
 * Scheduled AI Assistant job execution & delivery runner.
 *
 * Security & reliability invariants:
 * 1. Only runs jobs claimed for active owner/admin/member memberships (verified
 *    live in `claim_due_assistant_jobs` / `claim_manual_assistant_job`).
 * 2. Tool calls are filtered by the member's live org role AND stripped of
 *    `AUTONOMOUS_BLOCKED_TOOLS` (no external client sends, payments, deletions,
 *    or recursive job creation).
 * 3. Every completed run writes an Assistant message to `assistant_threads` /
 *    `assistant_messages` owned by the user so they can continue interactively.
 * 4. Updates the user in-app (bell notification -> `/?thread=<id>`) and/or via
 *    the organisation's provisioned Agent Email mailbox (with automatic fallback
 *    to in-app notification if email delivery is unavailable or fails).
 */

import type { AssistantScheduledJobRow, Json } from './database.ts'
import {
  type AgentOrgInfo,
  type DatabaseClient,
  filterAutonomousTools,
  loadAgentOrgInfo,
  type MatchedOrgMember,
  resolveOrgAiKeyForService,
  runAutonomousPromptLoop,
} from './assistant-runner.ts'
import { formatAgentFromHeader, resolveOrgAgentEmailAuth } from './org-agent-email-credentials.ts'
import { generateOutboundMessageId, sendSmtpMail, SmtpSendError } from './smtp-outbound.ts'
import { callTool, listMcpTools, type McpAuth } from '../api-v1/mcp.ts'

export type DeliveryChannel = 'auto' | 'in_app' | 'email' | 'both'

export interface ClaimedAssistantJob {
  run_id: string
  occurrence_key: string
  scheduled_for: string | null
  trigger: 'scheduled' | 'manual'
  job: AssistantScheduledJobRow
  owner: MatchedOrgMember
}

export interface JobDeliveryPlan {
  sendInApp: boolean
  sendEmail: boolean
  fallbackToInApp: boolean
  warning: string | null
}

export interface AssistantJobExecutionResult {
  run_id: string
  job_id: string
  org_id: string
  status: 'completed' | 'failed' | 'skipped'
  assistant_thread_id: string | null
  in_app_notified: boolean
  email_sent: boolean
  delivery_warning: string | null
  error_code: string | null
  error_message: string | null
}

const MAX_SCHEDULED_RUNS_PER_HOUR_PER_ORG = 30
const MAX_JOB_TOOL_STEPS = 8

/**
 * Pure delivery decision matrix for scheduled assistant jobs.
 *
 * - `auto`: always deliver in-app message + notification AND email when Agent Email is active.
 * - `in_app`: in-app message + notification only.
 * - `both`: in-app + Agent Email (warns if Agent Email is not active).
 * - `email`: Agent Email; falls back to in-app notification if Agent Email is unavailable.
 */
export function resolveJobDeliveryPlan(
  channel: DeliveryChannel,
  agentEmailActive: boolean,
): JobDeliveryPlan {
  switch (channel) {
    case 'in_app':
      return {
        sendInApp: true,
        sendEmail: false,
        fallbackToInApp: false,
        warning: null,
      }
    case 'email':
      if (agentEmailActive) {
        return {
          sendInApp: false,
          sendEmail: true,
          fallbackToInApp: false,
          warning: null,
        }
      }
      return {
        sendInApp: true,
        sendEmail: false,
        fallbackToInApp: true,
        warning:
          'Agent email is not configured or active; delivered as an in-app notification instead.',
      }
    case 'both':
      return {
        sendInApp: true,
        sendEmail: agentEmailActive,
        fallbackToInApp: false,
        warning: agentEmailActive
          ? null
          : 'Agent email is not configured or active; delivered in-app only.',
      }
    case 'auto':
    default:
      return {
        sendInApp: true,
        sendEmail: agentEmailActive,
        fallbackToInApp: false,
        warning: null,
      }
  }
}

export function buildScheduledJobSystemPrompt(ctx: {
  org: AgentOrgInfo
  owner: MatchedOrgMember
  job: Pick<AssistantScheduledJobRow, 'name' | 'schedule_type' | 'timezone' | 'delivery_channel'>
  scheduledForIso: string | null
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

  return [
    `You are the AI Business Assistant for ${ctx.org.name} inside Headquarters, running a scheduled ${ctx.job.schedule_type} job ("${ctx.job.name}") for team member ${ctx.owner.display_name} (${ctx.owner.email}, role: ${ctx.owner.role}).`,
    `Current UTC time: ${nowIso} (date: ${today}). Job timezone: ${ctx.job.timezone}. Default currency: ${ctx.org.currency}.`,
    ...(ctx.scheduledForIso ? [`Scheduled run instant (UTC): ${ctx.scheduledForIso}.`] : []),
    ...(profileLines.length > 0 ? [profileLines.join(' ')] : []),
    `Owner membership_id: ${ctx.owner.membership_id}.`,
    ...(ctx.org.businessSummary?.trim()
      ? ['', 'About this organisation:', ctx.org.businessSummary.trim()]
      : []),
    '',
    'Scheduled job operating rules:',
    '1. Use your available CRM tools to look up live facts before answering — never guess figures, dates, balances, or names.',
    '2. Write a clear, concise, actionable update (clean prose and short bullet lists; avoid raw ```spec JSON blocks so the update reads cleanly both in-app and in email).',
    '3. You may perform safe reversible actions allowed by your tools (such as creating tasks, adding timeline notes, creating draft records, or organizing/uploading documents into folders) when the job instructions ask for them.',
    '4. High-impact external, financial-final, destructive, or recursive scheduling actions (sending invoices/quotes/emails, recording/allocating/reversing payments, voiding invoices, deleting records, converting leads, launching campaigns, creating/modifying scheduled jobs) are disabled in autonomous runs. If the instructions ask for one, prepare draft details and note that the user can open this thread in Headquarters to approve and execute it.',
    '5. Do not attempt to email the user via a tool — Headquarters automatically delivers your final response to the user according to the job delivery settings.',
  ].join('\n')
}

export function buildAppThreadUrl(threadId: string | null): string | null {
  if (!threadId) return null
  const base = (Deno.env.get('APP_BASE_URL') ?? '').trim().replace(/\/+$/, '')
  if (!base) return null
  return `${base}/?thread=${encodeURIComponent(threadId)}`
}

export function formatScheduledJobEmailBody(params: {
  jobName: string
  resultText: string
  threadUrl: string | null
  orgName: string
}): string {
  const lines = [
    params.resultText.trim(),
    '',
    '---',
    `Scheduled AI Assistant job: ${params.jobName} (${params.orgName})`,
    ...(params.threadUrl
      ? [`Continue this conversation in Headquarters: ${params.threadUrl}`]
      : []),
  ]
  return lines.join('\n')
}

async function persistScheduledJobMessages(
  service: DatabaseClient,
  orgId: string,
  owner: MatchedOrgMember,
  job: AssistantScheduledJobRow,
  runId: string,
  replyText: string,
): Promise<{ threadId: string | null; messageId: string | null }> {
  try {
    let threadId: string | null = null
    let nextPosition = 0

    if (job.thread_mode === 'reuse_thread' && job.assistant_thread_id) {
      const { data: existingThread } = await service
        .from('assistant_threads')
        .select('id')
        .eq('id', job.assistant_thread_id)
        .eq('org_id', orgId)
        .eq('owner_membership_id', owner.membership_id)
        .is('deleted_at', null)
        .maybeSingle()

      if (existingThread?.id) {
        threadId = existingThread.id
        const { data: lastMsg } = await service
          .from('assistant_messages')
          .select('position')
          .eq('thread_id', threadId)
          .eq('org_id', orgId)
          .order('position', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (lastMsg && typeof lastMsg.position === 'number') {
          nextPosition = lastMsg.position + 1
        }
      }
    }

    const nowIso = new Date().toISOString()
    if (!threadId) {
      const title = `Scheduled: ${job.name}`.slice(0, 200)
      const { data: createdThread, error: threadError } = await service
        .from('assistant_threads')
        .insert({
          org_id: orgId,
          owner_membership_id: owner.membership_id,
          created_by: owner.user_id,
          updated_by: owner.user_id,
          title,
          last_message_at: nowIso,
        })
        .select('id')
        .single()

      if (threadError || !createdThread?.id) return { threadId: null, messageId: null }
      threadId = createdThread.id
      nextPosition = 0
    } else {
      await service
        .from('assistant_threads')
        .update({ last_message_at: nowIso, updated_by: owner.user_id })
        .eq('id', threadId)
        .eq('org_id', orgId)
    }

    const triggerText = `[Scheduled job: ${job.name}]\n\n${job.prompt.slice(0, 8000)}`
    const { data: insertedMessages, error: msgError } = await service
      .from('assistant_messages')
      .insert([
        {
          org_id: orgId,
          thread_id: threadId,
          owner_membership_id: owner.membership_id,
          message_key: `job-prompt-${runId}`,
          role: 'user',
          parts: [{ type: 'text', text: triggerText }] as unknown as Json,
          position: nextPosition,
          updated_at: nowIso,
        },
        {
          org_id: orgId,
          thread_id: threadId,
          owner_membership_id: owner.membership_id,
          message_key: `job-reply-${runId}`,
          role: 'assistant',
          parts: [{ type: 'text', text: replyText }] as unknown as Json,
          position: nextPosition + 1,
          updated_at: nowIso,
        },
      ])
      .select('id,role')

    if (msgError) {
      console.error('Failed to persist scheduled job messages', {
        run_id: runId,
        code: msgError.code,
      })
      return { threadId, messageId: null }
    }

    const assistantMsg = (insertedMessages ?? []).find((m) => m.role === 'assistant')
    return { threadId, messageId: assistantMsg?.id ?? null }
  } catch (err) {
    console.error('Unexpected error persisting scheduled job messages', {
      run_id: runId,
      message: err instanceof Error ? err.message : 'unknown',
    })
    return { threadId: null, messageId: null }
  }
}

export async function executeClaimedAssistantJob(
  service: DatabaseClient,
  claim: ClaimedAssistantJob,
  options?: { fetchImpl?: typeof fetch },
): Promise<AssistantJobExecutionResult> {
  const { job, owner, run_id: runId } = claim
  const orgId = job.org_id

  const finishWithFailure = async (
    errorCode: string,
    errorMessage: string,
    opts?: {
      status?: 'failed' | 'skipped'
      threadId?: string | null
      toolCallsUsed?: string[]
      blockedTools?: string[]
    },
  ): Promise<AssistantJobExecutionResult> => {
    const finalStatus = opts?.status ?? 'failed'
    const { data: completionRaw } = await service.rpc('complete_assistant_job_run', {
      p_run_id: runId,
      p_status: finalStatus,
      p_assistant_thread_id: opts?.threadId ?? null,
      p_tool_calls_used: opts?.toolCallsUsed ?? [],
      p_blocked_tools: opts?.blockedTools ?? [],
      p_in_app_notified: false,
      p_email_sent: false,
      p_error_code: errorCode,
      p_error_message: errorMessage,
    })

    const autoPaused = Boolean(
      completionRaw &&
        typeof completionRaw === 'object' &&
        !Array.isArray(completionRaw) &&
        (completionRaw as Record<string, unknown>).auto_paused === true,
    )

    let notified = false
    if (finalStatus === 'failed') {
      const notifBody = autoPaused
        ? `${errorMessage} (Job paused automatically after 3 consecutive failures.)`
        : errorMessage
      const { error: notifErr } = await service.rpc('create_assistant_job_notification', {
        p_org_id: orgId,
        p_recipient_membership_id: owner.membership_id,
        p_kind: 'assistant.job_failed',
        p_run_id: runId,
        p_title: `${job.name} failed`,
        p_body: notifBody.slice(0, 500),
        p_payload: {
          job_id: job.id,
          run_id: runId,
          ...(opts?.threadId ? { thread_id: opts.threadId } : {}),
          auto_paused: autoPaused,
        } as unknown as Json,
      })
      notified = !notifErr
    }

    return {
      run_id: runId,
      job_id: job.id,
      org_id: orgId,
      status: finalStatus,
      assistant_thread_id: opts?.threadId ?? null,
      in_app_notified: notified,
      email_sent: false,
      delivery_warning: null,
      error_code: errorCode,
      error_message: errorMessage,
    }
  }

  try {
    // Guard against runaway AI spend on scheduled triggers.
    if (claim.trigger === 'scheduled') {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
      const { count: recentCount } = await service
        .from('assistant_job_runs')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .eq('trigger', 'scheduled')
        .eq('status', 'completed')
        .gte('created_at', oneHourAgo)

      if ((recentCount ?? 0) >= MAX_SCHEDULED_RUNS_PER_HOUR_PER_ORG) {
        return await finishWithFailure(
          'RATE_LIMITED',
          'Organisation hourly scheduled job limit reached; skipped this occurrence.',
          { status: 'skipped' },
        )
      }
    }

    const aiConfig = await resolveOrgAiKeyForService(service, orgId)
    if (!aiConfig) {
      return await finishWithFailure(
        'AI_NOT_CONFIGURED',
        'No active AI provider is configured for this organisation. Connect one under Organisation → Integrations.',
      )
    }

    const orgInfo = await loadAgentOrgInfo(service, orgId)
    const mcpAuth: McpAuth = {
      db: service,
      userId: owner.user_id,
      membership: { id: owner.membership_id, role: owner.role },
      orgId,
      actorType: 'api_key',
      apiKeyId: null,
    }
    const allowedTools = filterAutonomousTools(listMcpTools(), mcpAuth)

    const systemPrompt = buildScheduledJobSystemPrompt({
      org: orgInfo,
      owner,
      job,
      scheduledForIso: claim.scheduled_for,
    })

    const { replyText, toolCallsUsed, blockedTools } = await runAutonomousPromptLoop({
      providerConfig: aiConfig,
      systemPrompt,
      userPrompt: job.prompt,
      tools: allowedTools,
      maxSteps: MAX_JOB_TOOL_STEPS,
      fetchImpl: options?.fetchImpl,
      stubReplyPrefix: `Scheduled job "${job.name}" ran in stub mode with prompt`,
      emptyFallbackText:
        `Scheduled job "${job.name}" completed its tool checks without a written summary. Open this thread in Headquarters to review.`,
      executeTool: (name, args) =>
        callTool(mcpAuth, name, args, `assistant-job-${runId.slice(0, 8)}`),
    })

    const uniqueTools = [...new Set(toolCallsUsed)]
    const uniqueBlocked = [...new Set(blockedTools)]

    const { threadId, messageId } = await persistScheduledJobMessages(
      service,
      orgId,
      owner,
      job,
      runId,
      replyText,
    )

    // Determine delivery plan based on channel + live Agent Email provisioning.
    const resolvedEmailAuth = await resolveOrgAgentEmailAuth(service, orgId).catch(() => null)
    const agentEmailActive = Boolean(
      resolvedEmailAuth && resolvedEmailAuth.creds.status === 'active',
    )
    const plan = resolveJobDeliveryPlan(job.delivery_channel, agentEmailActive)

    let emailSent = false
    let emailRunId: string | null = null
    let deliveryWarning = plan.warning
    let shouldNotifyInApp = plan.sendInApp

    if (plan.sendEmail && resolvedEmailAuth && owner.email) {
      const { creds, smtpAuth } = resolvedEmailAuth
      const subject = `[Headquarters] ${job.name}`.slice(0, 300)
      const threadUrl = buildAppThreadUrl(threadId)
      const bodyText = formatScheduledJobEmailBody({
        jobName: job.name,
        resultText: replyText,
        threadUrl,
        orgName: orgInfo.name,
      })
      const messageIdHeader = generateOutboundMessageId(creds.email_address)

      try {
        await sendSmtpMail({
          host: creds.smtp_host,
          port: creds.smtp_port,
          security: creds.smtp_security,
          auth: smtpAuth,
          from: formatAgentFromHeader(creds),
          to: owner.email,
          replyTo: creds.reply_to ?? creds.email_address,
          autoSubmitted: 'auto-generated',
          subject,
          bodyText,
          messageId: messageIdHeader,
        })
        emailSent = true

        const { data: emailRun } = await service
          .from('org_agent_email_runs')
          .insert({
            org_id: orgId,
            account_id: creds.id,
            direction: 'outbound',
            outbound_message_id: messageIdHeader,
            sender_email: creds.email_address,
            recipient_emails: [owner.email],
            matched_membership_id: owner.membership_id,
            matched_role: owner.role,
            subject,
            body_preview: replyText.trim().slice(0, 1000) || null,
            status: 'sent',
            tool_calls_used: uniqueTools,
            blocked_tools: uniqueBlocked,
            assistant_thread_id: threadId,
            completed_at: new Date().toISOString(),
          })
          .select('id')
          .maybeSingle()
        emailRunId = emailRun?.id ?? null
      } catch (mailErr) {
        const detail = mailErr instanceof SmtpSendError
          ? `${mailErr.code}: ${mailErr.message}`
          : mailErr instanceof Error
          ? mailErr.message
          : 'Agent email delivery failed'
        deliveryWarning = `Agent email failed (${detail.slice(0, 250)}); delivered in-app.`
        shouldNotifyInApp = true

        await service.from('org_agent_email_runs').insert({
          org_id: orgId,
          account_id: creds.id,
          direction: 'outbound',
          sender_email: creds.email_address,
          recipient_emails: [owner.email],
          matched_membership_id: owner.membership_id,
          matched_role: owner.role,
          subject,
          body_preview: replyText.trim().slice(0, 1000) || null,
          status: 'failed',
          error_message: detail.slice(0, 500),
          assistant_thread_id: threadId,
          completed_at: new Date().toISOString(),
        })
      }
    }

    let inAppNotified = false
    if (shouldNotifyInApp) {
      const preview = replyText.replace(/\s+/g, ' ').trim().slice(0, 240)
      const { error: notifError } = await service.rpc('create_assistant_job_notification', {
        p_org_id: orgId,
        p_recipient_membership_id: owner.membership_id,
        p_kind: 'assistant.job_completed',
        p_run_id: runId,
        p_title: job.name,
        p_body: preview || 'Scheduled assistant job completed.',
        p_payload: {
          job_id: job.id,
          run_id: runId,
          ...(threadId ? { thread_id: threadId } : {}),
          email_sent: emailSent,
        } as unknown as Json,
      })
      inAppNotified = !notifError
    }

    await service.rpc('complete_assistant_job_run', {
      p_run_id: runId,
      p_status: 'completed',
      p_summary_preview: replyText.trim().slice(0, 1000),
      p_assistant_thread_id: threadId,
      p_assistant_message_id: messageId,
      p_tool_calls_used: uniqueTools,
      p_blocked_tools: uniqueBlocked,
      p_in_app_notified: inAppNotified,
      p_email_sent: emailSent,
      p_email_run_id: emailRunId,
      p_delivery_warning: deliveryWarning,
    })

    return {
      run_id: runId,
      job_id: job.id,
      org_id: orgId,
      status: 'completed',
      assistant_thread_id: threadId,
      in_app_notified: inAppNotified,
      email_sent: emailSent,
      delivery_warning: deliveryWarning,
      error_code: null,
      error_message: null,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Scheduled assistant job execution failed'
    return await finishWithFailure('EXECUTION_FAILED', message.slice(0, 500))
  }
}
