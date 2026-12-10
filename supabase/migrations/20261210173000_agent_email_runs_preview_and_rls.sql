-- Add body_preview to org_agent_email_runs and allow non-admin members to read
-- their own agent email runs (matching their active membership) via RLS.

alter table public.org_agent_email_runs
  add column if not exists body_preview text;

alter table public.org_agent_email_runs
  drop constraint if exists org_agent_email_runs_body_preview_length_check;

alter table public.org_agent_email_runs
  add constraint org_agent_email_runs_body_preview_length_check
    check (body_preview is null or char_length(body_preview) <= 1000);

drop policy if exists org_agent_email_runs_select_own on public.org_agent_email_runs;
create policy org_agent_email_runs_select_own
on public.org_agent_email_runs
for select
to authenticated
using (
  matched_membership_id is not null
  and exists (
    select 1
    from public.memberships m
    where m.id = matched_membership_id
      and m.org_id = org_agent_email_runs.org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  )
);

create or replace function public.list_org_agent_email_runs(
  p_org_id uuid,
  p_limit integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  rows jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '42501';
  end if;
  if not private.has_org_role(p_org_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can view agent email activity' using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'org_id', r.org_id,
        'account_id', r.account_id,
        'direction', r.direction,
        'sender_email', r.sender_email,
        'recipient_emails', r.recipient_emails,
        'matched_membership_id', r.matched_membership_id,
        'matched_role', r.matched_role,
        'subject', r.subject,
        'body_preview', r.body_preview,
        'status', r.status,
        'ignore_reason', r.ignore_reason,
        'tool_calls_used', r.tool_calls_used,
        'blocked_tools', r.blocked_tools,
        'assistant_thread_id', r.assistant_thread_id,
        'error_message', r.error_message,
        'created_at', r.created_at,
        'completed_at', r.completed_at
      )
      order by r.created_at desc, r.id desc
    ),
    '[]'::jsonb
  )
  into rows
  from (
    select *
    from public.org_agent_email_runs
    where org_id = p_org_id
    order by created_at desc, id desc
    limit v_limit
  ) r;

  return rows;
end;
$$;
