import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1'
import {
  buildMicrosoftCalendarAuthUrl,
  buildMicrosoftEventPayload,
  createLiveMicrosoftCalendarClient,
  exchangeMicrosoftCalendarAuthCode,
  resolveMicrosoftCalendarOAuthConfig,
  toGraphUtcDateTime,
} from '../_shared/microsoft-calendar.ts'

Deno.test('resolveMicrosoftCalendarOAuthConfig falls back to MICROSOFT_MAILBOX_* vars', () => {
  const env: Record<string, string> = {
    MICROSOFT_MAILBOX_CLIENT_ID: 'mb-client',
    MICROSOFT_MAILBOX_CLIENT_SECRET: 'mb-secret',
    MICROSOFT_MAILBOX_REDIRECT_URI: 'https://hq.example.test/settings/mailbox-oauth/callback',
  }
  const config = resolveMicrosoftCalendarOAuthConfig((k) => env[k])
  assertEquals(config, {
    clientId: 'mb-client',
    clientSecret: 'mb-secret',
    redirectUri: 'https://hq.example.test/settings/mailbox-oauth/callback',
    tenantId: 'common',
  })

  env.MICROSOFT_CALENDAR_CLIENT_ID = 'cal-client'
  env.MICROSOFT_CALENDAR_TENANT_ID = 'my-tenant'
  const overridden = resolveMicrosoftCalendarOAuthConfig((k) => env[k])
  assertEquals(overridden.clientId, 'cal-client')
  assertEquals(overridden.clientSecret, 'mb-secret')
  assertEquals(overridden.tenantId, 'my-tenant')
})

Deno.test('buildMicrosoftCalendarAuthUrl requests Calendars.ReadWrite and offline_access', () => {
  const url = buildMicrosoftCalendarAuthUrl({
    clientId: 'app-id',
    redirectUri: 'https://hq.example.test/settings/mailbox-oauth/callback',
    state: 'cal_ms_1234567890abcdef',
  })
  const parsed = new URL(url)
  assertEquals(parsed.origin, 'https://login.microsoftonline.com')
  assertEquals(parsed.pathname, '/common/oauth2/v2.0/authorize')
  assertEquals(parsed.searchParams.get('client_id'), 'app-id')
  assertEquals(parsed.searchParams.get('state'), 'cal_ms_1234567890abcdef')
  const scope = parsed.searchParams.get('scope') ?? ''
  assertStringIncludes(scope, 'offline_access')
  assertStringIncludes(scope, 'https://graph.microsoft.com/Calendars.ReadWrite')
})

Deno.test('toGraphUtcDateTime strips trailing Z and uses UTC timeZone', () => {
  assertEquals(toGraphUtcDateTime('2026-12-11T14:30:00Z'), {
    dateTime: '2026-12-11T14:30:00.000',
    timeZone: 'UTC',
  })
  assertEquals(toGraphUtcDateTime('2026-12-11T15:30:00+01:00'), {
    dateTime: '2026-12-11T14:30:00.000',
    timeZone: 'UTC',
  })
})

Deno.test('buildMicrosoftEventPayload maps meeting fields to Graph event shape', () => {
  const payload = buildMicrosoftEventPayload({
    title: 'Quarterly Review',
    starts_at: '2026-12-11T10:00:00Z',
    ends_at: '2026-12-11T11:00:00Z',
    timezone: 'Europe/London',
    location: 'Room 4B',
    meeting_url: 'https://teams.microsoft.com/l/meetup-join/abc',
    description: 'Agenda attached',
  })
  assertEquals(payload, {
    subject: 'Quarterly Review',
    start: { dateTime: '2026-12-11T10:00:00.000', timeZone: 'UTC' },
    end: { dateTime: '2026-12-11T11:00:00.000', timeZone: 'UTC' },
    body: {
      contentType: 'text',
      content: 'Meeting URL: https://teams.microsoft.com/l/meetup-join/abc\n\nAgenda attached',
    },
    location: { displayName: 'Room 4B' },
  })
})

Deno.test('exchangeMicrosoftCalendarAuthCode extracts email from id_token', async () => {
  const payloadB64 = btoa(JSON.stringify({ preferred_username: 'Joe@CorrinData.com' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  const fakeIdToken = `hdr.${payloadB64}.sig`

  const res = await exchangeMicrosoftCalendarAuthCode('code-123', {
    getEnv: (k) =>
      ({
        MICROSOFT_MAILBOX_CLIENT_ID: 'cid',
        MICROSOFT_MAILBOX_CLIENT_SECRET: 'csec',
        MICROSOFT_MAILBOX_REDIRECT_URI: 'https://hq.example.test/settings/mailbox-oauth/callback',
      })[k],
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: 'acc-1',
            refresh_token: 'ref-1',
            expires_in: 3600,
            id_token: fakeIdToken,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
  })

  assertEquals(res.access_token, 'acc-1')
  assertEquals(res.refresh_token, 'ref-1')
  assertEquals(res.account_email, 'joe@corrindata.com')
})

Deno.test('createLiveMicrosoftCalendarClient creates, patches, and deletes events', async () => {
  const calls: Array<{ url: string; method: string }> = []
  const client = createLiveMicrosoftCalendarClient(
    {
      access_token: 'valid-token',
      expiry: new Date(Date.now() + 600_000).toISOString(),
    },
    {
      fetchImpl: (input, init) => {
        const url = typeof input === 'string' ? input : input.toString()
        const method = init?.method ?? 'GET'
        calls.push({ url, method })
        if (method === 'POST') {
          return Promise.resolve(
            new Response(JSON.stringify({ id: 'ms-evt-1' }), { status: 201 }),
          )
        }
        if (method === 'PATCH') {
          return Promise.resolve(
            new Response(JSON.stringify({ id: 'ms-evt-1' }), { status: 200 }),
          )
        }
        return Promise.resolve(new Response(null, { status: 404 }))
      },
    },
  )

  const created = await client.insertEvent('primary', {
    title: 'Intro',
    starts_at: '2026-12-11T09:00:00Z',
    ends_at: '2026-12-11T09:30:00Z',
    timezone: 'UTC',
  })
  assertEquals(created.id, 'ms-evt-1')

  await client.patchEvent('primary', 'ms-evt-1', {
    title: 'Intro Updated',
    starts_at: '2026-12-11T09:00:00Z',
    ends_at: '2026-12-11T10:00:00Z',
    timezone: 'UTC',
  })

  await client.deleteEvent('primary', 'ms-evt-1')

  assertEquals(calls, [
    { url: 'https://graph.microsoft.com/v1.0/me/events', method: 'POST' },
    { url: 'https://graph.microsoft.com/v1.0/me/events/ms-evt-1', method: 'PATCH' },
    { url: 'https://graph.microsoft.com/v1.0/me/events/ms-evt-1', method: 'DELETE' },
  ])
})
