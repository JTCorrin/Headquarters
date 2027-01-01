import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1'
import {
  computeSha256Hex,
  decodeBase64Bytes,
  MAX_MCP_INLINE_UPLOAD_BYTES,
  parseFolderPathSegments,
  resolveMcpDocumentMimeType,
} from './documents.ts'
import { callTool, listMcpTools } from './mcp.ts'
import { filterToolsForAuth, isWriteMcpTool, type McpActorAuth } from './mcp-extended.ts'
import { validateTimelineNotePatchBody } from './timeline-events.ts'

const ORG_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

function fakeAuth(
  role: 'owner' | 'admin' | 'member' | 'readonly' | 'billing',
  actorType: 'user' | 'api_key',
): McpActorAuth {
  return {
    db: {} as McpActorAuth['db'],
    userId: actorType === 'user' ? '44444444-5555-4666-8777-888888888888' : null,
    membership: { id: '55555555-6666-4777-8888-999999999999', role },
    orgId: ORG_ID,
    actorType,
    apiKeyId: actorType === 'api_key' ? '66666666-7777-4888-8999-aaaaaaaaaaaa' : null,
  }
}

Deno.test('filterToolsForAuth hides write tools from readonly members', () => {
  const tools = filterToolsForAuth(listMcpTools(), fakeAuth('readonly', 'user'))
  assert(tools.some((t) => t.name === 'search_crm'))
  assert(tools.some((t) => t.name === 'get_dashboard_summary'))
  assert(tools.every((t) => t.name === 'send_agent_email' || !isWriteMcpTool(t.name)))
})

Deno.test('filterToolsForAuth restricts billing members to financial read tools', () => {
  const tools = filterToolsForAuth(listMcpTools(), fakeAuth('billing', 'user'))
  const names = new Set(tools.map((t) => t.name))
  assert(names.has('get_dashboard_summary'))
  assert(names.has('list_invoices'))
  assert(names.has('list_bills'))
  assert(names.has('list_documents'))
  assert(names.has('list_entity_documents'))
  assert(names.has('read_document'))
  assertEquals(names.has('list_org_members'), false)
  assertEquals(names.has('list_leads'), false)
  assertEquals(names.has('create_invoice'), false)
  assertEquals(names.has('create_recurring_invoice'), false)
  assertEquals(names.has('activate_recurring_invoice'), false)
  assertEquals(names.has('list_notes'), false)
})

Deno.test('filterToolsForAuth hides user-only notes/inbox tools from api_key actors', () => {
  const apiKeyTools = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'api_key')).map((t) => t.name),
  )
  assertEquals(apiKeyTools.has('delete_invoice_draft'), false)
  assertEquals(apiKeyTools.has('list_notes'), false)
  assertEquals(apiKeyTools.has('list_my_emails'), false)
  assert(apiKeyTools.has('search_crm'))
  assert(apiKeyTools.has('get_dashboard_summary'))
  assert(apiKeyTools.has('list_documents'))
  assert(apiKeyTools.has('list_entity_documents'))
  assert(apiKeyTools.has('read_document'))

  const userTools = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'user')).map((t) => t.name),
  )
  assert(userTools.has('delete_invoice_draft'))
  assert(userTools.has('list_notes'))
  assert(userTools.has('list_my_emails'))
  assert(userTools.has('compose_entity_email'))
  assert(userTools.has('create_recurring_invoice'))
  assert(userTools.has('update_recurring_invoice'))
  assert(userTools.has('activate_recurring_invoice'))
  assert(userTools.has('pause_recurring_invoice'))
  assert(userTools.has('resume_recurring_invoice'))
  assert(userTools.has('cancel_recurring_invoice'))
})

Deno.test('recurring invoice tools route lifecycle commands with the current version', async () => {
  const auth = fakeAuth('member', 'user')
  const id = crypto.randomUUID()
  for (const command of ['activate', 'pause', 'resume', 'cancel']) {
    auth.db = {
      rpc(name: string, args: Record<string, unknown>) {
        assertEquals(name, 'recurring_schedule_lifecycle_idempotent')
        assertEquals(args.p_command, command)
        assertEquals(args.p_route, `/api/v1/recurring-invoice-schedules/${id}/${command}`)
        assertEquals(args.p_schedule_id, id)
        assertEquals(args.p_org_id, ORG_ID)
        assertEquals(args.p_expected_version, 4)
        return { data: { response_body: { data: { id, version: 5 } } }, error: null }
      },
    } as unknown as McpActorAuth['db']
    const result = await callTool(auth, `${command}_recurring_invoice`, { id, version: 4 }, 'req')
    assertEquals(result.structuredContent, { data: { id, version: 5 } })
  }
})

Deno.test('update_recurring_invoice sends only the requested changes and preserves lines', async () => {
  const auth = fakeAuth('member', 'user')
  const id = crypto.randomUUID()
  const schedule = { id, version: 6, status: 'paused', day_of_month: 17 }
  auth.db = {
    rpc(name: string, args: Record<string, unknown>) {
      assertEquals(name, 'save_recurring_schedule_draft')
      assertEquals(args, {
        p_org_id: ORG_ID,
        p_schedule_id: id,
        p_expected_version: 5,
        p_payload: { day_of_month: 17 },
        p_lines: null,
      })
      return { data: { schedule }, error: null }
    },
  } as unknown as McpActorAuth['db']
  const result = await callTool(auth, 'update_recurring_invoice', {
    id,
    version: 5,
    day_of_month: 17,
  }, 'req')
  assertEquals(result.structuredContent, { data: { ...schedule, lines: [], recipients: [] } })
})

Deno.test('document MCP tools expose organisation browsing, reading, and search_crm documents', () => {
  const tools = new Map(listMcpTools().map((t) => [t.name, t]))

  const searchSchema = tools.get('search_crm')?.inputSchema as {
    properties?: { types?: { items?: { enum?: string[] } } }
  }
  assert(searchSchema?.properties?.types?.items?.enum?.includes('documents'))

  const browseSchema = tools.get('list_entity_documents')?.inputSchema as {
    properties?: {
      entity_type?: { enum?: string[] }
      folder_id?: unknown
    }
    required?: string[]
  }
  assert(browseSchema?.properties?.entity_type?.enum?.includes('organisation'))
  assert(browseSchema?.properties?.entity_type?.enum?.includes('meeting'))
  assert(browseSchema?.properties?.folder_id !== undefined)
  assertEquals(browseSchema?.required, ['entity_type'])

  const readTool = tools.get('read_document')
  assert(readTool !== undefined)
  assertEquals(isWriteMcpTool('list_documents'), false)
  assertEquals(isWriteMcpTool('read_document'), false)
})

Deno.test('MCP document upload & folder tools enforce role permissions and support API keys', () => {
  const docWriteTools = [
    'create_document_folder',
    'upload_document',
    'create_document_upload_url',
    'finalize_document_upload',
    'move_document',
  ]

  for (const name of docWriteTools) {
    assertEquals(isWriteMcpTool(name), true, `${name} should be classified as a write tool`)
  }

  // Owners/members with both user JWT and org API key can upload & manage folders.
  const apiKeyOwner = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'api_key')).map((t) => t.name),
  )
  const userMember = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('member', 'user')).map((t) => t.name),
  )
  for (const name of docWriteTools) {
    assert(apiKeyOwner.has(name), `api_key owner should have ${name}`)
    assert(userMember.has(name), `user member should have ${name}`)
  }

  // Readonly and billing members cannot upload or create folders.
  const readonlyTools = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('readonly', 'user')).map((t) => t.name),
  )
  const billingTools = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('billing', 'user')).map((t) => t.name),
  )
  for (const name of docWriteTools) {
    assertEquals(readonlyTools.has(name), false, `readonly should not have ${name}`)
    assertEquals(billingTools.has(name), false, `billing should not have ${name}`)
  }
})

Deno.test('MCP document helper validation: folder paths, base64, SHA-256, and MIME resolution', async () => {
  assertEquals(parseFolderPathSegments('2026/Contracts/Acme'), ['2026', 'Contracts', 'Acme'])
  assertEquals(parseFolderPathSegments('/Reports/Q4/'), ['Reports', 'Q4'])
  assertThrows(() => parseFolderPathSegments('a/../b'))
  assertThrows(() => parseFolderPathSegments('a//b'))
  assertThrows(() => parseFolderPathSegments(''))

  const encoded = btoa('hello headquarters')
  const bytes = decodeBase64Bytes(encoded, MAX_MCP_INLINE_UPLOAD_BYTES)
  assertEquals(new TextDecoder().decode(bytes), 'hello headquarters')
  assertThrows(() => decodeBase64Bytes('not-valid!!!', MAX_MCP_INLINE_UPLOAD_BYTES))
  assertThrows(() => decodeBase64Bytes(encoded, 4))

  const sha = await computeSha256Hex(new TextEncoder().encode('abc'))
  assertEquals(sha, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

  assertEquals(resolveMcpDocumentMimeType(undefined, 'brief.md', true), 'text/markdown')
  assertEquals(resolveMcpDocumentMimeType(undefined, 'notes', true), 'text/plain')
  assertEquals(resolveMcpDocumentMimeType('application/pdf', 'file.pdf', false), 'application/pdf')
  assertThrows(() => resolveMcpDocumentMimeType('text/html', 'evil.html', true))
})

Deno.test('Scheduled assistant job MCP tools are restricted to user owner/admin/member only', () => {
  const jobTools = [
    'list_assistant_jobs',
    'get_assistant_job',
    'create_assistant_job',
    'update_assistant_job',
    'delete_assistant_job',
  ]

  const memberUser = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('member', 'user')).map((t) => t.name),
  )
  const ownerApiKey = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'api_key')).map((t) => t.name),
  )
  const readonlyUser = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('readonly', 'user')).map((t) => t.name),
  )
  const billingUser = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('billing', 'user')).map((t) => t.name),
  )

  for (const name of jobTools) {
    assert(memberUser.has(name), `member user should have ${name}`)
    assertEquals(ownerApiKey.has(name), false, `api_key should not have ${name}`)
    assertEquals(readonlyUser.has(name), false, `readonly should not have ${name}`)
    assertEquals(billingUser.has(name), false, `billing should not have ${name}`)
  }
})

Deno.test('update_timeline_note MCP tool & patch validation enforce permissions and fields', () => {
  assertEquals(isWriteMcpTool('update_timeline_note'), true)

  const apiKeyMember = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('member', 'api_key')).map((t) => t.name),
  )
  const userOwner = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'user')).map((t) => t.name),
  )
  const readonlyUser = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('readonly', 'user')).map((t) => t.name),
  )
  const billingUser = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('billing', 'user')).map((t) => t.name),
  )

  assert(apiKeyMember.has('update_timeline_note'))
  assert(userOwner.has('update_timeline_note'))
  assertEquals(readonlyUser.has('update_timeline_note'), false)
  assertEquals(billingUser.has('update_timeline_note'), false)

  const bodyOnly = validateTimelineNotePatchBody({ body: '## Summary\n- **Fixed** markdown' })
  assertEquals(bodyOnly.hasBody, true)
  assertEquals(bodyOnly.body, '## Summary\n- **Fixed** markdown')
  assertEquals(bodyOnly.title, undefined)

  const clearBody = validateTimelineNotePatchBody({ body: null })
  assertEquals(clearBody.hasBody, true)
  assertEquals(clearBody.body, null)

  assertThrows(() => validateTimelineNotePatchBody({}))
  assertThrows(() => validateTimelineNotePatchBody({ kind: 'conversion' }))
  assertThrows(() => validateTimelineNotePatchBody({ title: '   ' }))
  assertThrows(() => validateTimelineNotePatchBody({ entity_id: 'nope' }))
})

Deno.test('ask_ai_assistant MCP tool is scoped to owner/admin/member API keys and hidden from users/readonly/billing/recursive runs', () => {
  assertEquals(isWriteMcpTool('ask_ai_assistant'), true)

  const ownerKey = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'api_key')).map((t) => t.name),
  )
  const adminKey = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('admin', 'api_key')).map((t) => t.name),
  )
  const memberKey = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('member', 'api_key')).map((t) => t.name),
  )
  const readonlyKey = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('readonly', 'api_key')).map((t) => t.name),
  )
  const billingKey = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('billing', 'api_key')).map((t) => t.name),
  )
  const ownerUser = new Set(
    filterToolsForAuth(listMcpTools(), fakeAuth('owner', 'user')).map((t) => t.name),
  )
  const delegatedInner = new Set(
    filterToolsForAuth(listMcpTools(), {
      ...fakeAuth('owner', 'api_key'),
      allowDelegatedAgentEmail: true,
    }).map((t) => t.name),
  )

  assert(ownerKey.has('ask_ai_assistant'))
  assert(adminKey.has('ask_ai_assistant'))
  assert(memberKey.has('ask_ai_assistant'))
  assertEquals(ownerKey.has('send_agent_email'), false)

  assertEquals(readonlyKey.has('ask_ai_assistant'), false)
  assertEquals(billingKey.has('ask_ai_assistant'), false)
  assertEquals(ownerUser.has('ask_ai_assistant'), false)

  assertEquals(delegatedInner.has('ask_ai_assistant'), false)
  assert(delegatedInner.has('send_agent_email'))
})
