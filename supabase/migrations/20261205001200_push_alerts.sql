-- Alerts on the phone's lock screen (James, 2026-12-05). Riders asked to stay online while on TikTok
-- or with the phone in a pocket, so ride, quote, cargo and road-help requests (and the other
-- time-sensitive inbox items) now also go out as push notifications through Expo's push service.
--
-- How it fits together:
--   * The installed app registers its Expo push token with register_push_token() after sign-in.
--   * Every new notification of a kind worth a push, for someone with a registered phone, is queued
--     in push_outbox by a trigger. The inbox row itself is unchanged, so nothing is lost if a push
--     fails: the person still finds it in the Inbox.
--   * Where the pg_net extension exists (on Supabase), queueing also calls the push-send Edge
--     Function with only the queued row's id. The function reads the row with the service role,
--     claims it once, writes the text in the person's language and sends it. Calling it again for
--     the same row does nothing, so the endpoint needs no secret.

create table public.push_tokens (
  token       text primary key check (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,}\]$'),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  platform    text not null check (platform in ('android', 'ios')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index push_tokens_user_idx on public.push_tokens (user_id);
alter table public.push_tokens enable row level security;
-- No policies: only the functions below and the push sender (service role) touch tokens.

-- A phone that signs in registers (or takes over) its token. A shared phone alerts whoever signed in last.
create or replace function public.register_push_token(p_token text, p_platform text) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first'; end if;
  insert into public.push_tokens (token, user_id, platform) values (btrim(p_token), uid, p_platform)
  on conflict (token) do update set user_id = uid, platform = excluded.platform, updated_at = now();
  -- Ten phones is plenty for one person; forget the oldest beyond that.
  delete from public.push_tokens where user_id = uid and token in (
    select token from public.push_tokens where user_id = uid order by updated_at desc offset 10);
end $$;

-- Signing out stops alerts on that phone.
create or replace function public.forget_push_token(p_token text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_tokens where token = btrim(p_token) and user_id = auth.uid()
$$;

revoke execute on function public.register_push_token(text, text), public.forget_push_token(text) from public, anon;
grant execute on function public.register_push_token(text, text), public.forget_push_token(text) to authenticated;

-- Where the push sender lives. Empty means queue only (local development, tests).
create table public.push_config (
  id          boolean primary key default true check (id),
  sender_url  text check (sender_url is null or sender_url ~ '^https://')
);
alter table public.push_config enable row level security;
insert into public.push_config (sender_url) values ('https://zyvelregrgvmshbvmhmh.supabase.co/functions/v1/push-send');

create table public.push_outbox (
  id               uuid primary key default gen_random_uuid(),
  notification_id  uuid not null unique references public.notifications (id) on delete cascade,
  user_id          uuid not null references public.profiles (id) on delete cascade,
  created_at       timestamptz not null default now(),
  claimed_at       timestamptz,
  sent_at          timestamptz,
  result           jsonb
);
create index push_outbox_pending_idx on public.push_outbox (created_at) where sent_at is null;
alter table public.push_outbox enable row level security;

-- Kinds that are worth waking a phone for. The rest stay in the Inbox only.
create or replace function public.push_worthy(p_kind text) returns boolean
language sql immutable set search_path = public as $$
  select p_kind in (
    'ride_requested', 'ride_accepted', 'ride_arrived', 'ride_driver_cancelled', 'ride_cancelled_by_passenger',
    'quote_requested', 'quote_received', 'quote_countered', 'quote_agreed', 'quote_message',
    'booking_requested', 'booking_confirmed', 'booking_declined', 'booking_cancelled_by_passenger',
    'booking_cancelled_by_driver', 'new_message', 'seat_price_offered',
    'cargo_requested', 'cargo_quote_received', 'cargo_countered', 'cargo_agreed', 'cargo_message', 'cargo_cancelled',
    'transit_booked', 'transit_cancelled',
    'road_help_requested', 'road_help_offered', 'road_help_matched',
    'sos_raised', 'wallet_credited', 'topup_rejected')
$$;

create or replace function public.queue_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.push_worthy(new.kind) and exists (select 1 from public.push_tokens where user_id = new.user_id) then
    insert into public.push_outbox (notification_id, user_id) values (new.id, new.user_id);
  end if;
  return new;
end $$;
create trigger notifications_queue_push after insert on public.notifications
  for each row execute function public.queue_push();

-- Hand the queued row to the sender straight away. Never lets a push problem undo the notification.
create or replace function public.send_queued_push() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_url text;
begin
  select sender_url into v_url from public.push_config;
  if v_url is null or to_regnamespace('net') is null then return new; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
      using v_url, jsonb_build_object('outbox_id', new.id), '{"Content-Type": "application/json"}'::jsonb;
  exception when others then
    raise warning 'push hand-off failed: %', sqlerrm;
  end;
  return new;
end $$;
create trigger push_outbox_send after insert on public.push_outbox
  for each row execute function public.send_queued_push();

revoke execute on function public.queue_push(), public.send_queued_push() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;
end $$;
