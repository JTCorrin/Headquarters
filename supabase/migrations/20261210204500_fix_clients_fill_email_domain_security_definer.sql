-- private.clients_fill_email_domain() calls private.derive_email_domain() and
-- private.is_public_email_domain(), so it must run as SECURITY DEFINER; otherwise
-- authenticated and service_role writes to public.clients fail with 42501
-- ("permission denied for schema private").

alter function private.clients_fill_email_domain() security definer;
