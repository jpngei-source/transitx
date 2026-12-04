-- Wallet and connection fees (stage 1 of payments).
--
-- How Sojona earns: a small fixed fee from EACH side when a customer and a provider link up
-- (a driver accepts a Quick ride, or a driver confirms a shared-ride booking). Never a percentage.
-- Fares are paid straight to the driver (cash or M-Pesa); the wallet only holds fee credit.
--
--   * Every user has a prepaid wallet in Kenya shillings, topped up with M-Pesa (KSh 10 to 1,000 per
--     top-up). Credit arrives only after the payment is confirmed with Safaricom, exactly once.
--   * The wallet cannot be withdrawn or transferred. It is fee credit, not stored money.
--   * The ledger (wallet_entries) is append-only. The balance is the running total of the ledger and
--     can never go below zero.
--   * Linking up charges both sides in one transaction: both are charged or neither is. If one side
--     is short, the other side may choose to pay both fees.
--   * If the OTHER person cancels after the link-up, your fee comes back automatically. If you
--     cancel, it does not. A driver who waited at the pickup for 5 minutes and then cancels counts as
--     a passenger no-show, so the driver's fee comes back.
--   * Fees start switched OFF (free period) until the owner turns them on. Link-ups are still
--     recorded, with a fee of 0.
--   * Fee amounts, top-up limits and the on/off switch are changed only by the platform owner, and
--     every change and every manual wallet correction is in the audit log.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

create table public.fee_settings (
  id               int primary key default 1 check (id = 1),
  fees_enabled     boolean not null default false,
  currency         char(3) not null default 'KES',
  topup_min_minor  bigint not null default 1000   check (topup_min_minor >= 100),      -- KSh 10
  topup_max_minor  bigint not null default 100000 check (topup_max_minor <= 15000000), -- KSh 1,000
  noshow_wait_s    int not null default 300 check (noshow_wait_s between 60 and 3600),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users (id),
  check (topup_min_minor <= topup_max_minor),
  -- M-Pesa takes whole shillings.
  check (topup_min_minor % 100 = 0 and topup_max_minor % 100 = 0)
);
insert into public.fee_settings (id) values (1);

-- The fee each side pays per link-up, by service.
create table public.connection_fees (
  country_code  char(2) not null references public.countries (code),
  service       text not null check (service in ('car', 'motorbike', 'tuktuk', 'ride_share', 'cargo', 'matatu')),
  fee_minor     bigint not null check (fee_minor between 0 and 100000),
  updated_at    timestamptz not null default now(),
  primary key (country_code, service)
);
insert into public.connection_fees (country_code, service, fee_minor) values
  ('KE', 'car', 1000), ('KE', 'motorbike', 500), ('KE', 'tuktuk', 500),
  ('KE', 'ride_share', 1000), ('KE', 'cargo', 1000), ('KE', 'matatu', 1000);

create or replace function public.connection_fee(p_service text, p_country char(2) default 'KE') returns bigint
language sql stable security definer set search_path = public as $$
  select case when s.fees_enabled then coalesce(f.fee_minor, 0) else 0 end
    from public.fee_settings s
    left join public.connection_fees f on f.country_code = p_country and f.service = p_service
   where s.id = 1
$$;

-- ---------------------------------------------------------------------------
-- Wallets and the ledger
-- ---------------------------------------------------------------------------

create table public.wallets (
  user_id        uuid primary key references auth.users (id) on delete restrict,
  balance_minor  bigint not null default 0 check (balance_minor >= 0),
  currency       char(3) not null default 'KES',
  updated_at     timestamptz not null default now()
);

create type public.wallet_entry_kind as enum ('topup', 'connection_fee', 'fee_refund', 'adjustment');

create type public.connection_payer as enum ('each', 'customer_pays_both', 'provider_pays_both', 'free');
create type public.connection_status as enum ('established', 'cancelled_by_customer', 'cancelled_by_provider');

-- One row per link-up between a customer and a provider. A Quick ride that a driver hands back and
-- another driver accepts has two rows; only one can be live at a time.
create table public.connections (
  id                   uuid primary key default gen_random_uuid(),
  kind                 text not null check (kind in ('ride', 'booking', 'cargo', 'matatu')),
  subject_id           uuid not null,               -- the ride, booking, ...
  service              text not null,
  country_code         char(2) not null default 'KE',
  customer_id          uuid not null references auth.users (id),
  provider_id          uuid not null references auth.users (id),
  fee_minor            bigint not null check (fee_minor >= 0),   -- per side
  payer                public.connection_payer not null,
  customer_paid_minor  bigint not null default 0 check (customer_paid_minor >= 0),
  provider_paid_minor  bigint not null default 0 check (provider_paid_minor >= 0),
  status               public.connection_status not null default 'established',
  established_at       timestamptz not null default now(),
  ended_at             timestamptz,
  end_reason           text,
  refunded_to          uuid references auth.users (id),
  refunded_minor       bigint not null default 0,
  check (customer_id <> provider_id),
  check (customer_paid_minor + provider_paid_minor = case when payer = 'free' then 0 else 2 * fee_minor end)
);
create unique index connections_one_live on public.connections (kind, subject_id) where status = 'established';
create index connections_customer_idx on public.connections (customer_id, established_at desc);
create index connections_provider_idx on public.connections (provider_id, established_at desc);
create index connections_established_idx on public.connections (established_at desc);

create table public.wallet_entries (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users (id) on delete restrict,
  kind               public.wallet_entry_kind not null,
  amount_minor       bigint not null check (amount_minor <> 0),  -- + credit, - debit
  balance_after      bigint not null check (balance_after >= 0),
  currency           char(3) not null default 'KES',
  reference          text not null unique,                        -- shown to the user and support
  description        text not null,
  connection_id      uuid references public.connections (id),
  payment_intent_id  uuid unique references public.payment_intents (id),  -- a top-up is credited once
  reason             text,                                         -- manual corrections only
  created_by         uuid references auth.users (id),             -- manual corrections only
  created_at         timestamptz not null default now(),
  check ((kind = 'topup') = (payment_intent_id is not null)),
  check (kind <> 'adjustment' or (reason is not null and created_by is not null))
);
create index wallet_entries_user_idx on public.wallet_entries (user_id, created_at desc);
create index wallet_entries_connection_idx on public.wallet_entries (connection_id);
create index wallet_entries_created_idx on public.wallet_entries (created_at desc);

-- The ledger is permanent: no edits, no deletes, from anyone.
create or replace function public.wallet_entries_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'Wallet entries cannot be changed or deleted';
end $$;
create trigger wallet_entries_no_update before update or delete on public.wallet_entries
  for each row execute function public.wallet_entries_immutable();

-- A short code people can read out to support, e.g. FEE-7A3C90E21B4F.
create or replace function public.wallet_reference(p_prefix text) returns text
language sql volatile as $$
  select p_prefix || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
$$;

-- Moves the balance and writes the ledger line together. Internal: callers lock the wallet first.
create or replace function public.wallet_post(
  p_user uuid, p_kind public.wallet_entry_kind, p_amount bigint, p_prefix text, p_description text,
  p_connection uuid default null, p_intent uuid default null, p_reason text default null, p_by uuid default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_after bigint;
begin
  insert into public.wallets (user_id) values (p_user) on conflict do nothing;
  update public.wallets set balance_minor = balance_minor + p_amount, updated_at = now()
   where user_id = p_user
  returning balance_minor into v_after;
  if v_after < 0 then raise exception 'Not enough wallet balance' using hint = 'own_short'; end if;
  insert into public.wallet_entries (user_id, kind, amount_minor, balance_after, reference, description,
                                     connection_id, payment_intent_id, reason, created_by)
  values (p_user, p_kind, p_amount, v_after, public.wallet_reference(p_prefix), p_description,
          p_connection, p_intent, p_reason, p_by);
  return v_after;
end $$;

create or replace function public.wallet_balance(p_user uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce((select balance_minor from public.wallets where user_id = p_user), 0)
$$;

-- ---------------------------------------------------------------------------
-- Top-ups: M-Pesa payment intents with purpose 'wallet_topup'
-- ---------------------------------------------------------------------------

alter table public.payment_intents
  add column purpose text not null default 'test' check (purpose in ('test', 'wallet_topup'));

-- Top-up amounts are checked in the database as well as in the edge function.
create or replace function public.payment_intents_topup_limits() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.fee_settings;
begin
  if new.purpose = 'wallet_topup' then
    select * into s from public.fee_settings where id = 1;
    if new.currency <> s.currency or new.amount * 100 < s.topup_min_minor or new.amount * 100 > s.topup_max_minor then
      raise exception 'Top-up must be between KSh % and KSh %', s.topup_min_minor / 100, s.topup_max_minor / 100;
    end if;
  end if;
  return new;
end $$;
create trigger payment_intents_topup_limits before insert on public.payment_intents
  for each row execute function public.payment_intents_topup_limits();

-- Credit the wallet the moment a top-up is confirmed. The unique payment_intent_id on the ledger
-- means a replayed confirmation can never credit twice, and the final-status guard on
-- payment_intents means a confirmed payment can never be re-opened.
create or replace function public.payment_intents_credit_wallet() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.purpose = 'wallet_topup' and new.status = 'succeeded' and old.status is distinct from 'succeeded'
     and not exists (select 1 from public.wallet_entries where payment_intent_id = new.id) then
    perform 1 from public.wallets where user_id = new.user_id for update;
    perform public.wallet_post(new.user_id, 'topup', new.amount * 100, 'TOP',
      'M-Pesa top-up' || coalesce(' ' || new.provider_receipt, ''), null, new.id);
    insert into public.notifications (user_id, kind, data)
    values (new.user_id, 'wallet_credited', jsonb_build_object(
      'amount_minor', new.amount * 100, 'currency', new.currency, 'receipt', new.provider_receipt,
      'balance_minor', public.wallet_balance(new.user_id)));
  end if;
  return new;
end $$;
create trigger payment_intents_credit_wallet after update of status on public.payment_intents
  for each row execute function public.payment_intents_credit_wallet();

-- ---------------------------------------------------------------------------
-- Linking up: charge both sides, or neither
-- ---------------------------------------------------------------------------

-- Charges the connection fee for one link-up and records it. Idempotent: if the subject already has a
-- live connection, that one is returned and nobody is charged again.
--   p_actor      who is acting now (their own shortfall is reported as 'own_short')
--   p_payer      'each' normally; '<side>_pays_both' when one side covers the other
-- Raises with hint 'own_short' or 'other_short' so the app can offer a top-up or "pay both fees".
create or replace function public.establish_connection(
  p_kind text, p_subject uuid, p_service text, p_customer uuid, p_provider uuid, p_actor uuid,
  p_payer public.connection_payer default 'each', p_country char(2) default 'KE')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c public.connections;
  v_fee bigint := public.connection_fee(p_service, p_country);
  v_cust bigint;
  v_prov bigint;
  v_cust_due bigint;
  v_prov_due bigint;
  v_payer public.connection_payer := p_payer;
  v_id uuid;
  v_what text;
begin
  select * into c from public.connections where kind = p_kind and subject_id = p_subject and status = 'established';
  if c.id is not null then return c.id; end if;

  if v_fee = 0 then
    v_payer := 'free';
    v_cust_due := 0; v_prov_due := 0;
  elsif v_payer = 'each' then
    v_cust_due := v_fee; v_prov_due := v_fee;
  elsif v_payer = 'customer_pays_both' then
    v_cust_due := 2 * v_fee; v_prov_due := 0;
  elsif v_payer = 'provider_pays_both' then
    v_cust_due := 0; v_prov_due := 2 * v_fee;
  else
    raise exception 'Unknown fee option';
  end if;

  -- Lock both wallets in a fixed order so two link-ups at once cannot deadlock or overspend.
  insert into public.wallets (user_id) values (p_customer), (p_provider) on conflict do nothing;
  perform 1 from public.wallets where user_id in (p_customer, p_provider) order by user_id for update;
  v_cust := public.wallet_balance(p_customer);
  v_prov := public.wallet_balance(p_provider);

  if v_cust < v_cust_due or v_prov < v_prov_due then
    -- Report the actor's own shortfall first: they can fix that themselves.
    if (p_actor = p_customer and v_cust < v_cust_due) or (p_actor = p_provider and v_prov < v_prov_due) then
      raise exception 'Top up your wallet to continue. The Sojona fee is KSh %', round(v_fee / 100.0, 2)
        using hint = 'own_short';
    end if;
    raise exception 'The other person''s wallet is short of the KSh % fee. You can pay both fees to continue.',
      round(v_fee / 100.0, 2) using hint = 'other_short';
  end if;

  insert into public.connections (kind, subject_id, service, country_code, customer_id, provider_id, fee_minor,
                                  payer, customer_paid_minor, provider_paid_minor)
  values (p_kind, p_subject, p_service, p_country, p_customer, p_provider, v_fee, v_payer, v_cust_due, v_prov_due)
  returning id into v_id;

  v_what := case p_kind when 'ride' then 'ride' when 'booking' then 'shared ride booking' else p_kind end;
  if v_cust_due > 0 then
    perform public.wallet_post(p_customer, 'connection_fee', -v_cust_due, 'FEE',
      case when v_payer = 'customer_pays_both' then 'Sojona fee for both sides, ' else 'Sojona fee, ' end || v_what, v_id);
  end if;
  if v_prov_due > 0 then
    perform public.wallet_post(p_provider, 'connection_fee', -v_prov_due, 'FEE',
      case when v_payer = 'provider_pays_both' then 'Sojona fee for both sides, ' else 'Sojona fee, ' end || v_what, v_id);
  end if;
  return v_id;
end $$;

-- Ends a live link-up because one side cancelled. The other side gets back everything they paid
-- (including a fee they covered for the canceller). The side that cancelled gets nothing back.
-- Idempotent: a connection that has already ended is left alone.
create or replace function public.end_connection(p_kind text, p_subject uuid, p_cancelled_by text, p_reason text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  c public.connections;
  v_to uuid;
  v_amount bigint;
begin
  if p_cancelled_by not in ('customer', 'provider') then raise exception 'Unknown side'; end if;
  select * into c from public.connections where kind = p_kind and subject_id = p_subject and status = 'established' for update;
  if c.id is null then return 0; end if;

  if p_cancelled_by = 'customer' then
    v_to := c.provider_id; v_amount := c.provider_paid_minor;
  else
    v_to := c.customer_id; v_amount := c.customer_paid_minor;
  end if;

  update public.connections
     set status = case when p_cancelled_by = 'customer' then 'cancelled_by_customer' else 'cancelled_by_provider' end::public.connection_status,
         ended_at = now(), end_reason = nullif(btrim(p_reason), ''),
         refunded_to = case when v_amount > 0 then v_to end, refunded_minor = v_amount
   where id = c.id;

  if v_amount > 0 then
    perform 1 from public.wallets where user_id = v_to for update;
    perform public.wallet_post(v_to, 'fee_refund', v_amount, 'REF', 'Sojona fee returned: the other person cancelled', c.id);
    insert into public.notifications (user_id, kind, data)
    values (v_to, 'fee_refunded', jsonb_build_object('amount_minor', v_amount, 'currency', 'KES',
      'connection_kind', c.kind, 'subject_id', c.subject_id, 'balance_minor', public.wallet_balance(v_to)));
  end if;
  return v_amount;
end $$;

-- ---------------------------------------------------------------------------
-- What users see and do
-- ---------------------------------------------------------------------------

-- The signed-in user's wallet and the fee rules the app needs to explain charges.
create or replace function public.my_wallet()
returns table (balance_minor bigint, currency char(3), fees_enabled boolean, topup_min_minor bigint,
               topup_max_minor bigint, fees jsonb)
language sql stable security definer set search_path = public as $$
  select public.wallet_balance(auth.uid()), s.currency, s.fees_enabled, s.topup_min_minor, s.topup_max_minor,
    (select jsonb_object_agg(f.service, f.fee_minor) from public.connection_fees f where f.country_code = 'KE')
  from public.fee_settings s
  where s.id = 1 and auth.uid() is not null
$$;

-- The user's own side of one link-up, for the ride and booking screens.
create or replace function public.my_connection(p_kind text, p_subject uuid)
returns table (connection_id uuid, status public.connection_status, fee_minor bigint, payer public.connection_payer,
               i_paid_minor bigint, refunded_minor bigint, established_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.status, c.fee_minor, c.payer,
    case when c.customer_id = auth.uid() then c.customer_paid_minor else c.provider_paid_minor end,
    case when c.refunded_to = auth.uid() then c.refunded_minor else 0 end,
    c.established_at
  from public.connections c
  where c.kind = p_kind and c.subject_id = p_subject and auth.uid() in (c.customer_id, c.provider_id)
  order by c.established_at desc
  limit 1
$$;

-- Whether a user can cover their own fee for a service. Only yes/no: balances stay private.
create or replace function public.fee_ready(p_user uuid, p_service text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.wallet_balance(p_user) >= public.connection_fee(p_service)
$$;

-- ---------------------------------------------------------------------------
-- Owner controls (all audited)
-- ---------------------------------------------------------------------------

create or replace function public.set_fee_settings(p_fees_enabled boolean, p_topup_min_minor bigint, p_topup_max_minor bigint)
returns void language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change fees';
  end if;
  select to_jsonb(s) - 'updated_at' - 'updated_by' into before from public.fee_settings s where id = 1;
  update public.fee_settings
     set fees_enabled = coalesce(p_fees_enabled, fees_enabled),
         topup_min_minor = coalesce(p_topup_min_minor, topup_min_minor),
         topup_max_minor = coalesce(p_topup_max_minor, topup_max_minor),
         updated_at = now(), updated_by = auth.uid()
   where id = 1;
  perform public.write_audit('fees.settings_changed', 'fee_settings', '1', jsonb_build_object(
    'before', before,
    'after', (select to_jsonb(s) - 'updated_at' - 'updated_by' from public.fee_settings s where id = 1)));
end $$;

create or replace function public.set_connection_fee(p_service text, p_fee_minor bigint, p_country char(2) default 'KE')
returns void language plpgsql security definer set search_path = public as $$
declare v_before bigint;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change fees';
  end if;
  if p_fee_minor is null or p_fee_minor < 0 or p_fee_minor > 100000 or p_fee_minor % 100 <> 0 then
    raise exception 'A fee must be whole shillings from KSh 0 to KSh 1,000';
  end if;
  select fee_minor into v_before from public.connection_fees where country_code = p_country and service = p_service;
  if v_before is null then raise exception 'Unknown service'; end if;
  update public.connection_fees set fee_minor = p_fee_minor, updated_at = now()
   where country_code = p_country and service = p_service;
  perform public.write_audit('fees.fee_changed', 'connection_fees', p_country || ':' || p_service,
    jsonb_build_object('before_minor', v_before, 'after_minor', p_fee_minor));
end $$;

-- Manual wallet correction. Owner only, a reason is required, and the result can't go below zero.
create or replace function public.adjust_wallet(p_user uuid, p_amount_minor bigint, p_reason text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_after bigint;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can correct wallets';
  end if;
  if p_amount_minor is null or p_amount_minor = 0 or abs(p_amount_minor) > 10000000 then
    raise exception 'Enter an amount (up to KSh 100,000 either way)';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Give a reason for the correction'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'User not found'; end if;
  perform 1 from public.wallets where user_id = p_user for update;
  if public.wallet_balance(p_user) + p_amount_minor < 0 then
    raise exception 'The correction would take the wallet below zero';
  end if;
  v_after := public.wallet_post(p_user, 'adjustment', p_amount_minor, 'ADJ', 'Correction by Sojona support',
                                null, null, btrim(p_reason), auth.uid());
  perform public.write_audit('wallet.adjusted', 'wallets', p_user::text,
    jsonb_build_object('amount_minor', p_amount_minor, 'reason', btrim(p_reason), 'balance_after', v_after));
  return v_after;
end $$;

-- Admin view of one user's wallet. Reading it is audited too, because balances are private.
create or replace function public.admin_wallet(p_user uuid)
returns table (balance_minor bigint, entries jsonb)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  perform public.write_audit('wallet.viewed', 'wallets', p_user::text, '{}'::jsonb);
  return query select public.wallet_balance(p_user),
    coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at desc)
                from (select * from public.wallet_entries where user_id = p_user order by created_at desc limit 200) e), '[]');
end $$;

-- Fee income for a period, for the revenue page.
create or replace function public.fee_revenue(p_from timestamptz, p_to timestamptz)
returns table (service text, connections bigint, charged_minor bigint, refunded_minor bigint, net_minor bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    select c.service, count(*)::bigint,
      sum(c.customer_paid_minor + c.provider_paid_minor)::bigint,
      sum(c.refunded_minor)::bigint,
      sum(c.customer_paid_minor + c.provider_paid_minor - c.refunded_minor)::bigint
    from public.connections c
    where c.established_at >= p_from and c.established_at < p_to
    group by c.service
    order by c.service;
end $$;

-- ---------------------------------------------------------------------------
-- Notices
-- ---------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_requested', 'booking_confirmed', 'booking_declined', 'booking_expired',
  'booking_cancelled_by_passenger', 'booking_cancelled_by_driver', 'new_message',
  'trip_started', 'trip_completed', 'sos_raised',
  'ride_requested', 'ride_accepted', 'ride_arrived', 'ride_completed', 'ride_cancelled_by_passenger',
  'ride_driver_cancelled',
  'wallet_credited', 'fee_refunded'));

-- ---------------------------------------------------------------------------
-- Quick ride: the fee is charged when a driver accepts
-- ---------------------------------------------------------------------------

drop function public.accept_ride(uuid);
create or replace function public.accept_ride(p_ride uuid, p_pay_both boolean default false) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  s public.driver_status;
  r public.rides;
  f public.fare_rules;
begin
  perform public.expire_ride_searches();
  select * into s from public.driver_status where driver_id = uid for update;
  if s.driver_id is null or not s.online or s.online_until <= now() then raise exception 'Go online to accept rides'; end if;
  if s.current_ride is not null then raise exception 'Finish your current ride first'; end if;
  if not public.can_drive_on_demand(uid) then raise exception 'Complete the checks for carrying paying passengers first'; end if;

  select * into r from public.rides where id = p_ride for update;
  if r.id is null or r.status <> 'searching' then raise exception 'This request has already been taken or has ended'; end if;
  select * into f from public.fare_rules where country_code = r.country_code and vehicle_class = r.vehicle_class;
  if r.vehicle_class <> s.vehicle_class or r.passenger_id = uid
     or not st_dwithin(s.location, r.pickup, public.ride_reach_m(f, r.search_started_at))
     or public.is_blocked_between(r.passenger_id, uid) then
    raise exception 'This request is not available to you';
  end if;

  -- Both fees, or neither. Raises (and changes nothing) if a wallet is short.
  perform public.establish_connection('ride', r.id, r.vehicle_class::text, r.passenger_id, uid, uid,
    case when p_pay_both then 'provider_pays_both' else 'each' end::public.connection_payer, r.country_code);

  update public.rides set status = 'accepted', driver_id = uid, vehicle_id = s.vehicle_id, accepted_at = now()
   where id = r.id;
  update public.driver_status set current_ride = r.id where driver_id = uid;
  insert into public.notifications (user_id, kind, ride_id, data)
  values (r.passenger_id, 'ride_accepted', r.id, public.ride_notice_data(r.id, 'passenger'));
end $$;

-- Passenger cancels: the driver's fee comes back. Driver cancels: the passenger's fee comes back,
-- unless the driver waited at the pickup long enough for it to count as a no-show.
create or replace function public.cancel_ride(p_ride uuid, p_reason text default null) returns public.ride_status
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.rides;
  v_wait int := (select noshow_wait_s from public.fee_settings where id = 1);
begin
  select * into r from public.rides where id = p_ride for update;
  if r.id is null or uid not in (r.passenger_id, coalesce(r.driver_id, r.passenger_id)) then raise exception 'Ride not found'; end if;

  if uid = r.passenger_id then
    if r.status not in ('searching', 'accepted', 'arrived') then raise exception 'This ride can no longer be cancelled'; end if;
    update public.rides set status = 'cancelled_by_passenger', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
     where id = r.id;
    if r.driver_id is not null then
      perform public.end_connection('ride', r.id, 'customer', p_reason);
      update public.driver_status set current_ride = null where driver_id = r.driver_id and current_ride = r.id;
      insert into public.notifications (user_id, kind, ride_id, data)
      values (r.driver_id, 'ride_cancelled_by_passenger', r.id,
              public.ride_notice_data(r.id, 'driver') || jsonb_build_object('reason', nullif(btrim(p_reason), '')));
    end if;
    return 'cancelled_by_passenger';
  end if;

  if r.status not in ('accepted', 'arrived') then raise exception 'This ride can no longer be cancelled'; end if;
  if r.status = 'arrived' and r.arrived_at <= now() - make_interval(secs => v_wait) then
    -- The passenger did not come out: treated as the passenger's cancellation for fees.
    perform public.end_connection('ride', r.id, 'customer', coalesce(nullif(btrim(p_reason), ''), 'Passenger did not show up'));
  else
    perform public.end_connection('ride', r.id, 'provider', p_reason);
  end if;
  update public.driver_status set current_ride = null where driver_id = uid and current_ride = r.id;
  insert into public.notifications (user_id, kind, ride_id, data)
  values (r.passenger_id, 'ride_driver_cancelled', r.id, public.ride_notice_data(r.id, 'passenger'));
  update public.rides
     set status = 'searching', driver_id = null, vehicle_id = null, accepted_at = null, arrived_at = null,
         search_started_at = now(), search_expires_at = now() + interval '3 minutes'
   where id = r.id;
  perform public.write_audit('ride.driver_cancelled', 'rides', r.id::text,
    jsonb_build_object('driver_id', uid, 'reason', nullif(btrim(p_reason), '')));
  return 'searching';
end $$;

-- Drivers see whether the passenger can cover their own fee (yes/no only), so they know when
-- accepting would mean paying both.
drop function public.open_ride_requests();
create or replace function public.open_ride_requests()
returns table (ride_id uuid, vehicle_class public.vehicle_class, pickup_name text, pickup_note text,
               dropoff_name text, distance_m int, duration_s int, fare_minor bigint, currency char(3), night boolean,
               pickup_distance_m int, passenger_name text, passenger_rating numeric, passenger_ratings int,
               requested_at timestamptz, search_expires_at timestamptz,
               fee_minor bigint, passenger_fee_ready boolean)
language plpgsql security definer set search_path = public, extensions as $$
declare s public.driver_status;
begin
  perform public.expire_ride_searches();
  select * into s from public.driver_status where driver_id = auth.uid();
  if s.driver_id is null or not s.online or s.online_until <= now() or s.current_ride is not null then return; end if;
  return query
    select r.id, r.vehicle_class, r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m, r.duration_s,
      r.fare_minor, r.currency, r.night, round(st_distance(s.location, r.pickup))::int,
      p.display_name, ur.average, ur.ratings, r.requested_at, r.search_expires_at,
      public.connection_fee(r.vehicle_class::text, r.country_code),
      public.fee_ready(r.passenger_id, r.vehicle_class::text)
    from public.rides r
    join public.fare_rules f on f.country_code = r.country_code and f.vehicle_class = r.vehicle_class
    join public.profiles p on p.id = r.passenger_id
    cross join lateral public.user_rating(r.passenger_id) ur
    where r.status = 'searching' and r.vehicle_class = s.vehicle_class and r.passenger_id <> s.driver_id
      and st_dwithin(s.location, r.pickup, public.ride_reach_m(f, r.search_started_at))
      and not public.is_blocked_between(r.passenger_id, s.driver_id)
    order by st_distance(s.location, r.pickup);
end $$;

-- ---------------------------------------------------------------------------
-- Shared rides: the fee is charged when the driver confirms a booking
-- ---------------------------------------------------------------------------

-- A passenger can offer, when requesting or later, to pay both fees if the driver is short.
alter table public.bookings add column passenger_pays_both boolean not null default false;

create or replace function public.set_booking_pay_both(p_booking uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.bookings set passenger_pays_both = coalesce(p_on, false)
   where id = p_booking and passenger_id = auth.uid() and status = 'requested';
  if not found then raise exception 'Booking not found or already answered'; end if;
end $$;

drop function public.respond_to_booking(uuid, boolean, text);
create or replace function public.respond_to_booking(p_booking uuid, p_accept boolean, p_reason text default null,
                                                     p_pay_both boolean default false)
returns public.booking_status language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
  v_payer public.connection_payer := 'each';
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'Booking not found'; end if;
  select * into j from public.journeys where id = b.journey_id for update;
  if j.driver_id is distinct from auth.uid() then raise exception 'Booking not found'; end if;
  perform public.expire_booking_requests(j.id);
  select * into b from public.bookings where id = p_booking for update;
  if b.status <> 'requested' then raise exception 'This request has already been answered or has expired'; end if;

  if p_accept then
    if j.status <> 'scheduled' then raise exception 'This journey is no longer taking bookings'; end if;
    if p_pay_both then
      v_payer := 'provider_pays_both';
    elsif b.passenger_pays_both and not public.fee_ready(j.driver_id, 'ride_share') then
      v_payer := 'customer_pays_both';
    end if;
    perform public.establish_connection('booking', b.id, 'ride_share', b.passenger_id, j.driver_id, j.driver_id,
                                        v_payer, j.country_code);
    update public.journeys set seats_held = seats_held - b.seats, seats_booked = seats_booked + b.seats where id = j.id;
    update public.bookings set status = 'confirmed', responded_at = now() where id = b.id;
    return 'confirmed';
  end if;
  update public.journeys set seats_held = seats_held - b.seats where id = j.id;
  update public.bookings set status = 'declined', responded_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = b.id;
  return 'declined';
end $$;

create or replace function public.cancel_booking(p_booking uuid, p_reason text default null)
returns public.booking_status language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
  v_status public.booking_status;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'Booking not found'; end if;
  select * into j from public.journeys where id = b.journey_id for update;
  if auth.uid() = b.passenger_id then v_status := 'cancelled_by_passenger';
  elsif auth.uid() = j.driver_id then v_status := 'cancelled_by_driver';
  else raise exception 'Booking not found';
  end if;
  select * into b from public.bookings where id = p_booking;
  if b.status not in ('requested', 'confirmed') then raise exception 'This booking cannot be cancelled now'; end if;
  if j.status <> 'scheduled' then raise exception 'The journey has already started'; end if;

  if b.status = 'requested' then
    update public.journeys set seats_held = seats_held - b.seats where id = j.id;
  else
    update public.journeys set seats_booked = seats_booked - b.seats where id = j.id;
    perform public.end_connection('booking', b.id,
      case when v_status = 'cancelled_by_passenger' then 'customer' else 'provider' end, p_reason);
  end if;
  update public.bookings set status = v_status, cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = b.id;
  return v_status;
end $$;

create or replace function public.cancel_journey(p_journey uuid, p_reason text default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  j public.journeys;
  n int;
  b record;
begin
  select * into j from public.journeys where id = p_journey for update;
  if j.id is null or j.driver_id is distinct from auth.uid() then raise exception 'Journey not found'; end if;
  if j.status <> 'scheduled' then raise exception 'Only a journey that has not started can be cancelled'; end if;

  -- Every confirmed passenger gets their fee back: the driver cancelled.
  for b in select id from public.bookings where journey_id = j.id and status = 'confirmed' loop
    perform public.end_connection('booking', b.id, 'provider', p_reason);
  end loop;

  update public.bookings
     set status = 'cancelled_by_driver', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where journey_id = j.id and status in ('requested', 'confirmed');
  get diagnostics n = row_count;
  update public.journeys
     set status = 'cancelled', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), ''),
         seats_held = 0, seats_booked = 0
   where id = j.id;
  return n;  -- passengers affected
end $$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.fee_settings enable row level security;
alter table public.connection_fees enable row level security;
alter table public.wallets enable row level security;
alter table public.wallet_entries enable row level security;
alter table public.connections enable row level security;

create policy "Anyone signed in reads fee settings" on public.fee_settings for select to authenticated using (true);
create policy "Anyone signed in reads fees" on public.connection_fees for select to authenticated using (true);
create policy "Users read their own wallet" on public.wallets for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "Users read their own wallet entries" on public.wallet_entries for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "Users read their own connections" on public.connections for select to authenticated
  using (auth.uid() in (customer_id, provider_id) or public.is_admin());
-- No insert, update or delete policies: money moves only through the functions above.

grant select on public.fee_settings, public.connection_fees, public.wallets, public.wallet_entries, public.connections
  to authenticated;

revoke execute on function
  public.wallet_post(uuid, public.wallet_entry_kind, bigint, text, text, uuid, uuid, text, uuid),
  public.establish_connection(text, uuid, text, uuid, uuid, uuid, public.connection_payer, char),
  public.end_connection(text, uuid, text, text),
  public.wallet_balance(uuid), public.fee_ready(uuid, text), public.wallet_reference(text),
  public.payment_intents_credit_wallet(), public.payment_intents_topup_limits(), public.wallet_entries_immutable(),
  public.connection_fee(text, char),
  public.my_wallet(), public.my_connection(text, uuid), public.set_fee_settings(boolean, bigint, bigint),
  public.set_connection_fee(text, bigint, char), public.adjust_wallet(uuid, bigint, text),
  public.admin_wallet(uuid), public.fee_revenue(timestamptz, timestamptz),
  public.accept_ride(uuid, boolean), public.open_ride_requests(),
  public.set_booking_pay_both(uuid, boolean), public.respond_to_booking(uuid, boolean, text, boolean)
  from public, anon;

grant execute on function
  public.connection_fee(text, char), public.my_wallet(), public.my_connection(text, uuid),
  public.set_fee_settings(boolean, bigint, bigint), public.set_connection_fee(text, bigint, char),
  public.adjust_wallet(uuid, bigint, text), public.admin_wallet(uuid), public.fee_revenue(timestamptz, timestamptz),
  public.accept_ride(uuid, boolean), public.open_ride_requests(),
  public.set_booking_pay_both(uuid, boolean), public.respond_to_booking(uuid, boolean, text, boolean)
  to authenticated;

-- The wallet updates on screen as soon as a top-up lands.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.wallets;
  end if;
end $$;
