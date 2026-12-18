import { assert, assertEquals } from 'jsr:@std/assert@1'
import { listMcpTools } from './mcp.ts'
import { filterToolsForAuth, isWriteMcpTool, type McpActorAuth } from './mcp-extended.ts'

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
  assert(tools.every((t) => !isWriteMcpTool(t.name)))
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
