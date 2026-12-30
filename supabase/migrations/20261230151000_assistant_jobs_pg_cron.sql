-- Scheduled AI Assistant jobs cron trigger: pg_cron + pg_net invoke jobs-assistant Edge Function.
-- Auth: vault secret `assistant_jobs_cron_secret` sent as x-assistant-jobs-cron-secret;
-- Edge verifies via public.verify_assistant_jobs_cron_secret (service_role).
-- Env ASSISTANT_JOBS_CRON_SECRET also works for self-hosted/staging wrappers.

do $$
begin
  if not exists (
    select 1 from vault.secrets where name = 'assistant_jobs_cron_secret'
  ) then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'assistant_jobs_cron_secret',
      'Header secret for jobs-assistant Edge cron (x-assistant-jobs-cron-secret)'
    );
  end if;
end;
$$;

create or replace function public.verify_assistant_jobs_cron_secret(p_supplied text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  expected text;
begin
  if p_supplied is null or length(trim(p_supplied)) = 0 then
    return false;
  end if;

  select decrypted_secret
  into expected
  from vault.decrypted_secrets
  where name = 'assistant_jobs_cron_secret'
  limit 1;

  if expected is null or length(expected) = 0 then
    return false;
  end if;

  return expected = trim(p_supplied);
end;
$$;

revoke all on function public.verify_assistant_jobs_cron_secret(text)
  from public, anon, authenticated;
grant execute on function public.verify_assistant_jobs_cron_secret(text)
  to service_role;

create or replace function private.invoke_assistant_jobs_from_cron()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_url text;
  cron_secret text;
  request_id bigint;
begin
  select decrypted_secret
  into project_url
  from vault.decrypted_secrets
  where name = 'project_url'
  limit 1;

  select decrypted_secret
  into cron_secret
  from vault.decrypted_secrets
  where name = 'assistant_jobs_cron_secret'
  limit 1;

  if project_url is null or length(trim(project_url)) = 0
     or cron_secret is null or length(trim(cron_secret)) = 0 then
    raise warning
      'assistant jobs cron skipped: vault secrets project_url and/or assistant_jobs_cron_secret missing';
    return null;
  end if;

  select net.http_post(
    url := rtrim(project_url, '/') || '/functions/v1/jobs-assistant',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-assistant-jobs-cron-secret', cron_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  into request_id;

  return request_id;
end;
$$;

revoke all on function private.invoke_assistant_jobs_from_cron()
  from public, anon, authenticated;

-- Every minute; claim_due_assistant_jobs picks due active schedules with FOR UPDATE SKIP LOCKED.
do $$
begin
  perform cron.unschedule(jobid)
  from cron.job
  where jobname = 'assistant-jobs-every-minute';

  perform cron.schedule(
    'assistant-jobs-every-minute',
    '* * * * *',
    $cron$select private.invoke_assistant_jobs_from_cron();$cron$
  );
end;
$$;
