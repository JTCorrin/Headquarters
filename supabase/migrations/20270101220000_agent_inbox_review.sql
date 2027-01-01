-- Only external inbound runs enter the review queue. Never set matched_membership_id
-- on these rows: the existing "own runs" read policy must not expose external mail.
alter table public.org_agent_email_runs
  drop constraint org_agent_email_runs_status_check,
  add constraint org_agent_email_runs_status_check check (
    status in ('processing', 'replied', 'sent', 'ignored', 'failed',
               'pending_review', 'denied', 'sending', 'delivery_unknown')
  ),
  add column review_version integer,
  add column inbox_body text,
  add column inbox_truncated boolean not null default false,
  add column reply_text text,
  add column reviewed_by uuid,
  add column reviewer_name text,
  add column reviewed_at timestamptz,
  add constraint agent_inbox_review_state check (
    case when review_version is null then
      status not in ('pending_review', 'denied', 'sending', 'delivery_unknown')
      and inbox_body is null and reply_text is null and reviewed_by is null
    else
      review_version > 0 and direction = 'inbound' and matched_membership_id is null
      and sender_email is not null
      and (
        (status = 'pending_review' and reviewed_by is null and reviewed_at is null)
        or (reviewed_by is not null and reviewed_at is not null and (
          status = 'denied' or (
            status in ('sending', 'delivery_unknown', 'replied')
            and inbox_body is not null and nullif(trim(reply_text), '') is not null
            and outbound_message_id is not null
          )
        ))
      )
    end
  );

-- Older runs have no body. A reviewer can retrieve the exact message via IMAP.
update public.org_agent_email_runs
set status = 'pending_review', review_version = 1, ignore_reason = null, completed_at = null
where direction = 'inbound' and status = 'ignored' and ignore_reason = 'sender_not_org_member'
  and matched_membership_id is null and sender_email is not null;

create index org_agent_email_review_queue_idx
  on public.org_agent_email_runs (org_id, created_at desc, id desc)
  where review_version is not null;

-- IMAP UIDs only increase within one UIDVALIDITY. After a mailbox reset, keep
-- the new baseline even if it is lower, or subsequent arrivals will be missed.
create or replace function public.release_agent_email_sync_lease(
  p_account_id uuid,
  p_holder text,
  p_uidvalidity bigint default null,
  p_high_uid bigint default null,
  p_catchup_complete boolean default null,
  p_error_code text default null,
  p_error_message text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.org_agent_email_accounts
  set
    sync_lease_holder = null,
    sync_lease_expires_at = null,
    last_synced_at = now(),
    sync_uidvalidity = coalesce(p_uidvalidity, sync_uidvalidity),
    sync_high_uid = case
      when p_uidvalidity is not null and sync_uidvalidity is distinct from p_uidvalidity
      then p_high_uid
      when p_high_uid is not null and (sync_high_uid is null or p_high_uid > sync_high_uid)
      then p_high_uid
      else sync_high_uid
    end,
    sync_catchup_complete = coalesce(p_catchup_complete, sync_catchup_complete),
    last_sync_error_code = left(p_error_code, 120),
    last_sync_error_message = left(p_error_message, 500)
  where id = p_account_id
    and (sync_lease_holder = p_holder or sync_lease_holder is null);
end;
$$;
