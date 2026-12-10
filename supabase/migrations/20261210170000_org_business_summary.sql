-- Organisation business summary injected into AI Assistant and Agent Email context.

alter table public.organisations
  add column if not exists business_summary text;

alter table public.organisations
  drop constraint if exists organisations_business_summary_length_check;

alter table public.organisations
  add constraint organisations_business_summary_length_check
    check (business_summary is null or char_length(business_summary) <= 4000);
