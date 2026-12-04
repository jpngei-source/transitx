-- DEVELOPMENT ONLY: a "Send SMS" auth hook that sends nothing.
--
-- Supabase phone sign-in needs an SMS provider. Until TransitX has one (Twilio,
-- Africa's Talking, ...), this hook stands in for it so phone sign-in can be switched
-- on and tested with Supabase "test phone numbers", whose fixed codes never need an SMS.
-- A real number will receive no code while this hook is active.
--
-- Enable it in the dashboard: Authentication > Auth Hooks > Send SMS > Postgres >
-- public.dev_send_sms_noop. Before launch: connect a real SMS provider (or an HTTP
-- hook that calls one), disable this hook, remove the test numbers, and drop this function.

create or replace function public.dev_send_sms_noop(event jsonb)
returns jsonb
language plpgsql
as $$
begin
  return '{}'::jsonb;
end;
$$;

-- Only Supabase Auth may call it.
revoke execute on function public.dev_send_sms_noop(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.dev_send_sms_noop(jsonb) to supabase_auth_admin;
