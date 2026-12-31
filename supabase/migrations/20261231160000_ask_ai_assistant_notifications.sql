-- Notifications support for delegated `ask_ai_assistant` Agent Email sends.
-- Extends user_notifications kind & source_type constraints and provides a
-- service_role-only writer RPC that deep-links to the saved Assistant thread.

set search_path = public, extensions, pg_catalog;

alter table public.user_notifications
  drop constraint if exists user_notifications_kind_check;

alter table public.user_notifications
  add constraint user_notifications_kind_check
  check (
    kind in (
      'email.received',
      'timeline.mention',
      'assistant.job_completed',
      'assistant.job_failed',
      'assistant.email_sent'
    )
  );

alter table public.user_notifications
  drop constraint if exists user_notifications_source_type_check;

alter table public.user_notifications
  add constraint user_notifications_source_type_check
  check (
    source_type in (
      'email_message',
      'timeline_event',
      'assistant_job_run',
      'agent_email_run'
    )
  );

create or replace function public.create_assistant_email_notification(
  p_org_id uuid,
  p_recipient_membership_id uuid,
  p_source_id uuid,
  p_title text,
  p_body text default null,
  p_payload jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  return private.create_user_notification(
    p_org_id,
    p_recipient_membership_id,
    'assistant.email_sent',
    'agent_email_run',
    p_source_id,
    p_title,
    p_body,
    coalesce(p_payload, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.create_assistant_email_notification(
  uuid, uuid, uuid, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.create_assistant_email_notification(
  uuid, uuid, uuid, text, text, jsonb
) to service_role;
