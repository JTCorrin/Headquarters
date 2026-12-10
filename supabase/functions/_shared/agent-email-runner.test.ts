import { assertEquals, assertStringIncludes } from '@std/assert'
import {
  AUTONOMOUS_BLOCKED_TOOLS,
  buildInboundEmailSystemPrompt,
  classifyInboundSuppression,
  filterAutonomousEmailTools,
  runAgentEmailPromptLoop,
} from './agent-email-runner.ts'
import type { McpAuth } from '../api-v1/mcp.ts'
import type { McpToolDef } from '../api-v1/mcp-extended.ts'

Deno.test('classifyInboundSuppression blocks self emails, auto-submitted, bulk, lists, and noreply senders', () => {
  const agent = { email_address: 'agent@acme.test', reply_to: 'assistant@acme.test' }

  assertEquals(
    classifyInboundSuppression({ from_address: 'agent@acme.test' }, agent),
    'self_email',
  )
  assertEquals(
    classifyInboundSuppression({ from_address: 'ASSISTANT@acme.test' }, agent),
    'self_email',
  )
  assertEquals(
    classifyInboundSuppression(
      { from_address: 'alice@acme.test', auto_submitted: 'auto-replied' },
      agent,
    ),
    'auto_submitted',
  )
  assertEquals(
    classifyInboundSuppression(
      { from_address: 'alice@acme.test', precedence: 'bulk' },
      agent,
    ),
    'auto_submitted',
  )
  assertEquals(
    classifyInboundSuppression(
      { from_address: 'alice@acme.test', list_id: '<team.acme.test>' },
      agent,
    ),
    'auto_submitted',
  )
  assertEquals(
    classifyInboundSuppression({ from_address: 'no-reply@vendor.test' }, agent),
    'automated_sender',
  )
  assertEquals(
    classifyInboundSuppression(
      { from_address: 'alice@acme.test', auto_submitted: 'no' },
      agent,
    ),
    null,
  )
})

Deno.test('filterAutonomousEmailTools enforces role scope and removes all sensitive/financial/email tools', () => {
  const sampleTools: McpToolDef[] = [
    { name: 'list_invoices', description: 'List', inputSchema: { type: 'object', properties: {} } },
    { name: 'list_agent_email_runs', description: 'History', inputSchema: { type: 'object', properties: {} } },
    { name: 'create_task', description: 'Task', inputSchema: { type: 'object', properties: {} } },
    { name: 'send_invoice', description: 'Send', inputSchema: { type: 'object', properties: {} } },
    { name: 'create_payment', description: 'Pay', inputSchema: { type: 'object', properties: {} } },
    { name: 'send_agent_email', description: 'Email', inputSchema: { type: 'object', properties: {} } },
    { name: 'delete_card', description: 'Delete', inputSchema: { type: 'object', properties: {} } },
  ]

  const memberAuth = {
    db: {} as McpAuth['db'],
    userId: 'u1',
    membership: { id: 'm1', role: 'member' },
    orgId: 'org-1',
    actorType: 'api_key',
    apiKeyId: null,
  } satisfies McpAuth

  const memberAllowed = filterAutonomousEmailTools(sampleTools, memberAuth).map((t) => t.name)
  assertEquals(memberAllowed, ['list_invoices', 'list_agent_email_runs', 'create_task'])

  const billingAuth: McpAuth = {
    ...memberAuth,
    membership: { id: 'm2', role: 'billing' },
  }
  const billingAllowed = filterAutonomousEmailTools(sampleTools, billingAuth).map((t) => t.name)
  assertEquals(billingAllowed, ['list_invoices', 'list_agent_email_runs'])
  assertEquals(AUTONOMOUS_BLOCKED_TOOLS.has('send_agent_email'), true)
})

Deno.test('runAgentEmailPromptLoop runs safe tools and blocks sensitive tool attempts cleanly', async () => {
  let callIndex = 0
  const executed: string[] = []
  const mockFetch: typeof fetch = async () => {
    callIndex++
    if (callIndex === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'tc-1',
                    type: 'function',
                    function: { name: 'list_invoices', arguments: '{}' },
                  },
                  {
                    id: 'tc-2',
                    type: 'function',
                    function: { name: 'create_payment', arguments: '{"amount_cents":500}' },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'You have 1 overdue invoice. Recording payments requires approval in Headquarters.',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }

  const result = await runAgentEmailPromptLoop({
    providerConfig: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-live-mock' },
    systemPrompt: 'You are an assistant.',
    userPrompt: 'Check overdue invoices and record payment.',
    tools: [
      {
        name: 'list_invoices',
        description: 'List invoices',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    executeTool: async (name) => {
      executed.push(name)
      return { content: [{ type: 'text', text: '{"data":[{"number":"INV-1"}]}' }], isError: false }
    },
    fetchImpl: mockFetch,
  })

  assertEquals(executed, ['list_invoices'])
  assertEquals(result.toolCallsUsed, ['list_invoices'])
  assertEquals(result.blockedTools, ['create_payment'])
  assertEquals(
    result.replyText,
    'You have 1 overdue invoice. Recording payments requires approval in Headquarters.',
  )
})

Deno.test('buildInboundEmailSystemPrompt injects org profile details and business summary', () => {
  const prompt = buildInboundEmailSystemPrompt({
    orgName: 'Corrin Data',
    currency: 'GBP',
    timezone: 'Europe/London',
    orgProfile: {
      legalName: 'Corrin Data Ltd',
      websiteUrl: 'https://corrindata.com',
      phone: '+44 20 7946 0000',
      billingEmail: 'billing@corrindata.com',
      address: '12 Harbour Rd, London, GB',
      countryCode: 'GB',
      businessSummary: 'We build modern data platforms and AI workflows.',
    },
    sender: {
      membership_id: 'm1',
      user_id: 'u1',
      role: 'owner',
      display_name: 'Joe Corrin',
      email: 'joe@corrindata.com',
    },
    customInstructions: 'Always sign off warmly.',
  })

  assertStringIncludes(prompt, 'Legal name: Corrin Data Ltd.')
  assertStringIncludes(prompt, 'Website: https://corrindata.com.')
  assertStringIncludes(prompt, 'About this organisation:\nWe build modern data platforms and AI workflows.')
  assertStringIncludes(prompt, 'Organisation instructions:\nAlways sign off warmly.')
})
