-- Sign-in codes (one-time passwords) owned by TransitX, by email or SMS, through any provider.
--
-- Supabase Auth keeps the accounts; this only proves that a person controls an email address or
-- phone number. Codes are made, hashed, limited and checked here (through the otp-request and
-- otp-verify Edge Functions), so changing the SMS or email provider never touches an account.
-- Providers and limits live in otp_settings, which the owner and administrators change from the
-- admin site; provider API keys stay in Edge Function secrets and are never stored here.

-- ---------------------------------------------------------------------------
-- Settings (one row)
-- ---------------------------------------------------------------------------

create table public.otp_settings (
  id                      int primary key default 1 check (id = 1),
  sms_primary             text not null default 'ping_africa',
  sms_fallback            text,
  email_provider          text not null default 'brevo',
  sms_enabled             boolean not null default false,  -- email only at launch; switched on from the admin site
  email_enabled           boolean not null default true,
  code_ttl_seconds        int not null default 300 check (code_ttl_seconds between 60 and 900),
  resend_after_seconds    int not null default 60 check (resend_after_seconds between 30 and 600),
  max_sends_per_hour      int not null default 5 check (max_sends_per_hour between 1 and 20),
  max_sends_per_day       int not null default 10 check (max_sends_per_day between 1 and 50),
  max_attempts            int not null default 5 check (max_attempts between 3 and 10),
  lock_minutes            int not null default 30 check (lock_minutes between 5 and 1440),
  max_sends_per_ip_hour   int not null default 20 check (max_sends_per_ip_hour between 5 and 500),
  -- SMS only to these number prefixes (Kenyan mobiles), which stops paid SMS being pumped abroad.
  sms_allowed_prefixes    text[] not null default array['2547', '2541'],
  updated_at              timestamptz not null default now(),
  updated_by              uuid references public.profiles (id),
  check (sms_primary in ('ping_africa', 'africastalking', 'http_generic', 'log')),
  check (sms_fallback is null or (sms_fallback in ('ping_africa', 'africastalking', 'http_generic', 'log') and sms_fallback <> sms_primary)),
  check (email_provider in ('resend', 'brevo', 'log'))
);
insert into public.otp_settings (id) values (1);

-- ---------------------------------------------------------------------------
-- Codes, deliveries and verification attempts
-- ---------------------------------------------------------------------------

create table public.otp_challenges (
  id            uuid primary key default gen_random_uuid(),
  channel       text not null check (channel in ('sms', 'email')),
  destination   text not null,           -- 2547XXXXXXXX or a lower-case email address
  code_hash     text not null,           -- HMAC-SHA256 of the code; the code itself is never stored
  ip            text,
  status        text not null default 'pending' check (status in ('pending', 'verified', 'expired', 'locked', 'superseded')),
  attempts      int not null default 0,
  max_attempts  int not null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  finished_at   timestamptz
);
create index otp_challenges_destination_idx on public.otp_challenges (channel, destination, created_at desc);
create index otp_challenges_ip_idx on public.otp_challenges (ip, created_at desc);

create table public.otp_deliveries (
  id                   uuid primary key default gen_random_uuid(),
  challenge_id         uuid not null references public.otp_challenges (id) on delete cascade,
  channel              text not null check (channel in ('sms', 'email')),
  provider             text not null,
  try_number           int not null default 1,     -- 1 primary, 2 fallback
  status               text not null check (status in ('accepted', 'failed', 'sent', 'delivered', 'undelivered')),
  provider_message_id  text,
  cost                 text,                        -- as the provider reports it, e.g. "0.20"
  error                text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index otp_deliveries_created_idx on public.otp_deliveries (created_at desc);
create index otp_deliveries_message_idx on public.otp_deliveries (provider, provider_message_id);

create table public.otp_verification_attempts (
  id            uuid primary key default gen_random_uuid(),
  challenge_id  uuid references public.otp_challenges (id) on delete cascade,
  channel       text not null,
  destination   text not null,
  outcome       text not null check (outcome in ('verified', 'wrong_code', 'expired', 'locked', 'no_code')),
  ip            text,
  created_at    timestamptz not null default now()
);
create index otp_attempts_created_idx on public.otp_verification_attempts (created_at desc);

-- ---------------------------------------------------------------------------
-- Starting a code: limits first, then a new challenge
-- ---------------------------------------------------------------------------

-- Returns ok with the challenge id, or the reason it was refused and when to try again.
-- Only the otp-request Edge Function (service role) calls this.
create or replace function public.otp_begin(p_channel text, p_destination text, p_code_hash text, p_ip text default null)
returns table (ok boolean, challenge_id uuid, reason text, retry_after_seconds int, expires_in_seconds int)
language plpgsql security definer set search_path = public as $$
declare
  s public.otp_settings;
  last_sent timestamptz;
  locked_until timestamptz;
  n_hour int;
  n_day int;
  n_ip int;
  v_id uuid;
begin
  select * into s from public.otp_settings where id = 1;
  if p_channel not in ('sms', 'email') then raise exception 'Unknown channel'; end if;
  if (p_channel = 'sms' and not s.sms_enabled) or (p_channel = 'email' and not s.email_enabled) then
    return query select false, null::uuid, 'channel_off', 0, 0; return;
  end if;
  if p_channel = 'sms' and not exists (select 1 from unnest(s.sms_allowed_prefixes) p where p_destination like p || '%') then
    return query select false, null::uuid, 'not_allowed', 0, 0; return;
  end if;

  -- Too many wrong codes recently: wait out the lock.
  select max(c.finished_at) + make_interval(mins => s.lock_minutes) into locked_until
    from public.otp_challenges c
   where c.channel = p_channel and c.destination = p_destination and c.status = 'locked'
     and c.finished_at > now() - make_interval(mins => s.lock_minutes);
  if locked_until is not null then
    return query select false, null::uuid, 'locked', ceil(extract(epoch from locked_until - now()))::int, 0; return;
  end if;

  select max(created_at) into last_sent from public.otp_challenges where channel = p_channel and destination = p_destination;
  if last_sent > now() - make_interval(secs => s.resend_after_seconds) then
    return query select false, null::uuid, 'too_soon',
      ceil(extract(epoch from last_sent + make_interval(secs => s.resend_after_seconds) - now()))::int, 0;
    return;
  end if;

  select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into n_hour, n_day
    from public.otp_challenges
   where channel = p_channel and destination = p_destination and created_at > now() - interval '1 day';
  if n_hour >= s.max_sends_per_hour then
    return query select false, null::uuid, 'hourly_limit', 3600, 0; return;
  end if;
  if n_day >= s.max_sends_per_day then
    return query select false, null::uuid, 'daily_limit', 86400, 0; return;
  end if;
  if p_ip is not null then
    select count(*) into n_ip from public.otp_challenges where ip = p_ip and created_at > now() - interval '1 hour';
    if n_ip >= s.max_sends_per_ip_hour then
      return query select false, null::uuid, 'ip_limit', 3600, 0; return;
    end if;
  end if;

  -- Only the newest code works.
  update public.otp_challenges set status = 'superseded', finished_at = now()
   where channel = p_channel and destination = p_destination and status = 'pending';
  insert into public.otp_challenges (channel, destination, code_hash, ip, max_attempts, expires_at)
  values (p_channel, p_destination, p_code_hash, p_ip, s.max_attempts, now() + make_interval(secs => s.code_ttl_seconds))
  returning id into v_id;
  return query select true, v_id, null::text, s.resend_after_seconds, s.code_ttl_seconds;
end $$;

-- ---------------------------------------------------------------------------
-- Checking a code
-- ---------------------------------------------------------------------------

-- outcome: verified | wrong_code (attempts_left > 0) | locked | expired | no_code
create or replace function public.otp_check(p_channel text, p_destination text, p_code_hash text, p_ip text default null)
returns table (outcome text, attempts_left int)
language plpgsql security definer set search_path = public as $$
declare
  c public.otp_challenges;
  v_outcome text;
  v_left int := 0;
begin
  select * into c from public.otp_challenges
   where channel = p_channel and destination = p_destination and status = 'pending'
   order by created_at desc limit 1
   for update;

  if c.id is null then
    v_outcome := 'no_code';
  elsif c.expires_at <= now() then
    update public.otp_challenges set status = 'expired', finished_at = now() where id = c.id;
    v_outcome := 'expired';
  elsif c.code_hash = p_code_hash then
    update public.otp_challenges set status = 'verified', finished_at = now(), attempts = attempts + 1 where id = c.id;
    v_outcome := 'verified';
  else
    v_left := c.max_attempts - (c.attempts + 1);
    if v_left <= 0 then
      update public.otp_challenges set status = 'locked', finished_at = now(), attempts = attempts + 1 where id = c.id;
      v_outcome := 'locked';
      v_left := 0;
    else
      update public.otp_challenges set attempts = attempts + 1 where id = c.id;
      v_outcome := 'wrong_code';
    end if;
  end if;

  insert into public.otp_verification_attempts (challenge_id, channel, destination, outcome, ip)
  values (c.id, p_channel, p_destination, v_outcome, p_ip);
  return query select v_outcome, v_left;
end $$;

-- ---------------------------------------------------------------------------
-- Delivery log
-- ---------------------------------------------------------------------------

create or replace function public.otp_record_delivery(
  p_challenge uuid, p_channel text, p_provider text, p_try int, p_status text,
  p_message_id text default null, p_cost text default null, p_error text default null)
returns uuid language sql security definer set search_path = public as $$
  insert into public.otp_deliveries (challenge_id, channel, provider, try_number, status, provider_message_id, cost, error)
  values (p_challenge, p_channel, p_provider, p_try, p_status, p_message_id, p_cost, left(p_error, 300))
  returning id
$$;

-- Delivery reports from a provider's webhook.
create or replace function public.otp_delivery_report(p_provider text, p_message_id text, p_status text)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_status not in ('sent', 'delivered', 'undelivered', 'failed') then raise exception 'Unknown delivery status'; end if;
  update public.otp_deliveries set status = p_status, updated_at = now()
   where provider = p_provider and provider_message_id = p_message_id
     -- A late "sent" never overwrites "delivered".
     and not (status = 'delivered' and p_status = 'sent');
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Finding the account for a verified email address or phone number
-- ---------------------------------------------------------------------------

create or replace function public.auth_user_for_contact(p_channel text, p_destination text)
returns uuid language sql stable security definer set search_path = public, auth as $$
  select u.id from auth.users u
   where (p_channel = 'sms' and u.phone = p_destination)
      or (p_channel = 'email' and lower(u.email) = lower(p_destination))
   order by (case when p_channel = 'sms' then u.phone_confirmed_at else u.email_confirmed_at end) desc nulls last
   limit 1
$$;

-- ---------------------------------------------------------------------------
-- Administration
-- ---------------------------------------------------------------------------

create or replace function public.set_otp_settings(
  p_sms_primary text, p_sms_fallback text, p_email_provider text, p_sms_enabled boolean, p_email_enabled boolean,
  p_code_ttl_seconds int, p_resend_after_seconds int, p_max_sends_per_hour int, p_max_sends_per_day int,
  p_max_attempts int, p_lock_minutes int)
returns void language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'), false) is false then
    raise exception 'Only the platform owner and administrators can change sign-in code settings';
  end if;
  if not p_sms_enabled and not p_email_enabled then
    raise exception 'Keep at least one way to receive sign-in codes switched on';
  end if;
  select to_jsonb(s) - 'updated_at' - 'updated_by' into before from public.otp_settings s where id = 1;
  update public.otp_settings
     set sms_primary = p_sms_primary, sms_fallback = nullif(p_sms_fallback, ''), email_provider = p_email_provider,
         sms_enabled = p_sms_enabled, email_enabled = p_email_enabled, code_ttl_seconds = p_code_ttl_seconds,
         resend_after_seconds = p_resend_after_seconds, max_sends_per_hour = p_max_sends_per_hour,
         max_sends_per_day = p_max_sends_per_day, max_attempts = p_max_attempts, lock_minutes = p_lock_minutes,
         updated_at = now(), updated_by = auth.uid()
   where id = 1;
  perform public.write_audit('otp.settings_changed', 'otp_settings', '1', jsonb_build_object(
    'before', before,
    'after', (select to_jsonb(s) - 'updated_at' - 'updated_by' from public.otp_settings s where id = 1)));
end $$;

-- Sending and verification totals per provider for the admin page (no phone numbers or emails).
create or replace function public.otp_summary(p_hours int default 24)
returns table (channel text, provider text, sent int, failed int, delivered int, undelivered int)
language sql stable security definer set search_path = public as $$
  select d.channel, d.provider,
    count(*) filter (where d.status in ('accepted', 'sent', 'delivered', 'undelivered'))::int,
    count(*) filter (where d.status = 'failed')::int,
    count(*) filter (where d.status = 'delivered')::int,
    count(*) filter (where d.status = 'undelivered')::int
  from public.otp_deliveries d
  where public.is_admin() and d.created_at > now() - make_interval(hours => least(greatest(p_hours, 1), 24 * 31))
  group by d.channel, d.provider
  order by d.channel, d.provider
$$;

-- Which ways of receiving a code are switched on, so the app can show the others as coming soon.
create or replace function public.otp_channels()
returns table (email boolean, sms boolean)
language sql stable security definer set search_path = public as $$
  select s.email_enabled, s.sms_enabled from public.otp_settings s where s.id = 1
$$;
revoke execute on function public.otp_channels() from public;
grant execute on function public.otp_channels() to anon, authenticated;

-- Codes older than 30 days are deleted (they hold phone numbers and email addresses).
create or replace function public.purge_old_otp() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.otp_verification_attempts where created_at < now() - interval '30 days';
  delete from public.otp_challenges where created_at < now() - interval '30 days';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.otp_settings enable row level security;
alter table public.otp_challenges enable row level security;
alter table public.otp_deliveries enable row level security;
alter table public.otp_verification_attempts enable row level security;

-- Admins read settings and the delivery log; nobody reads codes or attempts through the API.
create policy "Admins read OTP settings" on public.otp_settings for select to authenticated using (public.is_admin());
create policy "Admins read OTP deliveries" on public.otp_deliveries for select to authenticated using (public.is_admin());
grant select on public.otp_settings, public.otp_deliveries to authenticated;

revoke execute on function public.otp_begin(text, text, text, text), public.otp_check(text, text, text, text),
  public.otp_record_delivery(uuid, text, text, int, text, text, text, text), public.otp_delivery_report(text, text, text),
  public.auth_user_for_contact(text, text), public.purge_old_otp()
  from public, anon, authenticated;
grant execute on function public.otp_begin(text, text, text, text), public.otp_check(text, text, text, text),
  public.otp_record_delivery(uuid, text, text, int, text, text, text, text), public.otp_delivery_report(text, text, text),
  public.auth_user_for_contact(text, text), public.purge_old_otp()
  to service_role;

revoke execute on function public.set_otp_settings(text, text, text, boolean, boolean, int, int, int, int, int, int),
  public.otp_summary(int) from public, anon;
grant execute on function public.set_otp_settings(text, text, text, boolean, boolean, int, int, int, int, int, int),
  public.otp_summary(int) to authenticated;
