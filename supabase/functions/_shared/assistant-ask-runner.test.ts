import { assert, assertEquals, assertStringIncludes, assertThrows } from 'jsr:@std/assert@1'
import {
  AUTONOMOUS_BLOCKED_TOOLS,
  buildInitialLlmHistory,
  filterAutonomousTools,
  runAutonomousPromptLoop,
} from './assistant-runner.ts'
import {
  buildAskAssistantSystemPrompt,
  buildAskAssistantUserPrompt,
  DELEGATED_ASK_EXTRA_TOOLS,
  deriveAskThreadTitle,
  extractSentEmailRecord,
  validateAskAssistantArgs,
} from './assistant-ask-runner.ts'
import type { McpAuth } from '../api-v1/mcp.ts'
import type { McpToolDef } from '../api-v1/mcp-extended.ts'

Deno.test('validateAskAssistantArgs accepts valid fields and rejects invalid input', () => {
  const minimal = validateAskAssistantArgs({ prompt: 'Email Acme about onboarding' })
  assertEquals(minimal, {
    prompt: 'Email Acme about onboarding',
    context: null,
    threadId: null,
    title: null,
  })

  const full = validateAskAssistantArgs({
    prompt: '  Send follow-up to Sarah  ',
    context: 'We agreed on Friday delivery.',
    thread_id: '11111111-2222-4333-8444-555555555555',
    title: '  Sarah follow-up  ',
  })
  assertEquals(full, {
    prompt: 'Send follow-up to Sarah',
    context: 'We agreed on Friday delivery.',
    threadId: '11111111-2222-4333-8444-555555555555',
    title: 'Sarah follow-up',
  })

  assertThrows(() => validateAskAssistantArgs({}))
  assertThrows(() => validateAskAssistantArgs({ prompt: '   ' }))
  assertThrows(() => validateAskAssistantArgs({ prompt: 'hi', thread_id: 'not-a-uuid' }))
  assertThrows(() => validateAskAssistantArgs({ prompt: 'hi', unknown_field: true }))
})

Deno.test('buildInitialLlmHistory normalizes prior turns across providers', () => {
  const prior = [
    { role: 'assistant' as const, text: 'orphan leading reply' },
    { role: 'user' as const, text: 'First question' },
    { role: 'user' as const, text: 'Extra detail' },
    { role: 'assistant' as const, text: 'First answer' },
  ]

  const anthropic = buildInitialLlmHistory('anthropic', prior, 'Follow up')
  assertEquals(anthropic, [
    { role: 'user', content: 'First question\n\nExtra detail' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Follow up' },
  ])

  const google = buildInitialLlmHistory('google', prior, 'Follow up')
  assertEquals(google, [
    { role: 'user', parts: [{ text: 'First question\n\nExtra detail' }] },
    { role: 'model', parts: [{ text: 'First answer' }] },
    { role: 'user', parts: [{ text: 'Follow up' }] },
  ])
})

Deno.test('ask_ai_assistant policy blocks recursion and scopes send_agent_email to explicit delegation', () => {
  assert(AUTONOMOUS_BLOCKED_TOOLS.has('ask_ai_assistant'))
  assert(AUTONOMOUS_BLOCKED_TOOLS.has('send_agent_email'))

  const sampleTools: McpToolDef[] = [
    { name: 'search_crm', description: 'Search', inputSchema: { type: 'object', properties: {} } },
    {
      name: 'send_agent_email',
      description: 'Email',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'ask_ai_assistant',
      description: 'Ask',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'send_invoice',
      description: 'Invoice',
      inputSchema: { type: 'object', properties: {} },
    },
  ]

  const standardAutoAuth: McpAuth = {
    db: {} as McpAuth['db'],
    userId: 'u1',
    membership: { id: 'm1', role: 'owner' },
    orgId: 'o1',
    actorType: 'api_key',
    apiKeyId: 'k1',
  }
  // Scheduled jobs / inbound email never see send_agent_email or ask_ai_assistant.
  assertEquals(
    filterAutonomousTools(sampleTools, standardAutoAuth).map((t) => t.name),
    ['search_crm'],
  )

  // Delegated ask_ai_assistant inner auth exposes send_agent_email, never ask_ai_assistant or send_invoice.
  const delegatedAuth: McpAuth = {
    ...standardAutoAuth,
    allowDelegatedAgentEmail: true,
  }
  assertEquals(
    filterAutonomousTools(sampleTools, delegatedAuth, {
      allowExtraTools: DELEGATED_ASK_EXTRA_TOOLS,
    }).map((t) => t.name),
    ['search_crm', 'send_agent_email'],
  )
})

Deno.test('runAutonomousPromptLoop executes send_agent_email when opted in via allowExtraTools', async () => {
  const executed: Array<{ name: string; args: Record<string, unknown> }> = []
  let callCount = 0

  const mockFetch: typeof fetch = (_input, _init) => {
    callCount++
    if (callCount === 1) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'send_agent_email',
                        arguments: JSON.stringify({
                          to: ['client@acme.test'],
                          subject: 'Kickoff follow-up',
                          body_text: 'Thanks for joining today!',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Sent the kickoff follow-up email to client@acme.test.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
  }

  const tools: McpToolDef[] = [
    {
      name: 'send_agent_email',
      description: 'Send email',
      inputSchema: { type: 'object', properties: {} },
    },
  ]

  const result = await runAutonomousPromptLoop({
    providerConfig: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-live-realkey' },
    systemPrompt: 'You are HQ Assistant.',
    userPrompt: buildAskAssistantUserPrompt('Email Acme', 'Kickoff went great.'),
    tools,
    allowExtraTools: DELEGATED_ASK_EXTRA_TOOLS,
    fetchImpl: mockFetch,
    executeTool: (name, args) => {
      executed.push({ name, args })
      return Promise.resolve({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              sent: true,
              email_run_id: '99999999-8888-4777-8666-555555555555',
              from: 'agent@hq.test',
              to: ['client@acme.test'],
              subject: 'Kickoff follow-up',
              message_id: '<msg-1@hq.test>',
            }),
          },
        ],
        isError: false,
      })
    },
  })

  assertEquals(result.toolCallsUsed, ['send_agent_email'])
  assertEquals(result.blockedTools, [])
  assertStringIncludes(result.replyText, 'client@acme.test')
  assertEquals(executed.length, 1)
  assertEquals(executed[0].name, 'send_agent_email')
})

Deno.test('extractSentEmailRecord, deriveAskThreadTitle, and buildAskAssistantSystemPrompt format cleanly', () => {
  const parsed = extractSentEmailRecord({
    isError: false,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          sent: true,
          email_run_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          from: 'agent@acme.test',
          to: ['alice@client.test'],
          cc: ['bob@acme.test'],
          subject: 'Invoice attached',
          attachment: 'invoice-INV-1.pdf',
          message_id: '<abc@acme.test>',
        }),
      },
    ],
  })
  assertEquals(parsed, {
    email_run_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    from: 'agent@acme.test',
    to: ['alice@client.test'],
    cc: ['bob@acme.test'],
    subject: 'Invoice attached',
    attachment: 'invoice-INV-1.pdf',
    message_id: '<abc@acme.test>',
  })
  assertEquals(extractSentEmailRecord({ isError: true, content: [] }), null)

  assertEquals(deriveAskThreadTitle('Email Acme Corp about Q4'), 'Agent: Email Acme Corp about Q4')

  const sys = buildAskAssistantSystemPrompt({
    org: {
      name: 'Acme Ltd',
      currency: 'GBP',
      timezone: 'Europe/London',
      businessSummary: 'Consulting agency.',
    },
    role: 'owner',
    creatorName: 'Joe',
    creatorEmail: 'joe@acme.test',
    agentEmailAddress: 'agent@acme.test',
  })
  assertStringIncludes(sys, 'Acme Ltd')
  assertStringIncludes(sys, 'agent@acme.test')
  assertStringIncludes(sys, 'send_agent_email')
  assertStringIncludes(sys, 'get_invoice_pdf')
  assertStringIncludes(sys, 'Consulting agency.')
})
