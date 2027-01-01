begin;
select plan(8);

create temporary table inbox_users (id uuid default gen_random_uuid(), role text);
grant select on inbox_users to authenticated;
insert into inbox_users (role) values ('owner'), ('admin'), ('member');
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'inbox-' || role || '@example.test', '{}', '{}', now(), now()
from inbox_users;
insert into public.organisations (name, slug, country_code, default_currency)
values ('Agent Inbox', 'test-agent-inbox', 'GB', 'GBP');
insert into public.memberships (org_id, user_id, role, status)
select o.id, u.id, u.role, 'active'
from public.organisations o cross join inbox_users u where o.slug = 'test-agent-inbox';
with account as (
  insert into public.org_agent_email_accounts (org_id, email_address, smtp_host, smtp_port, smtp_username)
  select id, 'agent@example.test', 'smtp.example.test', 587, 'agent'
  from public.organisations where slug = 'test-agent-inbox'
  returning id, org_id
)
insert into public.org_agent_email_runs (org_id, account_id, direction, sender_email, subject, status, review_version, inbox_body)
select org_id, id, 'inbound', 'customer@example.test', 'Inbox fixture', 'pending_review', 1, 'External correspondence'
from account;

select throws_ok($$
  update public.org_agent_email_runs r set matched_membership_id = m.id
  from public.memberships m where r.org_id = m.org_id and m.role = 'member' and r.subject = 'Inbox fixture'
$$, '23514', null, 'External mail cannot be exposed via the member own-runs policy');

set local role authenticated;
select set_config('request.jwt.claim.sub', (select id::text from inbox_users where role = 'member'), true);
select is((select count(*) from public.org_agent_email_runs where subject = 'Inbox fixture'), 0::bigint,
          'Members cannot read external messages');
select set_config('request.jwt.claim.sub', (select id::text from inbox_users where role = 'admin'), true);
select is((select inbox_body from public.org_agent_email_runs where subject = 'Inbox fixture'), 'External correspondence',
          'Admins can read external messages');
select set_config('request.jwt.claim.sub', (select id::text from inbox_users where role = 'owner'), true);
select is((select inbox_body from public.org_agent_email_runs where subject = 'Inbox fixture'), 'External correspondence',
          'Owners can read external messages');
select ok(not has_table_privilege('authenticated', 'public.org_agent_email_runs', 'UPDATE'),
          'Users cannot write decisions outside the API');
reset role;

with claimed as (
  update public.org_agent_email_runs
  set status = 'sending', reply_text = 'Approved', reviewed_by = auth.uid(), reviewed_at = now(),
      review_version = 2, outbound_message_id = '<approved@example.test>'
  where subject = 'Inbox fixture' and status = 'pending_review' and review_version = 1 returning id
)
select is((select count(*) from claimed), 1::bigint, 'Approval claims the pending message');
with stale as (
  update public.org_agent_email_runs
  set status = 'denied', reviewed_by = auth.uid(), reviewed_at = now(), review_version = 2
  where subject = 'Inbox fixture' and status = 'pending_review' and review_version = 1 returning id
)
select is((select count(*) from stale), 0::bigint, 'A stale review cannot change the decision');

update public.org_agent_email_accounts set sync_uidvalidity = 1, sync_high_uid = 100, sync_lease_holder = 'fixture'
where email_address = 'agent@example.test';
select public.release_agent_email_sync_lease(id, 'fixture', 2, 5, true)
from public.org_agent_email_accounts where email_address = 'agent@example.test';
select is((select sync_high_uid from public.org_agent_email_accounts where email_address = 'agent@example.test'),
          5::bigint, 'Reset the agent mailbox baseline when IMAP UIDVALIDITY changes');

select * from finish();
rollback;
