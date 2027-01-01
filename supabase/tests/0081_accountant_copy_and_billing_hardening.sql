-- Third-party invoice copy settings + Accountant/Billing role hardening & private AI thread isolation.

begin;
select plan(23);

select has_column('public', 'org_invoice_email_accounts', 'copy_enabled', 'copy_enabled column exists');
select has_column('public', 'org_invoice_email_accounts', 'copy_recipients', 'copy_recipients column exists');
select has_column('public', 'org_invoice_email_accounts', 'copy_subject_template', 'copy_subject_template column exists');
select has_column('public', 'org_invoice_email_accounts', 'copy_body_template', 'copy_body_template column exists');

select ok(
  not has_function_privilege(
    'authenticated',
    'public.record_invoice_copy_email_audit(uuid, uuid, text, jsonb)',
    'execute'
  ),
  'authenticated cannot call record_invoice_copy_email_audit'
);

select ok(
  has_function_privilege(
    'service_role',
    'public.record_invoice_copy_email_audit(uuid, uuid, text, jsonb)',
    'execute'
  ),
  'service_role can call record_invoice_copy_email_audit'
);

select ok(
  has_function_privilege(
    'authenticated',
    'private.document_is_financial_attachment(uuid, uuid)',
    'execute'
  ),
  'authenticated can evaluate private.document_is_financial_attachment in documents RLS'
);

select ok(
  has_function_privilege(
    'service_role',
    'public.browse_entity_documents(uuid, text, uuid, uuid)',
    'execute'
  ),
  'service_role can call browse_entity_documents for API-key MCP'
);

create temporary table _acc_fixture (
  owner_id uuid,
  billing_id uuid,
  org_id uuid,
  owner_membership_id uuid,
  billing_membership_id uuid,
  client_id uuid,
  vendor_id uuid,
  bill_id uuid,
  bill_doc_id uuid,
  client_doc_id uuid,
  owner_thread_id uuid,
  billing_thread_id uuid
) on commit drop;

grant all on table _acc_fixture to authenticated;
grant all on table _acc_fixture to service_role;

create or replace function pg_temp.make_auth_user(p_email text, p_name text)
returns uuid
language plpgsql
as $$
declare
  created_id uuid := gen_random_uuid();
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  )
  values (
    '00000000-0000-0000-0000-000000000000',
    created_id, 'authenticated', 'authenticated', p_email,
    extensions.crypt('acc-password', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('display_name', p_name),
    now(), now(), '', '', '', ''
  );
  return created_id;
end;
$$;

create or replace function pg_temp.as_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
end;
$$;
grant execute on function pg_temp.as_user(uuid) to authenticated;

insert into _acc_fixture (owner_id, billing_id)
values (
  pg_temp.make_auth_user('acc-owner@example.test', 'Acc Owner'),
  pg_temp.make_auth_user('acc-billing@example.test', 'Acc Accountant')
);

with created_org as (
  insert into public.organisations (name, slug, country_code, default_currency)
  values (
    'Acc Org',
    'acc-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
    'GB',
    'GBP'
  )
  returning id
)
update _acc_fixture set org_id = created_org.id from created_org;

with m_owner as (
  insert into public.memberships (org_id, user_id, role, status)
  select org_id, owner_id, 'owner', 'active' from _acc_fixture
  returning id
)
update _acc_fixture set owner_membership_id = m_owner.id from m_owner;

with m_billing as (
  insert into public.memberships (org_id, user_id, role, status)
  select org_id, billing_id, 'billing', 'active' from _acc_fixture
  returning id
)
update _acc_fixture set billing_membership_id = m_billing.id from m_billing;

-- Seed client, vendor, bill, timeline events, documents, and private assistant threads
with c as (
  insert into public.clients (org_id, name, created_by, updated_by)
  select org_id, 'Acme Client', owner_id, owner_id from _acc_fixture
  returning id
)
update _acc_fixture set client_id = c.id from c;

with v as (
  insert into public.vendors (org_id, name, created_by, updated_by)
  select org_id, 'Cloud Vendor', owner_id, owner_id from _acc_fixture
  returning id
)
update _acc_fixture set vendor_id = v.id from v;

select pg_temp.as_user((select owner_id from _acc_fixture));

update _acc_fixture
set bill_id = (public.create_bill_draft(
  org_id,
  jsonb_build_object(
    'vendor_id', vendor_id,
    'number', 'ACC-BILL-1',
    'currency', 'GBP',
    'issue_on', current_date,
    'due_on', current_date + 30
  )
) #>> '{bill,id}')::uuid;

-- Seed timeline events: one on client (non-financial CRM note), one on bill (financial)
insert into public.timeline_events (org_id, entity_type, entity_id, kind, title, actor_type, actor_id)
select org_id, 'client', client_id, 'note', 'Private client note', 'user', owner_id from _acc_fixture;

insert into public.timeline_events (org_id, entity_type, entity_id, kind, title, actor_type, actor_id)
select org_id, 'bill', bill_id, 'status', 'Bill approved', 'user', owner_id from _acc_fixture;

-- Seed bill document and client document
with bd as (
  insert into public.documents (
    org_id, bucket, storage_path, name, category, mime_type, size_bytes, sha256, status, uploaded_at, created_by, updated_by
  )
  select
    org_id, 'org-documents', org_id::text || '/bill-receipt.pdf',
    'vendor-receipt.pdf', 'receipt', 'application/pdf', 1234,
    repeat('a', 64), 'ready', now(), owner_id, owner_id
  from _acc_fixture
  returning id
)
update _acc_fixture set bill_doc_id = bd.id from bd;

insert into public.document_links (org_id, document_id, entity_type, entity_id, created_by, updated_by)
select org_id, bill_doc_id, 'bill', bill_id, owner_id, owner_id from _acc_fixture;

with cd as (
  insert into public.documents (
    org_id, bucket, storage_path, name, category, mime_type, size_bytes, sha256, status, uploaded_at, created_by, updated_by
  )
  select
    org_id, 'org-documents', org_id::text || '/client-contract.pdf',
    'client-contract.pdf', 'contract', 'application/pdf', 2345,
    repeat('b', 64), 'ready', now(), owner_id, owner_id
  from _acc_fixture
  returning id
)
update _acc_fixture set client_doc_id = cd.id from cd;

insert into public.document_links (org_id, document_id, entity_type, entity_id, created_by, updated_by)
select org_id, client_doc_id, 'client', client_id, owner_id, owner_id from _acc_fixture;

-- 1. Third-party invoice copy validation & persistence
select pg_temp.as_user((select owner_id from _acc_fixture));

select throws_ok(
  $$select public.upsert_org_invoice_email_account(
      (select org_id from _acc_fixture),
      'invoices@example.test', 'Invoices', null,
      'smtp.example.test', 465, 'tls', 'invoices@example.test', 'secret-password',
      null, null,
      true, '{}'::text[], null, null
    )$$,
  '22023',
  'At least one copy recipient email is required when third-party invoice copy is enabled',
  'enabling copy without recipients is rejected'
);

select throws_ok(
  $$select public.upsert_org_invoice_email_account(
      (select org_id from _acc_fixture),
      'invoices@example.test', 'Invoices', null,
      'smtp.example.test', 465, 'tls', 'invoices@example.test', 'secret-password',
      null, null,
      true, array['not-an-email'], null, null
    )$$,
  '22023',
  'copy_recipients contains an invalid email address',
  'invalid copy recipient email is rejected'
);

select lives_ok(
  $$select public.upsert_org_invoice_email_account(
      (select org_id from _acc_fixture),
      'invoices@example.test', 'Invoices', null,
      'smtp.example.test', 465, 'tls', 'invoices@example.test', 'secret-password',
      null, null,
      true, array['  Accountant@Example.TEST ', 'accountant@example.test', 'books@example.test'],
      'Copy {{invoice_number}}', 'Attached for books'
    )$$,
  'owner can save third-party copy settings with normalized deduplicated recipients'
);

select is(
  (select public.get_org_invoice_email_account(org_id) -> 'copy_recipients' from _acc_fixture),
  '["accountant@example.test", "books@example.test"]'::jsonb,
  'copy_recipients are normalized and deduplicated in public JSON'
);

select is(
  (select (public.read_org_invoice_email_credentials(org_id) ->> 'copy_enabled')::boolean from _acc_fixture),
  true,
  'read_org_invoice_email_credentials exposes copy_enabled'
);

-- 2. Accountant (`billing`) can resolve AI integrations for the AI Assistant
select pg_temp.as_user((select billing_id from _acc_fixture));

select lives_ok(
  $$select public.list_ai_integrations((select org_id from _acc_fixture))$$,
  'billing member can call list_ai_integrations for AI Assistant'
);

-- 3. Accountant (`billing`) timeline & document RLS enforcement
set local role authenticated;
select pg_temp.as_user((select billing_id from _acc_fixture));

select is(
  (select count(*)::integer from public.timeline_events where org_id = (select org_id from _acc_fixture)),
  1,
  'billing only sees financial (bill/invoice) timeline events'
);

select is(
  (select entity_type from public.timeline_events where org_id = (select org_id from _acc_fixture) limit 1),
  'bill',
  'billing timeline event is the bill event'
);

select is(
  (select count(*)::integer from public.documents where org_id = (select org_id from _acc_fixture)),
  1,
  'billing only sees documents linked to bills/invoices'
);

select is(
  (select id from public.documents where org_id = (select org_id from _acc_fixture) limit 1),
  (select bill_doc_id from _acc_fixture),
  'billing visible document is the bill attachment'
);

select lives_ok(
  $$select public.browse_entity_documents(
      (select org_id from _acc_fixture),
      'bill',
      (select bill_id from _acc_fixture)
    )$$,
  'billing can browse bill attachments'
);

select throws_ok(
  $$select public.browse_entity_documents(
      (select org_id from _acc_fixture),
      'client',
      (select client_id from _acc_fixture)
    )$$,
  '42501',
  'This action is not permitted',
  'billing cannot browse client documents'
);

-- 4. Private AI Assistant threads isolation between owner and billing
select pg_temp.as_user((select owner_id from _acc_fixture));
with ot as (
  insert into public.assistant_threads (org_id, owner_membership_id, created_by, updated_by, title)
  select org_id, owner_membership_id, owner_id, owner_id, 'Owner private chat' from _acc_fixture
  returning id
)
update _acc_fixture set owner_thread_id = ot.id from ot;

select pg_temp.as_user((select billing_id from _acc_fixture));
with bt as (
  insert into public.assistant_threads (org_id, owner_membership_id, created_by, updated_by, title)
  select org_id, billing_membership_id, billing_id, billing_id, 'Accountant private chat' from _acc_fixture
  returning id
)
update _acc_fixture set billing_thread_id = bt.id from bt;

select is(
  (select count(*)::integer from public.assistant_threads where org_id = (select org_id from _acc_fixture)),
  1,
  'billing user sees only their own assistant threads'
);

select pg_temp.as_user((select owner_id from _acc_fixture));
select is(
  (select count(*)::integer from public.assistant_threads where org_id = (select org_id from _acc_fixture)),
  1,
  'owner sees only their own assistant threads and not the accountant threads'
);

select is(
  (select count(*)::integer from public.documents where org_id = (select org_id from _acc_fixture)),
  2,
  'owner can directly select all org documents via RLS without 42501'
);

reset role;
select * from finish();
rollback;
