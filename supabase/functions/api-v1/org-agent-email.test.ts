import { assertEquals, assertThrows } from '@std/assert'
import { ApiError } from './http.ts'
import { validateOrgAgentEmailBody } from './org-agent-email.ts'

Deno.test('validateOrgAgentEmailBody accepts valid SMTP-only configuration', () => {
  const result = validateOrgAgentEmailBody({
    email_address: 'Agent@Acme.test ',
    display_name: 'Headquarters Assistant',
    reply_to: 'team@acme.test',
    smtp_host: 'smtp.acme.test',
    smtp_port: 465,
    smtp_security: 'tls',
    smtp_username: 'agent@acme.test',
    smtp_password: 'secret-password',
    inbound_enabled: false,
  })

  assertEquals(result.email_address, 'agent@acme.test')
  assertEquals(result.display_name, 'Headquarters Assistant')
  assertEquals(result.reply_to, 'team@acme.test')
  assertEquals(result.inbound_enabled, false)
  assertEquals(result.sync_interval_minutes, 5)
})

Deno.test('validateOrgAgentEmailBody requires imap_host and imap_port when inbound_enabled is true', () => {
  assertThrows(
    () =>
      validateOrgAgentEmailBody({
        email_address: 'agent@acme.test',
        smtp_host: 'smtp.acme.test',
        smtp_port: 465,
        smtp_security: 'tls',
        smtp_username: 'agent@acme.test',
        inbound_enabled: true,
      }),
    ApiError,
  )

  const ok = validateOrgAgentEmailBody({
    email_address: 'agent@acme.test',
    smtp_host: 'smtp.acme.test',
    smtp_port: 465,
    smtp_security: 'tls',
    smtp_username: 'agent@acme.test',
    inbound_enabled: true,
    imap_host: 'imap.acme.test',
    imap_port: 993,
    imap_security: 'tls',
    sync_interval_minutes: 3,
    inbound_instructions: 'Keep replies concise.',
  })
  assertEquals(ok.inbound_enabled, true)
  assertEquals(ok.imap_host, 'imap.acme.test')
  assertEquals(ok.imap_port, 993)
  assertEquals(ok.sync_interval_minutes, 3)
  assertEquals(ok.inbound_instructions, 'Keep replies concise.')
})

Deno.test('validateOrgAgentEmailBody rejects unknown fields and out-of-range sync intervals', () => {
  assertThrows(
    () =>
      validateOrgAgentEmailBody({
        email_address: 'agent@acme.test',
        smtp_host: 'smtp.acme.test',
        smtp_port: 465,
        smtp_security: 'tls',
        smtp_username: 'agent@acme.test',
        sync_interval_minutes: 120,
      }),
    ApiError,
  )

  assertThrows(
    () =>
      validateOrgAgentEmailBody({
        email_address: 'agent@acme.test',
        smtp_host: 'smtp.acme.test',
        smtp_port: 465,
        smtp_security: 'tls',
        smtp_username: 'agent@acme.test',
        smtp_secret_ref: 'forbidden',
      }),
    ApiError,
  )
})
