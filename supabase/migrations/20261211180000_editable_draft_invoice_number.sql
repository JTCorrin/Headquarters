-- Allow updating invoice `number` while an invoice is in `draft` status.
-- Issued invoices (`sent`, `partial`, `paid`, `void`) remain strictly immutable.

-- ---------------------------------------------------------------------------
-- 1. Relax draft column protection trigger for draft `number` updates via RPC
-- ---------------------------------------------------------------------------

create or replace function private.protect_invoice_draft_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.deleted_at is not null then
      raise exception 'Soft-deleted invoices cannot be updated'
        using errcode = '22023';
    end if;

    if old.status <> 'draft'
      and current_setting('app.allow_invoice_lifecycle', true) is distinct from 'on'
    then
      raise exception 'Only draft invoices can be edited in this release'
        using errcode = '22023';
    end if;

    if new.number is distinct from old.number
      and (
        old.status <> 'draft'
        or current_setting('app.allow_invoice_totals', true) is distinct from 'on'
      )
    then
      raise exception 'Invoice number can only be edited while in draft'
        using errcode = '22023';
    end if;

    if current_setting('app.allow_invoice_totals', true) is distinct from 'on'
      and current_setting('app.allow_invoice_lifecycle', true) is distinct from 'on'
      and (
        new.subtotal_cents is distinct from old.subtotal_cents
        or new.discount_cents is distinct from old.discount_cents
        or new.tax_cents is distinct from old.tax_cents
        or new.total_cents is distinct from old.total_cents
        or new.paid_cents is distinct from old.paid_cents
        or new.balance_due_cents is distinct from old.balance_due_cents
        or new.status is distinct from old.status
        or new.party_snapshot is distinct from old.party_snapshot
        or new.sent_at is distinct from old.sent_at
        or new.viewed_at is distinct from old.viewed_at
        or new.paid_at is distinct from old.paid_at
        or new.voided_at is distinct from old.voided_at
        or new.void_reason is distinct from old.void_reason
      )
    then
      raise exception 'Calculated or lifecycle invoice fields are not writable'
        using errcode = '22023';
    end if;
  end if;

  if tg_op = 'INSERT'
    and current_setting('app.allow_invoice_totals', true) is distinct from 'on'
    and current_setting('app.allow_invoice_lifecycle', true) is distinct from 'on'
  then
    raise exception 'Invoices must be created through the draft RPC'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function private.protect_invoice_draft_columns() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. save_invoice_draft: allow updating optional `number` (with sequence sync)
-- ---------------------------------------------------------------------------

create or replace function public.save_invoice_draft(
  p_invoice_id uuid,
  p_org_id uuid,
  p_expected_version integer,
  p_payload jsonb,
  p_lines jsonb default null,
  p_actor_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  jwt_uid uuid := auth.uid();
  actor_id uuid;
  invoice_row public.invoices;
  client_row public.clients;
  contact_row public.contacts;
  lines_json jsonb;
  next_number text;
  next_client_id uuid;
  next_contact_id uuid;
  next_owner_membership_id uuid;
  next_currency char(3);
  next_issue_on date;
  next_due_on date;
  next_discount_cents bigint;
  next_purchase_order_number text;
  next_payment_terms text;
  next_notes text;
  next_internal_notes text;
  next_party_snapshot jsonb;
  line_totals record;
  next_subtotal bigint;
  next_tax bigint;
  recipients_json jsonb;
  recipients_input jsonb;
  billing_contact_id uuid;
  recipient_ids uuid[];
  recipients_changed boolean := false;
begin
  if jwt_uid is not null then
    actor_id := jwt_uid;
    if not private.has_org_role(p_org_id, array['owner', 'admin', 'member']) then
      raise exception 'This action is not permitted'
        using errcode = '42501';
    end if;
  elsif auth.role() = 'service_role' then
    if p_actor_id is null then
      raise exception 'Authentication is required'
        using errcode = '42501';
    end if;
    if not exists (
      select 1
      from public.memberships
      join public.organisations
        on organisations.id = memberships.org_id
      where memberships.org_id = p_org_id
        and memberships.user_id = p_actor_id
        and memberships.status = 'active'
        and organisations.deleted_at is null
        and memberships.role = any (array['owner', 'admin', 'member'])
    ) then
      raise exception 'This action is not permitted'
        using errcode = '42501';
    end if;
    actor_id := p_actor_id;
  else
    raise exception 'Authentication is required'
      using errcode = '42501';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Invoice payload must be an object'
      using errcode = '22023';
  end if;

  select * into invoice_row
  from public.invoices
  where invoices.id = p_invoice_id
    and invoices.org_id = p_org_id
    and invoices.deleted_at is null
  for update;

  if not found then
    raise exception 'Invoice not found'
      using errcode = 'P0002';
  end if;

  if invoice_row.version is distinct from p_expected_version then
    raise exception 'Invoice version conflict'
      using errcode = 'P0001';
  end if;

  if invoice_row.status <> 'draft' then
    raise exception 'Only draft invoices can be edited in this release'
      using errcode = '22023';
  end if;

  next_number := invoice_row.number;
  if p_payload ? 'number' then
    next_number := nullif(trim(coalesce(p_payload ->> 'number', '')), '');
    if next_number is null or char_length(next_number) > 64 then
      raise exception 'Invoice number must be between 1 and 64 characters'
        using errcode = '22023';
    end if;
    if next_number is distinct from invoice_row.number then
      next_number := private.resolve_invoice_document_number(p_org_id, next_number);
    end if;
  end if;

  next_client_id := case
    when p_payload ? 'client_id' then nullif(p_payload ->> 'client_id', '')::uuid
    else invoice_row.client_id
  end;
  if next_client_id is null then
    raise exception 'Invoice requires client_id'
      using errcode = '22023';
  end if;

  next_contact_id := case
    when p_payload ? 'contact_id' then nullif(p_payload ->> 'contact_id', '')::uuid
    else invoice_row.contact_id
  end;
  recipients_input := private.resolve_recipients_input(p_payload, false);
  if recipients_input is not null then
    billing_contact_id := null;
    if jsonb_array_length(recipients_input) > 0 then
      select n.contact_id into billing_contact_id
      from private.normalize_recipients_array(p_org_id, recipients_input) n
      where n.is_billing
      limit 1;
    end if;
    next_contact_id := billing_contact_id;
    recipients_changed := true;
  end if;
  next_owner_membership_id := case
    when p_payload ? 'owner_membership_id'
      then nullif(p_payload ->> 'owner_membership_id', '')::uuid
    else invoice_row.owner_membership_id
  end;
  next_currency := case
    when p_payload ? 'currency' then upper(trim(p_payload ->> 'currency'))
    else invoice_row.currency
  end;
  next_issue_on := case
    when p_payload ? 'issue_on' then (p_payload ->> 'issue_on')::date
    else invoice_row.issue_on
  end;
  next_due_on := case
    when p_payload ? 'due_on' then (p_payload ->> 'due_on')::date
    else invoice_row.due_on
  end;
  next_discount_cents := case
    when p_payload ? 'discount_cents' then (p_payload ->> 'discount_cents')::bigint
    else invoice_row.discount_cents
  end;
  next_purchase_order_number := case
    when p_payload ? 'purchase_order_number'
      then nullif(trim(coalesce(p_payload ->> 'purchase_order_number', '')), '')
    else invoice_row.purchase_order_number
  end;
  next_payment_terms := case
    when p_payload ? 'payment_terms'
      then nullif(trim(coalesce(p_payload ->> 'payment_terms', '')), '')
    else invoice_row.payment_terms
  end;
  next_notes := case
    when p_payload ? 'notes' then nullif(trim(coalesce(p_payload ->> 'notes', '')), '')
    else invoice_row.notes
  end;
  next_internal_notes := case
    when p_payload ? 'internal_notes'
      then nullif(trim(coalesce(p_payload ->> 'internal_notes', '')), '')
    else invoice_row.internal_notes
  end;

  if next_currency !~ '^[A-Z]{3}$' then
    raise exception 'Invoice currency must be a 3-letter ISO code'
      using errcode = '22023';
  end if;

  if next_discount_cents < 0 then
    raise exception 'Invoice discount_cents must be non-negative'
      using errcode = '22023';
  end if;

  if next_due_on < next_issue_on then
    raise exception 'Invoice due_on cannot be before issue_on'
      using errcode = '22023';
  end if;

  if next_currency is distinct from invoice_row.currency and p_lines is null then
    raise exception 'Changing invoice currency requires replacing lines'
      using errcode = '22023';
  end if;

  -- Draft party/recipient changes rebuild the snapshot immediately (incl contacts[]).
  next_party_snapshot := invoice_row.party_snapshot;
  if next_client_id is distinct from invoice_row.client_id
    or next_contact_id is distinct from invoice_row.contact_id
    or recipients_changed
  then
    if recipients_input is not null then
      select coalesce(array_agg(n.contact_id order by n.sort_position), array[]::uuid[])
      into recipient_ids
      from private.normalize_recipients_array(p_org_id, recipients_input) n;
    else
      recipient_ids := private.invoice_recipient_contact_ids(p_org_id, invoice_row.id);
      -- If billing contact changed without recipients payload, keep list but ensure billing present.
      if next_contact_id is not null
        and not (next_contact_id = any (recipient_ids))
      then
        recipient_ids := array[next_contact_id] || recipient_ids;
      elsif next_contact_id is null then
        recipient_ids := array[]::uuid[];
      end if;
    end if;

    next_party_snapshot := private.build_receivable_party_snapshot(
      p_org_id,
      next_client_id,
      next_contact_id,
      recipient_ids
    );
  end if;

  perform set_config('app.allow_invoice_totals', 'on', true);

  if p_lines is not null then
    select * into line_totals
    from private.replace_invoice_lines(
      p_org_id,
      invoice_row.id,
      actor_id,
      p_lines,
      next_currency
    );
    next_subtotal := line_totals.subtotal_cents;
    next_tax := line_totals.tax_cents;
  else
    select
      coalesce(sum(invoice_lines.subtotal_cents), 0),
      coalesce(sum(invoice_lines.tax_cents), 0)
    into next_subtotal, next_tax
    from public.invoice_lines
    where invoice_lines.invoice_id = invoice_row.id;
  end if;

  if next_discount_cents > next_subtotal then
    raise exception 'Invoice discount_cents cannot exceed subtotal_cents'
      using errcode = '23514';
  end if;

  perform private.assert_json_safe_cents(
    next_subtotal - next_discount_cents + next_tax,
    'Invoice total_cents'
  );

  update public.invoices
  set
    number = next_number,
    client_id = next_client_id,
    contact_id = next_contact_id,
    owner_membership_id = next_owner_membership_id,
    currency = next_currency,
    issue_on = next_issue_on,
    due_on = next_due_on,
    purchase_order_number = next_purchase_order_number,
    discount_cents = next_discount_cents,
    subtotal_cents = next_subtotal,
    tax_cents = next_tax,
    total_cents = next_subtotal - next_discount_cents + next_tax,
    balance_due_cents = next_subtotal - next_discount_cents + next_tax,
    party_snapshot = next_party_snapshot,
    payment_terms = next_payment_terms,
    notes = next_notes,
    internal_notes = next_internal_notes,
    updated_by = actor_id
  where invoices.id = invoice_row.id
  returning * into invoice_row;

  if recipients_input is not null then
    perform private.replace_invoice_recipients(
      p_org_id, invoice_row.id, actor_id, recipients_input
    );
    select * into invoice_row from public.invoices where invoices.id = invoice_row.id;
  end if;

  select coalesce(
    jsonb_agg(to_jsonb(invoice_lines) order by invoice_lines.position, invoice_lines.id),
    '[]'::jsonb
  )
  into lines_json
  from public.invoice_lines
  where invoice_lines.invoice_id = invoice_row.id;

  recipients_json := private.invoice_recipients_json(p_org_id, invoice_row.id);

  perform set_config('app.allow_invoice_totals', 'off', true);

  return jsonb_build_object(
    'invoice', to_jsonb(invoice_row),
    'lines', lines_json,
    'recipients', recipients_json
  );
end;
$$;

revoke all on function public.save_invoice_draft(uuid, uuid, integer, jsonb, jsonb, uuid)
  from public, anon;
grant execute on function public.save_invoice_draft(uuid, uuid, integer, jsonb, jsonb, uuid)
  to authenticated, service_role;
