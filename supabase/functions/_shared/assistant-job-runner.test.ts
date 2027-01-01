import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import { AUTONOMOUS_BLOCKED_TOOLS, filterAutonomousTools } from './assistant-runner.ts'
import {
  buildScheduledJobSystemPrompt,
  formatScheduledJobEmailBody,
  resolveJobDeliveryPlan,
} from './assistant-job-runner.ts'
import type { McpAuth } from '../api-v1/mcp.ts'
import type { McpToolDef } from '../api-v1/mcp-extended.ts'

Deno.test('resolveJobDeliveryPlan handles auto, in_app, email, and both channels', () => {
  // auto: always notifies in-app, AND sends email whenever agent email is active
  assertEquals(resolveJobDeliveryPlan('auto', true), {
    sendInApp: true,
    sendEmail: true,
    fallbackToInApp: false,
    warning: null,
  })
  assertEquals(resolveJobDeliveryPlan('auto', false), {
    sendInApp: true,
    sendEmail: false,
    fallbackToInApp: false,
    warning: null,
  })

  // in_app: never emails even when agent email is provisioned
  assertEquals(resolveJobDeliveryPlan('in_app', true), {
    sendInApp: true,
    sendEmail: false,
    fallbackToInApp: false,
    warning: null,
  })

  // email: sends email when active, falls back to in-app with warning when inactive
  assertEquals(resolveJobDeliveryPlan('email', true), {
    sendInApp: false,
    sendEmail: true,
    fallbackToInApp: false,
    warning: null,
  })
  const fallback = resolveJobDeliveryPlan('email', false)
  assertEquals(fallback.sendInApp, true)
  assertEquals(fallback.sendEmail, false)
  assertEquals(fallback.fallbackToInApp, true)
  assert(fallback.warning !== null)

  // both: notifies both when active; warns when agent email is inactive
  assertEquals(resolveJobDeliveryPlan('both', true), {
    sendInApp: true,
    sendEmail: true,
    fallbackToInApp: false,
    warning: null,
  })
  const bothInactive = resolveJobDeliveryPlan('both', false)
  assertEquals(bothInactive.sendInApp, true)
  assertEquals(bothInactive.sendEmail, false)
  assert(bothInactive.warning !== null)
})

Deno.test('autonomous runs cannot change recurring schedule status without approval', () => {
  for (const command of ['activate', 'pause', 'resume', 'cancel']) {
    assert(AUTONOMOUS_BLOCKED_TOOLS.has(`${command}_recurring_invoice`))
  }
})

Deno.test('autonomous tool policy blocks recursive job scheduling while allowing safe document filing', () => {
  assert(AUTONOMOUS_BLOCKED_TOOLS.has('delete_invoice_draft'))
  assert(AUTONOMOUS_BLOCKED_TOOLS.has('create_assistant_job'))
  assert(AUTONOMOUS_BLOCKED_TOOLS.has('update_assistant_job'))
  assert(AUTONOMOUS_BLOCKED_TOOLS.has('delete_assistant_job'))
  assertEquals(AUTONOMOUS_BLOCKED_TOOLS.has('upload_document'), false)
  assertEquals(AUTONOMOUS_BLOCKED_TOOLS.has('create_document_folder'), false)

  const sampleTools: McpToolDef[] = [
    { name: 'list_invoices', description: 'List', inputSchema: { type: 'object', properties: {} } },
    {
      name: 'upload_document',
      description: 'Upload',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'create_document_folder',
      description: 'Folder',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'create_assistant_job',
      description: 'Schedule',
      inputSchema: { type: 'object', properties: {} },
    },
    { name: 'send_invoice', description: 'Send', inputSchema: { type: 'object', properties: {} } },
  ]

  const auth: McpAuth = {
    db: {} as McpAuth['db'],
    userId: 'u1',
    membership: { id: 'm1', role: 'member' },
    orgId: 'o1',
    actorType: 'api_key',
    apiKeyId: null,
  }

  const allowed = filterAutonomousTools(sampleTools, auth).map((t) => t.name)
  assertEquals(allowed, ['list_invoices', 'upload_document', 'create_document_folder'])
})

Deno.test('buildScheduledJobSystemPrompt & formatScheduledJobEmailBody include job and deep-link context', () => {
  const sys = buildScheduledJobSystemPrompt({
    org: {
      name: 'Acme Ltd',
      currency: 'GBP',
      timezone: 'Europe/London',
      businessSummary: 'B2B consulting firm.',
    },
    owner: {
      membership_id: 'm-1',
      user_id: 'u-1',
      role: 'owner',
      display_name: 'Joe',
      email: 'joe@acme.test',
    },
    job: {
      name: 'Monday Revenue Briefing',
      schedule_type: 'recurring',
      timezone: 'Europe/London',
      delivery_channel: 'auto',
    },
    scheduledForIso: '2026-12-30T09:00:00Z',
  })
  assertStringIncludes(sys, 'Monday Revenue Briefing')
  assertStringIncludes(sys, 'Acme Ltd')
  assertStringIncludes(sys, 'Europe/London')
  assertStringIncludes(sys, 'B2B consulting firm.')

  const body = formatScheduledJobEmailBody({
    jobName: 'Monday Revenue Briefing',
    resultText: '2 overdue invoices totalling £1,400.',
    threadUrl: 'https://crm.acme.test/?thread=abc-123',
    orgName: 'Acme Ltd',
  })
  assertStringIncludes(body, '2 overdue invoices totalling £1,400.')
  assertStringIncludes(body, 'https://crm.acme.test/?thread=abc-123')
})
