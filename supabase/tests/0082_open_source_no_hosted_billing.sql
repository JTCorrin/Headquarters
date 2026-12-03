begin;

select plan(9);

-- 1. Hosted billing tables, policies, triggers, and RPCs are gone.
select ok(
  to_regclass('public.hosted_subscriptions') is null,
  'public.hosted_subscriptions table is removed'
);

select ok(
  to_regclass('private.hosted_billing_config') is null,
  'private.hosted_billing_config table is removed'
);

select is(
  (
    select count(*)::integer
    from pg_policies
    where schemaname = 'public'
      and policyname = 'hosted_subscription_required'
  ),
  0,
  'no hosted_subscription_required policies remain'
);

select is(
  (
    select count(*)::integer
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and not t.tgisinternal
      and t.tgname in (
        'hosted_subscription_required',
        'bind_hosted_subscription',
        'hosted_seat_limit'
      )
  ),
  0,
  'no hosted billing triggers remain'
);

select ok(
  to_regprocedure('public.hosted_org_access(uuid)') is null,
  'public.hosted_org_access RPC is removed'
);

-- 2. Unrestricted org creation and >3 active members work without any seat cap.
create temporary table _oss_fixture (
  owner_id uuid,
  member_a uuid,
  member_b uuid,
  member_c uuid,
  outsider_id uuid,
  org_id uuid
) on commit drop;

create or replace function pg_temp.make_user(p_email text)
returns uuid
language plpgsql
as $$
declare
  uid uuid := gen_random_uuid();
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  )
  values (
    '00000000-0000-0000-0000-000000000000',
    uid, 'authenticated', 'authenticated', p_email,
    extensions.crypt('oss-password', extensions.gen_salt('bf')),
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb,
    now(), now(), '', '', '', ''
  );
  return uid;
end;
$$;

insert into _oss_fixture (owner_id, member_a, member_b, member_c, outsider_id)
values (
  pg_temp.make_user('oss-owner@example.test'),
  pg_temp.make_user('oss-member-a@example.test'),
  pg_temp.make_user('oss-member-b@example.test'),
  pg_temp.make_user('oss-member-c@example.test'),
  pg_temp.make_user('oss-outsider@example.test')
);

select set_config('request.jwt.claim.sub', (select owner_id::text from _oss_fixture), true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config(
  'request.jwt.claims',
  json_build_object('sub', (select owner_id::text from _oss_fixture), 'role', 'authenticated')::text,
  true
);

set local role authenticated;
do $$
declare
  created_org uuid;
begin
  created_org := (
    public.create_organisation(
      'Open Source Org',
      'oss-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8),
      'GB',
      'GBP',
      'UTC'
    )
  ).id;
  perform set_config('app.test_oss_org_id', created_org::text, true);
end;
$$;
reset role;

update _oss_fixture set org_id = current_setting('app.test_oss_org_id')::uuid;

select ok(
  (select org_id is not null from _oss_fixture),
  'authenticated user creates an organisation without any subscription'
);

insert into public.memberships (org_id, user_id, role, status)
select org_id, member_a, 'member', 'active' from _oss_fixture
union all
select org_id, member_b, 'admin', 'active' from _oss_fixture
union all
select org_id, member_c, 'billing', 'active' from _oss_fixture;

select is(
  (
    select count(*)::integer
    from public.memberships m, _oss_fixture f
    where m.org_id = f.org_id and m.status = 'active'
  ),
  4,
  'organisations support more than three active members without a hosted seat limit'
);

-- 3. Restored tenancy helpers enforce active membership and soft-deleted org exclusion.
select ok(
  private.has_org_role((select org_id from _oss_fixture), array['owner']),
  'private.has_org_role grants access to active owner'
);

update public.organisations
set deleted_at = now()
where id = (select org_id from _oss_fixture);

select ok(
  private.current_membership_id((select org_id from _oss_fixture)) is null,
  'private.current_membership_id excludes soft-deleted organisations'
);

select * from finish();

rollback;
