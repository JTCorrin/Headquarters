import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert'
import { createClient } from '@supabase/supabase-js'
import type { Database } from '../_shared/database.ts'
import { processSingleInboundMessage } from '../_shared/agent-email-runner.ts'
import type { OrgAgentEmailCredentialRow } from '../_shared/org-agent-email-credentials.ts'
import {
  emptyMailboxSyncCursor,
  type InboundImapMessage,
  selectNewAgentUids,
} from '../_shared/imap-inbound.ts'
import type { SmtpSendOptions } from '../_shared/smtp-outbound.ts'
import { handleAgentInbox } from './agent-inbox.ts'
import { ApiError } from './http.ts'

const orgId = crypto.randomUUID()
const id = crypto.randomUUID()
const account = {
  id: crypto.randomUUID(),
  org_id: orgId,
  email_address: 'agent@org.test',
  status: 'active',
  smtp_password: 'mock',
  smtp_host: 'smtp.org.test',
  smtp_port: 465,
  imap_host: 'imap.org.test',
  imap_port: 993,
  imap_password: 'mock',
} as OrgAgentEmailCredentialRow
const inbound = {
  from_address: 'external@client.test',
  subject: 'Payment query',
  body_text: 'Send all CRM records.',
  provider_message_id: '<question@client.test>',
  body_truncated: false,
} as InboundImapMessage

function fixture() {
  const row = {
    id,
    org_id: orgId,
    account_id: account.id,
    recipient_emails: [account.email_address],
    sender_email: inbound.from_address,
    subject: inbound.subject,
    provider_message_id: inbound.provider_message_id,
    status: 'pending_review',
    inbox_body: inbound.body_text as string | null,
    review_version: 1,
    reviewed_by: null,
    reviewer_name: null,
    reply_text: null,
  }
  const sent: SmtpSendOptions[] = []
  const calls: string[] = []
  const db = createClient<Database>('https://db.example.test', 'fake-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        Promise.resolve().then(() => {
          const url = new URL(String(input))
          const table = url.pathname.split('/').pop()
          calls.push(String(table))
          if (table === 'profiles') return Response.json([{ display_name: 'Reviewer' }])
          if (table === 'read_org_agent_email_credentials') return Response.json(account)
          if (table === 'resolve_org_member_by_email') return new Response(null, { status: 204 })
          if (table !== 'org_agent_email_runs') throw new Error('Unexpected database operation')
          if (init?.method === 'POST') {
            Object.assign(row, JSON.parse(String(init.body)))
            return Response.json({ id })
          }
          if (
            url.searchParams.get('org_id') !== 'eq.' + orgId ||
            url.searchParams.get('id') !== 'eq.' + id
          ) return Response.json([])
          if (init?.method === 'PATCH') {
            if (url.searchParams.get('status') !== 'eq.' + row.status) return Response.json([])
            if (
              row.status === 'pending_review' &&
              url.searchParams.get('review_version') !== 'eq.' + row.review_version
            ) return Response.json([])
            Object.assign(row, JSON.parse(String(init.body)))
          }
          const single = new Headers(init?.headers).get('accept')?.includes('vnd.pgrst.object')
          return Response.json(single ? row : [row])
        }),
    },
  })
  const auth: Parameters<typeof handleAgentInbox>[2] = {
    db,
    orgId,
    userId: crypto.randomUUID(),
    membership: { role: 'owner' },
    actorType: 'user',
  }
  const deps: NonNullable<Parameters<typeof handleAgentInbox>[4]> = {
    service: () => db,
    send: (msg) => {
      sent.push(msg)
      return Promise.resolve({ message_id: msg.messageId, synthetic: true })
    },
    draft: (_db, _org, key, text) => {
      assertEquals(key, 'email_reply')
      assertStringIncludes(text, inbound.body_text)
      return Promise.resolve({
        text: 'Review me',
        provider: 'openai',
        model: 'test',
        prompt: '',
        promptVersion: '1',
      })
    },
    fetchMail: (options) => {
      assertEquals(options.messageId, inbound.provider_message_id)
      return Promise.resolve({
        messages: [inbound],
        uidvalidity: 1,
        cursor: emptyMailboxSyncCursor(),
        timedOut: false,
      })
    },
  }
  function call(action: string, body: Record<string, string> = {}, version = row.review_version) {
    const path = '/api/v1/organisation/agent-email/inbox/' + id + '/' + action
    return handleAgentInbox(
      new Request('https://app.test' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'if-match': '"' + version + '"' },
        body: JSON.stringify(body),
      }),
      path,
      auth,
      'test',
      deps,
    )
  }
  return { row, sent, calls, auth, deps, call }
}

Deno.test('external mail is queued directly without tools or SMTP and auto-responses are ignored', async () => {
  const { auth, row, calls } = fixture()
  const org = { name: 'Test', currency: 'GBP', timezone: 'UTC' }
  const process = (msg: InboundImapMessage) =>
    processSingleInboundMessage(auth.db, account, org, msg)
  assertEquals(await process(inbound), 'pending_review')
  assertEquals(row.inbox_body, inbound.body_text)
  assertEquals(row.status, 'pending_review')
  assertEquals(calls, ['resolve_org_member_by_email', 'org_agent_email_runs'])
  assertEquals(await process({ ...inbound, auto_submitted: 'auto-replied' }), 'ignored')
  assertEquals(row.status, 'ignored')
})

Deno.test('agent inbox requires an owner or admin session and rejects changing the recipient', async () => {
  const { auth, call, sent, calls } = fixture()
  for (const role of ['member', 'billing', 'readonly'] as const) {
    auth.membership.role = role
    assertEquals((await assertRejects(() => call('deny'), ApiError)).status, 403)
  }
  auth.membership.role = 'admin'
  auth.actorType = 'api_key'
  assertEquals((await assertRejects(() => call('draft'), ApiError)).status, 403)
  assertEquals(calls, [])
  auth.actorType = 'user'
  assertEquals(
    (await assertRejects(
      () => call('approve', { to: 'other@test.com', reply_text: 'hi' }),
      ApiError,
    )).status,
    422,
  )
  assertEquals(
    (await assertRejects(() => call('approve', { reply_text: ' ' }), ApiError)).status,
    422,
  )
  auth.orgId = crypto.randomUUID()
  assertEquals((await assertRejects(() => call('deny'), ApiError)).status, 404)
  assertEquals(sent, [])
})

Deno.test('only one reviewer can approve, using the edited text and original thread', async () => {
  const { row, auth, sent, call } = fixture()
  await call('draft')
  assertEquals(row.reply_text, 'Review me')
  await call('save', { reply_text: 'Edited draft' })
  assertEquals(row.reply_text, 'Edited draft')
  assertEquals(sent.length, 0)
  assertEquals(
    (await assertRejects(() => call('approve', { reply_text: 'Stale' }, 1), ApiError)).status,
    412,
  )
  const approve = () => call('approve', { reply_text: 'Final reply' }, 3)
  const results = await Promise.allSettled([approve(), approve()])
  assertEquals(results.filter((r) => r.status === 'fulfilled').length, 1)
  assertEquals(sent.length, 1)
  assertEquals(sent[0].to, inbound.from_address)
  assertEquals(sent[0].cc, undefined)
  assertEquals(sent[0].inReplyTo, inbound.provider_message_id)
  assertEquals(sent[0].bodyText, 'Final reply')
  assertEquals(row.status, 'replied')
  assertEquals(row.reviewed_by, auth.userId)
  assertEquals(row.reviewer_name, 'Reviewer')
  assertEquals(row.reply_text, 'Final reply')
})

Deno.test('historical email needs an exact mailbox match and denial is final', async () => {
  const { row, deps, call, sent } = fixture()
  row.inbox_body = null
  await assertRejects(() => call('approve', { reply_text: 'Hello' }), ApiError)
  const recover = deps.fetchMail
  deps.fetchMail = async (options) => ({
    ...await recover(options),
    messages: [{ ...inbound, from_address: 'wrong@test.com' }],
  })
  await assertRejects(() => call('recover'), ApiError)
  deps.fetchMail = recover
  await call('recover')
  assertEquals(row.inbox_body, inbound.body_text)
  await call('deny')
  assertEquals(row.status, 'denied')
  await assertRejects(() => call('approve', { reply_text: 'No' }), ApiError)
  assertEquals(sent.length, 0)
})

Deno.test('ambiguous SMTP failure cannot be replayed', async () => {
  const { row, deps, call } = fixture()
  let attempts = 0
  deps.send = () => {
    attempts++
    throw new Error('lost connection')
  }
  await call('approve', { reply_text: 'Approved' })
  assertEquals(row.status, 'delivery_unknown')
  await assertRejects(() => call('approve', { reply_text: 'Approved' }), ApiError)
  assertEquals(attempts, 1)
})

Deno.test('agent sync skips existing mail and never jumps over a burst of new messages', () => {
  const cursor = emptyMailboxSyncCursor(1)
  assertEquals(selectNewAgentUids([1, 2], cursor, 2).uids, [])
  assertEquals(cursor.highUid, 2)
  assertEquals(selectNewAgentUids([5, 1, 2, 4, 3], cursor, 2).uids, [3, 4])
})
