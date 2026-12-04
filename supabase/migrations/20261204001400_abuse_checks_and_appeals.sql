-- Abuse checks, warnings, admin review and appeals (stage 3 of payments).
--
-- The fee only works if people link up through Sojona rather than swapping numbers and going around
-- it. These checks look for the patterns James agreed on 2026-12-04, over the last 30 days:
--   * 3 cancellations soon after a link-up revealed the other person's number (the canceller's own
--     fee is not returned, but the number is now known),
--   * 5 negotiations with the same person that ended without agreement,
--   * 3 attempts to share a phone number in chat before a link-up (already hidden by the chat).
--
-- What happens:
--   * Each time a pattern is reached, the person gets a warning in the app. Warnings 1 and 2 are
--     automatic and change nothing else.
--   * After that a case opens for an administrator. Only an administrator (owner or admin) can restrict
--     an account, for a set number of days, with a note. Restrictions stop new requests, quotes,
--     journeys and link-ups; wallet top-ups and finishing current trips still work.
--   * The person can appeal once per case, in their own words. An administrator upholds or lifts it.
--
-- Privacy: the checks use counts and times only, never message text. Administrators see what was
-- counted (kind, time, who it was with). Every decision and appeal answer is audited.

-- ---------------------------------------------------------------------------
-- Signals
-- ---------------------------------------------------------------------------

create type public.abuse_rule as enum ('cancel_after_reveal', 'abandoned_negotiation', 'number_share');

create table public.abuse_settings (
  id                    int primary key default 1 check (id = 1),
  window_days           int not null default 30 check (window_days between 1 and 365),
  reveal_cancel_minutes int not null default 10 check (reveal_cancel_minutes between 1 and 120),
  cancel_threshold      int not null default 3 check (cancel_threshold between 1 and 50),
  abandon_threshold     int not null default 5 check (abandon_threshold between 1 and 50),
  share_threshold       int not null default 3 check (share_threshold between 1 and 50),
  auto_warnings         int not null default 2 check (auto_warnings between 0 and 5),
  updated_at            timestamptz not null default now()
);
insert into public.abuse_settings (id) values (1);

create table public.abuse_signals (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id),
  rule        public.abuse_rule not null,
  other_id    uuid references public.profiles (id),
  context     text not null,           -- 'ride', 'booking', 'journey', 'quote'
  context_id  uuid not null,
  created_at  timestamptz not null default now(),
  unique (user_id, rule, context, context_id)
);
create index abuse_signals_user_idx on public.abuse_signals (user_id, rule, created_at desc);

create table public.account_warnings (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id),
  level       int not null check (level >= 1),
  rule        public.abuse_rule not null,
  created_at  timestamptz not null default now()
);
create index account_warnings_user_idx on public.account_warnings (user_id, created_at desc);

create type public.abuse_case_status as enum ('open', 'restricted', 'dismissed', 'lifted');
create type public.appeal_status as enum ('none', 'pending', 'upheld', 'overturned');

create table public.abuse_cases (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.profiles (id),
  rule              public.abuse_rule not null,          -- the pattern that opened it
  status            public.abuse_case_status not null default 'open',
  opened_at         timestamptz not null default now(),
  decided_by        uuid references auth.users (id),
  decided_at        timestamptz,
  decision_note     text check (decision_note is null or char_length(decision_note) <= 500),
  restricted_until  timestamptz,
  appeal_status     public.appeal_status not null default 'none',
  appeal_text       text check (appeal_text is null or char_length(appeal_text) between 10 and 1000),
  appealed_at       timestamptz,
  appeal_decided_by uuid references auth.users (id),
  appeal_decided_at timestamptz,
  appeal_note       text check (appeal_note is null or char_length(appeal_note) <= 500),
  check (status <> 'restricted' or restricted_until is not null)
);
create unique index abuse_cases_one_open on public.abuse_cases (user_id) where status = 'open';
create index abuse_cases_status_idx on public.abuse_cases (status, opened_at desc);

-- Whether the account is restricted right now.
create or replace function public.is_restricted(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.abuse_cases
                  where user_id = p_user and status = 'restricted' and restricted_until > now())
$$;

-- ---------------------------------------------------------------------------
-- Escalation
-- ---------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_requested', 'booking_confirmed', 'booking_declined', 'booking_expired',
  'booking_cancelled_by_passenger', 'booking_cancelled_by_driver', 'new_message',
  'trip_started', 'trip_completed', 'sos_raised',
  'ride_requested', 'ride_accepted', 'ride_arrived', 'ride_completed', 'ride_cancelled_by_passenger',
  'ride_driver_cancelled',
  'wallet_credited', 'fee_refunded',
  'quote_requested', 'quote_received', 'quote_countered', 'quote_agreed', 'quote_message',
  'seat_price_offered',
  'account_warning', 'account_restricted', 'account_case_closed', 'appeal_decided'));

-- Records a signal and, if a pattern is now reached, warns or opens a case. Signals counted toward a
-- warning are not counted again: each step needs a fresh set within the window.
create or replace function public.record_abuse_signal(p_user uuid, p_rule public.abuse_rule, p_other uuid,
                                                      p_context text, p_context_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  s public.abuse_settings;
  v_since timestamptz;
  v_last timestamptz;
  v_count int;
  v_threshold int;
  v_warnings int;
begin
  insert into public.abuse_signals (user_id, rule, other_id, context, context_id)
  values (p_user, p_rule, p_other, p_context, p_context_id)
  on conflict do nothing;
  if not found then return; end if;

  select * into s from public.abuse_settings where id = 1;
  v_since := now() - make_interval(days => s.window_days);
  select max(created_at) into v_last from public.account_warnings where user_id = p_user and rule = p_rule;
  v_threshold := case p_rule when 'cancel_after_reveal' then s.cancel_threshold
                             when 'abandoned_negotiation' then s.abandon_threshold
                             else s.share_threshold end;

  select count(*) into v_count from public.abuse_signals
   where user_id = p_user and rule = p_rule and created_at > greatest(v_since, coalesce(v_last, v_since))
     -- Abandoned negotiations count per person: 5 with the same driver or passenger.
     and (p_rule <> 'abandoned_negotiation' or other_id = p_other);
  if v_count < v_threshold then return; end if;

  select count(*) into v_warnings from public.account_warnings where user_id = p_user and created_at > v_since;
  if v_warnings < s.auto_warnings then
    insert into public.account_warnings (user_id, level, rule) values (p_user, v_warnings + 1, p_rule);
    insert into public.notifications (user_id, kind, data)
    values (p_user, 'account_warning', jsonb_build_object('level', v_warnings + 1, 'rule', p_rule,
                                                          'of', s.auto_warnings));
  else
    -- Still counted as a step, so the next step needs fresh signals too.
    insert into public.account_warnings (user_id, level, rule) values (p_user, v_warnings + 1, p_rule);
    insert into public.abuse_cases (user_id, rule) values (p_user, p_rule) on conflict do nothing;
  end if;
end $$;

-- A link-up the canceller ended within a few minutes: the number was revealed, then the trip dropped.
-- Only a cancellation the person made themselves counts. A driver ending a ride because the passenger
-- did not come out is booked as the passenger's cancellation for fees, but the passenger did not press
-- anything, so it is not counted against them. A driver cancelling a whole journey counts once.
create or replace function public.connections_abuse_signal() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_minutes int := (select reveal_cancel_minutes from public.abuse_settings where id = 1);
  v_who uuid;
  v_other uuid;
  v_context text := new.kind;
  v_context_id uuid := new.subject_id;
begin
  if old.status = 'established' and new.status in ('cancelled_by_customer', 'cancelled_by_provider')
     and new.ended_at <= new.established_at + make_interval(mins => v_minutes) then
    v_who := case new.status when 'cancelled_by_customer' then new.customer_id else new.provider_id end;
    v_other := case new.status when 'cancelled_by_customer' then new.provider_id else new.customer_id end;
    if v_who is distinct from auth.uid() then return new; end if;
    if new.kind = 'booking' and new.status = 'cancelled_by_provider' then
      v_context := 'journey';
      select journey_id into v_context_id from public.bookings where id = new.subject_id;
    end if;
    perform public.record_abuse_signal(v_who, 'cancel_after_reveal', v_other, v_context, coalesce(v_context_id, new.subject_id));
  end if;
  return new;
end $$;
create trigger connections_abuse_signal after update of status on public.connections
  for each row execute function public.connections_abuse_signal();

-- A negotiation that went back and forth (a quote and at least one counter-offer) and then ended without
-- agreement. Counted for both people. A quote that lost because the passenger agreed with another
-- driver is normal comparing, so it is not counted.
create or replace function public.quotes_abuse_signal() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_passenger uuid;
begin
  if old.status = 'open' and new.status in ('declined', 'withdrawn', 'lost', 'expired') and new.offers >= 2
     and not (new.status = 'lost' and exists (select 1 from public.quotes o where o.request_id = new.request_id and o.status = 'agreed')) then
    select passenger_id into v_passenger from public.quote_requests where id = new.request_id;
    perform public.record_abuse_signal(v_passenger, 'abandoned_negotiation', new.driver_id, 'quote', new.id);
    perform public.record_abuse_signal(new.driver_id, 'abandoned_negotiation', v_passenger, 'quote', new.id);
  end if;
  return new;
end $$;
create trigger quotes_abuse_signal after update of status on public.quotes
  for each row execute function public.quotes_abuse_signal();

create or replace function public.contact_share_abuse_signal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.record_abuse_signal(new.user_id, 'number_share', new.other_id, new.context, new.id);
  return new;
end $$;
create trigger contact_share_abuse_signal after insert on public.contact_share_blocks
  for each row execute function public.contact_share_abuse_signal();

-- ---------------------------------------------------------------------------
-- Restrictions take effect wherever something new is started
-- ---------------------------------------------------------------------------

create or replace function public.refuse_if_restricted() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  -- One function for several tables, so the column is read by name.
  v_user := (to_jsonb(new) ->> case tg_table_name
    when 'quotes' then 'driver_id'
    when 'journeys' then 'driver_id'
    else 'passenger_id' end)::uuid;
  if tg_table_name = 'connections' then
    if public.is_restricted((to_jsonb(new) ->> 'customer_id')::uuid) or public.is_restricted((to_jsonb(new) ->> 'provider_id')::uuid) then
      raise exception 'This account is restricted at the moment, so this trip can''t go ahead' using hint = 'restricted';
    end if;
  elsif public.is_restricted(v_user) then
    raise exception 'Your account is restricted at the moment. See Account > Account standing' using hint = 'restricted';
  end if;
  return new;
end $$;

create trigger rides_refuse_if_restricted before insert on public.rides
  for each row execute function public.refuse_if_restricted();
create trigger quote_requests_refuse_if_restricted before insert on public.quote_requests
  for each row execute function public.refuse_if_restricted();
create trigger quotes_refuse_if_restricted before insert on public.quotes
  for each row execute function public.refuse_if_restricted();
create trigger bookings_refuse_if_restricted before insert on public.bookings
  for each row execute function public.refuse_if_restricted();
create trigger journeys_refuse_if_restricted before insert on public.journeys
  for each row execute function public.refuse_if_restricted();
create trigger connections_refuse_if_restricted before insert on public.connections
  for each row execute function public.refuse_if_restricted();

-- A restricted driver can't go online either.
create or replace function public.driver_status_refuse_if_restricted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.online and (tg_op = 'INSERT' or not old.online or old.online_until is distinct from new.online_until)
     and public.is_restricted(new.driver_id) then
    raise exception 'Your account is restricted at the moment. See Account > Account standing' using hint = 'restricted';
  end if;
  return new;
end $$;
create trigger driver_status_refuse_if_restricted before insert or update on public.driver_status
  for each row execute function public.driver_status_refuse_if_restricted();

-- ---------------------------------------------------------------------------
-- What the person sees, and their appeal
-- ---------------------------------------------------------------------------

create or replace function public.my_account_standing()
returns table (warnings jsonb, case_id uuid, case_status public.abuse_case_status, restricted_until timestamptz,
               decision_note text, appeal_status public.appeal_status, appeal_note text, can_appeal boolean)
language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as uid),
  w as (
    select coalesce(jsonb_agg(jsonb_build_object('level', a.level, 'rule', a.rule, 'at', a.created_at) order by a.created_at desc), '[]') j
    from public.account_warnings a, me
    where a.user_id = me.uid and a.created_at > now() - interval '90 days'
      and a.level <= (select auto_warnings from public.abuse_settings where id = 1)
  ),
  c as (
    select * from public.abuse_cases, me
    where user_id = me.uid and status in ('open', 'restricted', 'lifted', 'dismissed')
    order by opened_at desc limit 1
  )
  select w.j, c.id, c.status, c.restricted_until, c.decision_note, c.appeal_status, c.appeal_note,
    coalesce(c.status = 'restricted' and c.appeal_status = 'none' and c.restricted_until > now(), false)
  from w left join c on true
  where (select uid from me) is not null
$$;

create or replace function public.appeal_abuse_case(p_case uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare c public.abuse_cases;
begin
  select * into c from public.abuse_cases where id = p_case for update;
  if c.id is null or c.user_id is distinct from auth.uid() then raise exception 'Case not found'; end if;
  if c.status <> 'restricted' then raise exception 'Only a restriction can be appealed'; end if;
  if c.appeal_status <> 'none' then raise exception 'You have already appealed this decision'; end if;
  if char_length(btrim(coalesce(p_text, ''))) not between 10 and 1000 then
    raise exception 'Explain what happened in 10 to 1,000 characters';
  end if;
  update public.abuse_cases set appeal_status = 'pending', appeal_text = btrim(p_text), appealed_at = now() where id = c.id;
end $$;

-- ---------------------------------------------------------------------------
-- Administrators
-- ---------------------------------------------------------------------------

create or replace function public.can_decide_abuse() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'), false)
$$;

-- Cases waiting for a decision or an appeal answer, with what was counted.
create or replace function public.admin_abuse_cases(p_status text default 'waiting')
returns table (case_id uuid, user_id uuid, user_name text, user_phone text, rule public.abuse_rule,
               status public.abuse_case_status, opened_at timestamptz, restricted_until timestamptz,
               decision_note text, appeal_status public.appeal_status, appeal_text text, appealed_at timestamptz,
               warnings int, signals jsonb)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    select c.id, c.user_id, p.display_name, p.phone, c.rule, c.status, c.opened_at, c.restricted_until,
      c.decision_note, c.appeal_status, c.appeal_text, c.appealed_at,
      (select count(*)::int from public.account_warnings w where w.user_id = c.user_id and w.created_at > now() - interval '90 days'),
      (select coalesce(jsonb_agg(jsonb_build_object('rule', s.rule, 'at', s.created_at, 'context', s.context,
                                                    'with', o.display_name) order by s.created_at desc), '[]')
         from public.abuse_signals s left join public.profiles o on o.id = s.other_id
        where s.user_id = c.user_id and s.created_at > now() - interval '90 days')
    from public.abuse_cases c
    join public.profiles p on p.id = c.user_id
    where case p_status
      when 'waiting' then c.status = 'open' or c.appeal_status = 'pending'
      when 'restricted' then c.status = 'restricted' and c.restricted_until > now()
      else true end
    order by c.opened_at desc
    limit 200;
end $$;

-- Restrict for some days, or dismiss. Owner and administrators only; audited; the person is told.
create or replace function public.decide_abuse_case(p_case uuid, p_restrict boolean, p_days int, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare c public.abuse_cases;
begin
  if not public.can_decide_abuse() then raise exception 'Only the platform owner and administrators can decide cases'; end if;
  select * into c from public.abuse_cases where id = p_case for update;
  if c.id is null then raise exception 'Case not found'; end if;
  if c.status <> 'open' then raise exception 'This case has already been decided'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Write a short note the person will see'; end if;
  if p_restrict and (p_days is null or p_days not between 1 and 365) then raise exception 'Restrict for 1 to 365 days'; end if;

  update public.abuse_cases
     set status = case when p_restrict then 'restricted' else 'dismissed' end::public.abuse_case_status,
         restricted_until = case when p_restrict then now() + make_interval(days => p_days) end,
         decided_by = auth.uid(), decided_at = now(), decision_note = btrim(p_note)
   where id = c.id;
  insert into public.notifications (user_id, kind, data)
  values (c.user_id, case when p_restrict then 'account_restricted' else 'account_case_closed' end,
          jsonb_build_object('days', p_days, 'note', btrim(p_note)));
  perform public.write_audit(case when p_restrict then 'abuse.restricted' else 'abuse.dismissed' end, 'abuse_cases', c.id::text,
    jsonb_build_object('user_id', c.user_id, 'days', p_days, 'note', btrim(p_note)));
end $$;

-- Answer an appeal: uphold keeps the restriction; overturn lifts it at once.
create or replace function public.decide_appeal(p_case uuid, p_overturn boolean, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare c public.abuse_cases;
begin
  if not public.can_decide_abuse() then raise exception 'Only the platform owner and administrators can decide appeals'; end if;
  select * into c from public.abuse_cases where id = p_case for update;
  if c.id is null or c.appeal_status <> 'pending' then raise exception 'No appeal waiting on this case'; end if;
  if c.decided_by = auth.uid() and exists (select 1 from public.platform_admins where role in ('platform_owner', 'admin') and user_id <> auth.uid()) then
    raise exception 'Someone other than the person who made the decision should answer the appeal';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Write a short note the person will see'; end if;
  update public.abuse_cases
     set appeal_status = case when p_overturn then 'overturned' else 'upheld' end::public.appeal_status,
         appeal_decided_by = auth.uid(), appeal_decided_at = now(), appeal_note = btrim(p_note),
         status = case when p_overturn then 'lifted' else status end::public.abuse_case_status,
         restricted_until = case when p_overturn then now() else restricted_until end
   where id = c.id;
  insert into public.notifications (user_id, kind, data)
  values (c.user_id, 'appeal_decided', jsonb_build_object('overturned', p_overturn, 'note', btrim(p_note)));
  perform public.write_audit('abuse.appeal_decided', 'abuse_cases', c.id::text,
    jsonb_build_object('user_id', c.user_id, 'overturned', p_overturn, 'note', btrim(p_note)));
end $$;

-- ---------------------------------------------------------------------------
-- Revenue by day and transaction search, for the admin site
-- ---------------------------------------------------------------------------

create or replace function public.fee_revenue_daily(p_days int default 30)
returns table (day date, connections bigint, net_minor bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    with days as (
      select generate_series(((now() at time zone 'Africa/Nairobi')::date - (least(greatest(p_days, 1), 366) - 1)),
                             (now() at time zone 'Africa/Nairobi')::date, interval '1 day')::date as d
    )
    select days.d, count(c.id)::bigint,
      coalesce(sum(c.customer_paid_minor + c.provider_paid_minor - c.refunded_minor), 0)::bigint
    from days
    left join public.connections c on (c.established_at at time zone 'Africa/Nairobi')::date = days.d
    group by days.d
    order by days.d;
end $$;

-- Find money movements by reference (FEE-…, TOP-…), M-Pesa receipt, or person (phone or name).
create or replace function public.admin_search_transactions(p_query text)
returns table (source text, created_at timestamptz, user_name text, user_phone text, kind text,
               amount_minor bigint, reference text, detail text)
language plpgsql security definer set search_path = public as $$
declare
  q text := upper(btrim(coalesce(p_query, '')));
  v_digits text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_phone text;
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  if char_length(q) < 3 then raise exception 'Type at least 3 characters'; end if;
  v_phone := case when v_digits ~ '^(254|0)?[17][0-9]{8}$' then '254' || right(v_digits, 9) end;
  perform public.write_audit('wallet.searched', 'wallet_entries', null, jsonb_build_object('query', btrim(p_query)));
  return query
    (select 'wallet'::text, e.created_at, p.display_name, p.phone, e.kind::text, e.amount_minor, e.reference,
            e.description || coalesce(' · ' || e.reason, '')
       from public.wallet_entries e join public.profiles p on p.id = e.user_id
      where upper(e.reference) = q or upper(e.description) like '%' || q || '%'
         or (v_phone is not null and p.phone in (v_phone, '+' || v_phone))
         or (v_phone is null and p.display_name ilike '%' || btrim(p_query) || '%'))
    union all
    (select 'mpesa', i.created_at, p.display_name, p.phone, i.purpose || ':' || i.status::text, i.amount * 100,
            coalesce(i.provider_receipt, i.provider_ref, i.id::text), coalesce(i.status_detail, i.description)
       from public.payment_intents i join public.profiles p on p.id = i.user_id
      where upper(coalesce(i.provider_receipt, '')) = q or i.provider_ref = btrim(p_query)
         or (v_phone is not null and (i.payer_phone = v_phone or p.phone in (v_phone, '+' || v_phone))))
    order by 2 desc
    limit 200;
end $$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.abuse_settings enable row level security;
alter table public.abuse_signals enable row level security;
alter table public.account_warnings enable row level security;
alter table public.abuse_cases enable row level security;

create policy "Admins read abuse settings" on public.abuse_settings for select to authenticated using (public.is_admin());
create policy "Admins read abuse signals" on public.abuse_signals for select to authenticated using (public.is_admin());
create policy "Users read their warnings" on public.account_warnings for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "Users read their cases" on public.abuse_cases for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
grant select on public.abuse_settings, public.abuse_signals, public.account_warnings, public.abuse_cases to authenticated;

revoke execute on function
  public.is_restricted(uuid), public.record_abuse_signal(uuid, public.abuse_rule, uuid, text, uuid),
  public.connections_abuse_signal(), public.quotes_abuse_signal(), public.contact_share_abuse_signal(),
  public.refuse_if_restricted(), public.driver_status_refuse_if_restricted(),
  public.my_account_standing(), public.appeal_abuse_case(uuid, text), public.can_decide_abuse(),
  public.admin_abuse_cases(text), public.decide_abuse_case(uuid, boolean, int, text), public.decide_appeal(uuid, boolean, text),
  public.fee_revenue_daily(int), public.admin_search_transactions(text)
  from public, anon;
grant execute on function
  public.my_account_standing(), public.appeal_abuse_case(uuid, text), public.can_decide_abuse(),
  public.admin_abuse_cases(text), public.decide_abuse_case(uuid, boolean, int, text), public.decide_appeal(uuid, boolean, text),
  public.fee_revenue_daily(int), public.admin_search_transactions(text)
  to authenticated;
