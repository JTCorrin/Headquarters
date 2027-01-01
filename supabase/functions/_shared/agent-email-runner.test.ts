import { assertEquals, assertStringIncludes } from '@std/assert'
import {
  AUTONOMOUS_BLOCKED_TOOLS,
  buildInboundEmailSystemPrompt,
  classifyInboundSuppression,
  filterAutonomousEmailTools,
  runAgentEmailPromptLoop,
} from './agent-email-runner.ts'
import { listMcpTools, type McpAuth } from '../api-v1/mcp.ts'
import type { McpToolDef } from '../api-v1/mcp-extended.ts'

Deno.test('classifyInboundSuppression blocks self emails, auto-submitted, bulk, lists, and noreply senders', () => {
  const agent = {
    email_address: 'agent@acme.test',
    reply_to: 'assistant@acme.test',
  }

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
    {
      name: 'list_invoices',
      description: 'List',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'list_agent_email_runs',
      description: 'History',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'create_task',
      description: 'Task',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'send_invoice',
      description: 'Send',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'create_payment',
      description: 'Pay',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'send_agent_email',
      description: 'Email',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'delete_card',
      description: 'Delete',
      inputSchema: { type: 'object', properties: {} },
    },
  ]

  const memberAuth = {
    db: {} as McpAuth['db'],
    userId: 'u1',
    membership: { id: 'm1', role: 'member' },
    orgId: 'org-1',
    actorType: 'api_key',
    apiKeyId: null,
  } satisfies McpAuth

  const memberAllowed = filterAutonomousEmailTools(sampleTools, memberAuth).map(
    (t) => t.name,
  )
  assertEquals(memberAllowed, [
    'list_invoices',
    'list_agent_email_runs',
    'create_task',
  ])

  const billingAuth: McpAuth = {
    ...memberAuth,
    membership: { id: 'm2', role: 'billing' },
  }
  const billingAllowed = filterAutonomousEmailTools(sampleTools, billingAuth)
    .map((t) => t.name)
  assertEquals(billingAllowed, ['list_invoices', 'list_agent_email_runs'])
  assertEquals(AUTONOMOUS_BLOCKED_TOOLS.has('send_agent_email'), true)
  assertEquals(AUTONOMOUS_BLOCKED_TOOLS.has('mark_invoice_sent'), true)
})

Deno.test('runAgentEmailPromptLoop runs safe tools and blocks sensitive tool attempts cleanly', async () => {
  let callIndex = 0
  const executed: string[] = []
  function mockResponse() {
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
                    function: {
                      name: 'create_payment',
                      arguments: '{"amount_cents":500}',
                    },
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
              content:
                'You have 1 overdue invoice. Recording payments requires approval in Headquarters.',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }

  const result = await runAgentEmailPromptLoop({
    providerConfig: {
      provider: 'openai',
      model: 'gpt-4o-mini',
      apiKey: 'sk-live-mock',
    },
    systemPrompt: 'You are an assistant.',
    userPrompt: 'Check overdue invoices and record payment.',
    tools: [
      {
        name: 'list_invoices',
        description: 'List invoices',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    loadInvoicePdf: () => {
      throw new Error('Unexpected attachment')
    },
    executeTool: (name) => {
      executed.push(name)
      return Promise.resolve({
        content: [{ type: 'text', text: '{"data":[{"number":"INV-1"}]}' }],
        isError: false,
      })
    },
    fetchImpl: () => Promise.resolve(mockResponse()),
  })

  assertEquals(result.attachments, [])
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

  assertStringIncludes(prompt, 'attach_invoice_pdf')
  assertStringIncludes(prompt, 'Legal name: Corrin Data Ltd.')
  assertStringIncludes(prompt, 'Website: https://corrindata.com.')
  assertStringIncludes(
    prompt,
    'About this organisation:\nWe build modern data platforms and AI workflows.',
  )
  assertStringIncludes(
    prompt,
    'Organisation instructions:\nAlways sign off warmly.',
  )
})

function replyWithInvoice(
  requests: Record<string, unknown>[],
  loadInvoicePdf: Parameters<
    typeof runAgentEmailPromptLoop
  >[0]['loadInvoicePdf'],
) {
  const tools = filterAutonomousEmailTools(listMcpTools(), {
    db: {} as McpAuth['db'],
    userId: crypto.randomUUID(),
    membership: { id: crypto.randomUUID(), role: 'billing' },
    orgId: crypto.randomUUID(),
    actorType: 'api_key',
    apiKeyId: null,
  })
  const available = tools.map((t) => t.name)
  assertEquals(available.includes('attach_invoice_pdf'), true)
  for (
    const name of [
      'get_invoice_pdf',
      'send_invoice',
      'mark_invoice_sent',
      'send_agent_email',
    ]
  ) {
    assertEquals(available.includes(name), false)
  }

  let first = true
  return runAgentEmailPromptLoop({
    providerConfig: {
      provider: 'openai',
      model: 'gpt-4o-mini',
      apiKey: 'sk-live-mock',
    },
    systemPrompt: 'Reply to the sender.',
    userPrompt: 'Send me a copy of the latest invoice PDF.',
    tools,
    loadInvoicePdf,
    executeTool: () => {
      throw new Error('No external send allowed')
    },
    fetchImpl: (_url, init) => {
      const { messages } = JSON.parse(String(init?.body))
      for (const message of messages) {
        if (message.role !== 'tool') continue
        const result = JSON.parse(message.content)
        if (!result.error) assertEquals(result, { attached: 'invoice-INV-1.pdf' })
      }
      const message = first
        ? {
          role: 'assistant',
          content: null,
          tool_calls: requests.map((args, index) => ({
            id: 'tc-' + index,
            type: 'function',
            function: {
              name: 'attach_invoice_pdf',
              arguments: JSON.stringify(args),
            },
          })),
        }
        : { role: 'assistant', content: 'Attached.' }
      first = false
      return Promise.resolve(Response.json({ choices: [{ message }] }))
    },
  })
}

Deno.test('agent reply attaches one PDF, deduplicates calls and keeps bytes out of the model', async () => {
  const id = crypto.randomUUID()
  const file = {
    filename: 'invoice-INV-1.pdf',
    contentType: 'application/pdf',
    bytes: new TextEncoder().encode('%PDF-1.3'),
  }
  const loaded: string[] = []
  const result = await replyWithInvoice([{ id }, { id }], (invoiceId) => {
    loaded.push(invoiceId)
    return Promise.resolve(file)
  })
  assertEquals(loaded, [id])
  assertEquals(result.attachments, [file])
  assertEquals(result.replyText, 'Attached.')

  const ambiguous = await replyWithInvoice(
    [{ id }, { id: crypto.randomUUID() }],
    () => Promise.resolve(file),
  )
  assertEquals(ambiguous.attachments, [])
  assertStringIncludes(ambiguous.replyText, 'Which invoice number')
})

Deno.test('agent reply rejects recipient overrides and never confirms a failed attachment', async () => {
  const id = crypto.randomUUID()
  const loaded: string[] = []
  for (const args of [{ id, to: 'other@client.test' }, { id: 'bad' }, { id }]) {
    const result = await replyWithInvoice([args], (invoiceId) => {
      loaded.push(invoiceId)
      throw new Error('Invoice unavailable')
    })
    assertEquals(result.attachments, [])
    assertStringIncludes(result.replyText, 'could not attach')
  }
  assertEquals(loaded, [id])
})
