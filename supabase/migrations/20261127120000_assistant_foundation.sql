-- Assistant foundation: per-membership, per-organisation AI conversation threads
-- and persisted UIMessage parts (text, tool invocations, approvals, json-render specs).

set search_path = public, extensions, pg_catalog;

create table public.assistant_threads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  owner_membership_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.profiles (id) on delete set null,
  updated_by uuid references public.profiles (id) on delete set null,
  deleted_at timestamptz,
  version integer not null default 1 check (version > 0),
  title text not null default 'New conversation' check (char_length(title) <= 200),
  last_message_at timestamptz not null default now(),
  constraint assistant_threads_org_id_id_key unique (org_id, id),
  constraint assistant_threads_owner_membership_fk
    foreign key (org_id, owner_membership_id)
    references public.memberships (org_id, id)
    on delete cascade
);

comment on table public.assistant_threads is
  'Private per-membership AI assistant conversation threads scoped to an organisation.';

create index assistant_threads_owner_list_idx
  on public.assistant_threads (
    org_id, owner_membership_id, last_message_at desc, id desc
  )
  where deleted_at is null;

create trigger assistant_threads_stamp_business_row
before insert or update on public.assistant_threads
for each row execute function private.stamp_business_row();

create table public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations (id) on delete cascade,
  thread_id uuid not null,
  owner_membership_id uuid not null,
  message_key text not null check (char_length(message_key) between 1 and 128),
  role text not null check (role in ('user', 'assistant', 'system')),
  parts jsonb not null default '[]'::jsonb check (jsonb_typeof(parts) = 'array'),
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assistant_messages_thread_fk
    foreign key (org_id, thread_id)
    references public.assistant_threads (org_id, id)
    on delete cascade,
  constraint assistant_messages_owner_membership_fk
    foreign key (org_id, owner_membership_id)
    references public.memberships (org_id, id)
    on delete cascade,
  constraint assistant_messages_thread_key_unique
    unique (thread_id, message_key)
);

comment on table public.assistant_messages is
  'Persisted AI SDK UIMessage records (including tool parts and json-render specs) for an assistant thread.';

create index assistant_messages_thread_order_idx
  on public.assistant_messages (thread_id, position asc, created_at asc, id asc);

alter table public.assistant_threads enable row level security;
alter table public.assistant_messages enable row level security;

create policy assistant_threads_select_owner
on public.assistant_threads
for select
to authenticated
using (
  deleted_at is null
  and owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

create policy assistant_threads_insert_owner
on public.assistant_threads
for insert
to authenticated
with check (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
  and created_by = auth.uid()
  and updated_by = auth.uid()
);

create policy assistant_threads_update_owner
on public.assistant_threads
for update
to authenticated
using (
  deleted_at is null
  and owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
)
with check (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
  and updated_by = auth.uid()
);

create policy assistant_threads_delete_owner
on public.assistant_threads
for delete
to authenticated
using (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

create policy assistant_messages_select_owner
on public.assistant_messages
for select
to authenticated
using (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

create policy assistant_messages_insert_owner
on public.assistant_messages
for insert
to authenticated
with check (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

create policy assistant_messages_update_owner
on public.assistant_messages
for update
to authenticated
using (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
)
with check (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

create policy assistant_messages_delete_owner
on public.assistant_messages
for delete
to authenticated
using (
  owner_membership_id = private.current_membership_id(org_id)
  and private.has_org_role(
    org_id,
    array['owner', 'admin', 'member', 'readonly', 'billing']
  )
);

-- Hosted-billing guards matching all other org-scoped tables.
create policy hosted_subscription_required
on public.assistant_threads
as restrictive
for all
to authenticated
using (private.hosted_org_access(org_id))
with check (private.hosted_org_access(org_id));

create trigger hosted_subscription_required
before insert or update or delete on public.assistant_threads
for each row execute function private.guard_hosted_tenant_write();

create policy hosted_subscription_required
on public.assistant_messages
as restrictive
for all
to authenticated
using (private.hosted_org_access(org_id))
with check (private.hosted_org_access(org_id));

create trigger hosted_subscription_required
before insert or update or delete on public.assistant_messages
for each row execute function private.guard_hosted_tenant_write();

grant select, insert, update, delete on table public.assistant_threads to authenticated, service_role;
grant select, insert, update, delete on table public.assistant_messages to authenticated, service_role;
