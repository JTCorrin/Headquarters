-- Remove hosted SaaS billing enforcement (Stripe subscriptions, seat caps, claim tokens).
-- Headquarters is open source (MIT) and self-hosted.

-- 1. Drop restrictive hosted_subscription_required policies and hosted billing triggers.
do $$
declare
  p record;
  tr record;
begin
  for p in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and policyname = 'hosted_subscription_required'
  loop
    execute format('drop policy if exists %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;

  for tr in
    select n.nspname as schemaname, c.relname as tablename, t.tgname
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
  loop
    execute format('drop trigger if exists %I on %I.%I', tr.tgname, tr.schemaname, tr.tablename);
  end loop;
end;
$$;

-- 2. Restore org tenancy helpers without hosted_org_access gating.
create or replace function private.has_org_role(
  target_org_id uuid,
  allowed_roles text[] default null
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.organisations o on o.id = m.org_id
    where m.org_id = target_org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and o.deleted_at is null
      and (allowed_roles is null or m.role = any (allowed_roles))
  );
$$;

create or replace function private.current_membership_id(target_org_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.id
  from public.memberships m
  join public.organisations o on o.id = m.org_id
  where m.org_id = target_org_id
    and m.user_id = auth.uid()
    and m.status = 'active'
    and o.deleted_at is null
  limit 1;
$$;

create or replace function private.assert_org_member_manager(
  p_org_id uuid,
  p_allow_admin boolean default true
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor_role text;
begin
  select m.role
  into actor_role
  from public.memberships m
  join public.organisations o on o.id = m.org_id
  where m.org_id = p_org_id
    and m.user_id = auth.uid()
    and m.status = 'active'
    and o.deleted_at is null;

  if actor_role is null
    or (actor_role <> 'owner' and (not p_allow_admin or actor_role <> 'admin'))
  then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return actor_role;
end;
$$;

-- 3. Drop hosted billing functions and tables.
drop function if exists public.hosted_billing_accounts();
drop function if exists public.attach_hosted_subscription(uuid);
drop function if exists public.hosted_owned_organisations();
drop function if exists public.hosted_entitlement_for_user(uuid);
drop function if exists public.recover_hosted_subscription(text, uuid, text);
drop function if exists public.claim_hosted_subscription(text, uuid, text);
drop function if exists private.claim_hosted_subscription(uuid, uuid, text, boolean);
drop function if exists public.lookup_hosted_claim(text);
drop function if exists public.sync_hosted_subscription(uuid, text, text, text, timestamptz, text, text);
drop function if exists private.guard_hosted_seats();
drop function if exists private.bind_new_hosted_organisation();
drop function if exists private.guard_hosted_tenant_write();
drop function if exists public.hosted_org_access(uuid);
drop function if exists private.hosted_org_access(uuid);
drop function if exists public.configure_hosted_billing(boolean);
drop function if exists private.hosted_billing_enabled();

drop table if exists public.hosted_subscriptions;
drop table if exists private.hosted_billing_config;
