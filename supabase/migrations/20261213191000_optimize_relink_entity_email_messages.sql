-- Optimize contact/client/lead email relinking so contact and client writes
-- never time out (57014) when an organisation has a large synced mailbox.
--
-- Previously public.relink_entity_email_messages() looped over every inbound
-- email in the org and called private.link_inbound_email_message() per message,
-- re-scanning all contacts/leads/clients/domains on every single contact or
-- client insert (even when primary_email was null).
--
-- Replace with:
-- 1. Short-circuit triggers on INSERT when email/domain is null.
-- 2. Single set-based entity-scoped SQL queries inside relink_entity_email_messages.
-- 3. Partial index on inbound email_messages per org.

-- ---------------------------------------------------------------------------
-- 1. Partial index for org-scoped inbound email relinking
-- ---------------------------------------------------------------------------

create index if not exists email_messages_org_inbound_from_idx
  on public.email_messages (org_id, lower(btrim(from_address::text)))
  where deleted_at is null and direction = 'inbound';

-- ---------------------------------------------------------------------------
-- 2. Set-based, entity-scoped relink_entity_email_messages
-- ---------------------------------------------------------------------------

create or replace function public.relink_entity_email_messages(
  p_org_id uuid,
  p_entity_type text,
  p_entity_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_domain text;
  v_emails text[];
begin
  if p_entity_type not in ('contact', 'lead', 'client') then
    return;
  end if;

  delete from public.email_message_links
  where email_message_links.org_id = p_org_id
    and email_message_links.entity_type = p_entity_type
    and email_message_links.entity_id = p_entity_id
    and email_message_links.link_reason in ('address_match', 'domain_match');

  if p_entity_type = 'contact' then
    select nullif(lower(btrim(c.primary_email::text)), '')
    into v_email
    from public.contacts c
    where c.org_id = p_org_id
      and c.id = p_entity_id
      and c.deleted_at is null;

    if v_email is null then
      return;
    end if;

    with matched as (
      select m.id as message_id
      from public.email_messages m
      where m.org_id = p_org_id
        and m.deleted_at is null
        and m.direction = 'inbound'
        and (
          lower(btrim(coalesce(m.from_address::text, ''))) = v_email
          or exists (
            select 1
            from jsonb_array_elements(coalesce(m.to_addresses, '[]'::jsonb)) e
            where lower(btrim(coalesce(e ->> 'email', ''))) = v_email
          )
          or exists (
            select 1
            from jsonb_array_elements(coalesce(m.cc_addresses, '[]'::jsonb)) e
            where lower(btrim(coalesce(e ->> 'email', ''))) = v_email
          )
        )
    ),
    link_contact as (
      insert into public.email_message_links (
        org_id, message_id, entity_type, entity_id, link_reason
      )
      select p_org_id, matched.message_id, 'contact', p_entity_id, 'address_match'
      from matched
      on conflict do nothing
    ),
    link_leads as (
      insert into public.email_message_links (
        org_id, message_id, entity_type, entity_id, link_reason
      )
      select p_org_id, matched.message_id, 'lead', l.id, 'address_match'
      from matched
      join public.leads l
        on l.org_id = p_org_id
       and l.contact_id = p_entity_id
       and l.deleted_at is null
      on conflict do nothing
    )
    insert into public.email_message_links (
      org_id, message_id, entity_type, entity_id, link_reason
    )
    select p_org_id, matched.message_id, 'client', cc.client_id, 'address_match'
    from matched
    join public.client_contacts cc
      on cc.org_id = p_org_id
     and cc.contact_id = p_entity_id
     and cc.deleted_at is null
    on conflict do nothing;

    return;
  end if;

  if p_entity_type = 'lead' then
    select array_remove(
      array[
        nullif(lower(btrim(l.primary_email::text)), ''),
        nullif(lower(btrim(c.primary_email::text)), '')
      ],
      null
    )
    into v_emails
    from public.leads l
    left join public.contacts c
      on c.org_id = l.org_id
     and c.id = l.contact_id
     and c.deleted_at is null
    where l.org_id = p_org_id
      and l.id = p_entity_id
      and l.deleted_at is null;

    if v_emails is null or coalesce(array_length(v_emails, 1), 0) = 0 then
      return;
    end if;

    insert into public.email_message_links (
      org_id, message_id, entity_type, entity_id, link_reason
    )
    select p_org_id, m.id, 'lead', p_entity_id, 'address_match'
    from public.email_messages m
    where m.org_id = p_org_id
      and m.deleted_at is null
      and m.direction = 'inbound'
      and (
        lower(btrim(coalesce(m.from_address::text, ''))) = any (v_emails)
        or exists (
          select 1
          from jsonb_array_elements(coalesce(m.to_addresses, '[]'::jsonb)) e
          where lower(btrim(coalesce(e ->> 'email', ''))) = any (v_emails)
        )
        or exists (
          select 1
          from jsonb_array_elements(coalesce(m.cc_addresses, '[]'::jsonb)) e
          where lower(btrim(coalesce(e ->> 'email', ''))) = any (v_emails)
        )
      )
    on conflict do nothing;

    return;
  end if;

  -- p_entity_type = 'client'
  select
    nullif(lower(btrim(cl.primary_email::text)), ''),
    nullif(lower(btrim(cl.email_domain::text)), '')
  into v_email, v_domain
  from public.clients cl
  where cl.org_id = p_org_id
    and cl.id = p_entity_id
    and cl.deleted_at is null;

  select array_agg(distinct addr)
  into v_emails
  from (
    select v_email as addr
    where v_email is not null
    union
    select nullif(lower(btrim(c.primary_email::text)), '') as addr
    from public.client_contacts cc
    join public.contacts c
      on c.id = cc.contact_id
     and c.org_id = cc.org_id
     and c.deleted_at is null
    where cc.org_id = p_org_id
      and cc.client_id = p_entity_id
      and cc.deleted_at is null
      and c.primary_email is not null
  ) s
  where addr is not null;

  if coalesce(array_length(v_emails, 1), 0) > 0 then
    insert into public.email_message_links (
      org_id, message_id, entity_type, entity_id, link_reason
    )
    select p_org_id, m.id, 'client', p_entity_id, 'address_match'
    from public.email_messages m
    where m.org_id = p_org_id
      and m.deleted_at is null
      and m.direction = 'inbound'
      and (
        lower(btrim(coalesce(m.from_address::text, ''))) = any (v_emails)
        or exists (
          select 1
          from jsonb_array_elements(coalesce(m.to_addresses, '[]'::jsonb)) e
          where lower(btrim(coalesce(e ->> 'email', ''))) = any (v_emails)
        )
        or exists (
          select 1
          from jsonb_array_elements(coalesce(m.cc_addresses, '[]'::jsonb)) e
          where lower(btrim(coalesce(e ->> 'email', ''))) = any (v_emails)
        )
      )
    on conflict do nothing;
  end if;

  if v_domain is not null then
    insert into public.email_message_links (
      org_id, message_id, entity_type, entity_id, link_reason
    )
    select p_org_id, m.id, 'client', p_entity_id, 'domain_match'
    from public.email_messages m
    where m.org_id = p_org_id
      and m.deleted_at is null
      and m.direction = 'inbound'
      and (
        private.email_address_host(m.from_address::text) = v_domain
        or exists (
          select 1
          from jsonb_array_elements(coalesce(m.to_addresses, '[]'::jsonb)) e
          where private.email_address_host(e ->> 'email') = v_domain
        )
        or exists (
          select 1
          from jsonb_array_elements(coalesce(m.cc_addresses, '[]'::jsonb)) e
          where private.email_address_host(e ->> 'email') = v_domain
        )
      )
    on conflict do nothing;
  end if;
end;
$$;

revoke all on function public.relink_entity_email_messages(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.relink_entity_email_messages(uuid, text, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. Short-circuit triggers on INSERT when no email/domain is present
-- ---------------------------------------------------------------------------

create or replace function private.relink_contact_email_after_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if TG_OP = 'INSERT'
     and nullif(btrim(coalesce(NEW.primary_email::text, '')), '') is null then
    return NEW;
  end if;
  if TG_OP = 'UPDATE'
     and NEW.primary_email is not distinct from OLD.primary_email then
    return NEW;
  end if;
  perform public.relink_entity_email_messages(NEW.org_id, 'contact', NEW.id);
  return NEW;
end;
$$;

revoke all on function private.relink_contact_email_after_change()
  from public, anon, authenticated;

create or replace function private.relink_client_email_after_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if TG_OP = 'INSERT'
     and nullif(btrim(coalesce(NEW.primary_email::text, '')), '') is null
     and nullif(btrim(coalesce(NEW.email_domain::text, '')), '') is null then
    return NEW;
  end if;
  if TG_OP = 'UPDATE'
     and NEW.primary_email is not distinct from OLD.primary_email
     and NEW.email_domain is not distinct from OLD.email_domain then
    return NEW;
  end if;
  perform public.relink_entity_email_messages(NEW.org_id, 'client', NEW.id);
  return NEW;
end;
$$;

revoke all on function private.relink_client_email_after_change()
  from public, anon, authenticated;
