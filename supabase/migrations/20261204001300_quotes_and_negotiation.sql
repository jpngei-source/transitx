-- Quotes and negotiation (stage 2 of payments).
--
-- Two ways to get a taxi, boda boda or tuk-tuk:
--   * Quick ride (unchanged): a fixed fare from the platform's fare rules; the first driver to accept gets it.
--   * Get quotes (new): the passenger asks; up to 10 nearby drivers of that type are told; each driver
--     can send a price, worked out from their own rates and editable before sending. The passenger
--     compares quotes and can accept one or offer a different price. Either side can counter; every
--     offer is kept, never overwritten. When one side accepts the other's latest offer, the price is
--     locked, the Sojona fee is charged to both sides (both or neither), and a normal ride starts at
--     the agreed fare.
--
-- Shared rides: a passenger can offer a different price per seat, within the cost-sharing range
-- (KSh 3 to 10 per km by default). The driver accepts or counters; the fee is charged when the second
-- person agrees.
--
-- Chat before a link-up is tied to the quote. Phone numbers typed into it are hidden, and each attempt
-- is recorded for the abuse checks in stage 3. After the link-up both phone numbers are shown as before.
--
-- Quotes are free: asking, quoting, countering, chatting and walking away cost nothing.

-- A driver who cancels a ride they negotiated ends it (other drivers didn't agree to that price).
alter type public.ride_status add value if not exists 'cancelled_by_driver';

-- ---------------------------------------------------------------------------
-- Driver rates
-- ---------------------------------------------------------------------------

create table public.driver_rates (
  driver_id              uuid not null references public.profiles (id) on delete cascade,
  vehicle_class          public.vehicle_class not null,
  currency               char(3) not null default 'KES',
  base_minor             bigint not null check (base_minor between 0 and 1000000),
  per_km_minor           bigint not null check (per_km_minor between 0 and 100000),
  minimum_minor          bigint not null check (minimum_minor between 0 and 10000000),
  waiting_per_min_minor  bigint not null default 0 check (waiting_per_min_minor between 0 and 100000),
  night_percent          int not null default 0 check (night_percent between 0 and 100),
  special_note           text check (special_note is null or char_length(special_note) <= 200),  -- e.g. luggage, tolls
  updated_at             timestamptz not null default now(),
  primary key (driver_id, vehicle_class)
);
create trigger driver_rates_touch before update on public.driver_rates
  for each row execute function public.touch_updated_at();

-- The driver's own rates, or the platform's fare rules for drivers who haven't set any.
create or replace function public.rate_card(p_driver uuid, p_class public.vehicle_class, p_country char(2) default 'KE')
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_build_object('source', 'driver', 'base_minor', r.base_minor, 'per_km_minor', r.per_km_minor,
       'minimum_minor', r.minimum_minor, 'waiting_per_min_minor', r.waiting_per_min_minor,
       'night_percent', r.night_percent, 'special_note', r.special_note, 'currency', r.currency)
       from public.driver_rates r where r.driver_id = p_driver and r.vehicle_class = p_class),
    (select jsonb_build_object('source', 'platform', 'base_minor', f.base_minor, 'per_km_minor', f.per_km_minor,
       'minimum_minor', f.minimum_minor, 'waiting_per_min_minor', 0, 'per_minute_minor', f.per_minute_minor,
       'night_percent', f.night_percent, 'special_note', null, 'currency', f.currency)
       from public.fare_rules f where f.country_code = p_country and f.vehicle_class = p_class))
$$;

-- A price from a rate card for a road distance, rounded to 10 shillings like fixed fares.
create or replace function public.price_from_rates(p_card jsonb, p_road_m int, p_duration_s int, p_night boolean)
returns bigint language sql immutable as $$
  select (round(
    greatest((p_card ->> 'base_minor')::bigint
             + (p_card ->> 'per_km_minor')::bigint * p_road_m / 1000.0
             + coalesce((p_card ->> 'per_minute_minor')::bigint, 0) * p_duration_s / 60.0,
             (p_card ->> 'minimum_minor')::bigint)
    * (100 + case when p_night then (p_card ->> 'night_percent')::int else 0 end) / 100.0
    / 1000) * 1000)::bigint
$$;

create or replace function public.set_my_rates(
  p_class public.vehicle_class, p_base_minor bigint, p_per_km_minor bigint, p_minimum_minor bigint,
  p_waiting_per_min_minor bigint, p_night_percent int, p_special_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.vehicles where owner_id = auth.uid() and active
                   and public.vehicle_class_of(category) = p_class) then
    raise exception 'Add a vehicle of this type first';
  end if;
  insert into public.driver_rates (driver_id, vehicle_class, base_minor, per_km_minor, minimum_minor,
                                   waiting_per_min_minor, night_percent, special_note)
  values (auth.uid(), p_class, p_base_minor, p_per_km_minor, p_minimum_minor, coalesce(p_waiting_per_min_minor, 0),
          coalesce(p_night_percent, 0), nullif(btrim(p_special_note), ''))
  on conflict (driver_id, vehicle_class) do update
    set base_minor = excluded.base_minor, per_km_minor = excluded.per_km_minor, minimum_minor = excluded.minimum_minor,
        waiting_per_min_minor = excluded.waiting_per_min_minor, night_percent = excluded.night_percent,
        special_note = excluded.special_note;
end $$;

-- ---------------------------------------------------------------------------
-- Quote requests, quotes and the offer history
-- ---------------------------------------------------------------------------

create type public.quote_request_status as enum ('open', 'agreed', 'cancelled', 'expired');
create type public.quote_status as enum ('open', 'agreed', 'declined', 'withdrawn', 'lost', 'expired');

create table public.quote_requests (
  id               uuid primary key default gen_random_uuid(),
  passenger_id     uuid not null references public.profiles (id),
  vehicle_class    public.vehicle_class not null,
  country_code     char(2) not null references public.countries (code),
  pickup_name      text not null check (char_length(btrim(pickup_name)) between 1 and 120),
  pickup           extensions.geography(Point, 4326) not null,
  pickup_note      text check (pickup_note is null or char_length(pickup_note) <= 200),
  dropoff_name     text not null check (char_length(btrim(dropoff_name)) between 1 and 120),
  dropoff          extensions.geography(Point, 4326) not null,
  distance_m       int not null check (distance_m > 0),
  duration_s       int not null check (duration_s > 0),
  night            boolean not null,
  guide_fare_minor bigint not null check (guide_fare_minor >= 0),   -- the Quick ride fare, for comparison
  currency         char(3) not null,
  status           public.quote_request_status not null default 'open',
  idempotency_key  text not null check (char_length(idempotency_key) between 8 and 100),
  expires_at       timestamptz not null,
  ride_id          uuid references public.rides (id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (passenger_id, idempotency_key)
);
create unique index quote_requests_one_open on public.quote_requests (passenger_id) where status = 'open';
create index quote_requests_open_gix on public.quote_requests using gist (pickup) where status = 'open';
create trigger quote_requests_touch before update on public.quote_requests
  for each row execute function public.touch_updated_at();

create table public.quotes (
  id             uuid primary key default gen_random_uuid(),
  request_id     uuid not null references public.quote_requests (id) on delete cascade,
  driver_id      uuid not null references public.profiles (id),
  vehicle_id     uuid not null references public.vehicles (id),
  status         public.quote_status not null default 'open',
  rate_snapshot  jsonb not null,                       -- the rates the first price was worked out from
  amount_minor   bigint not null check (amount_minor > 0),  -- the latest offer
  last_offer_by  text not null check (last_offer_by in ('driver', 'passenger')),
  offers         int not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (request_id, driver_id)
);
create index quotes_driver_idx on public.quotes (driver_id, created_at desc);
create trigger quotes_touch before update on public.quotes
  for each row execute function public.touch_updated_at();

-- Every price either side put forward, in order. Never changed or deleted.
create table public.quote_offers (
  id            uuid primary key default gen_random_uuid(),
  quote_id      uuid not null references public.quotes (id) on delete cascade,
  by_role       text not null check (by_role in ('driver', 'passenger')),
  amount_minor  bigint not null check (amount_minor > 0),
  note          text check (note is null or char_length(note) <= 200),
  created_at    timestamptz not null default now()
);
create index quote_offers_quote_idx on public.quote_offers (quote_id, created_at);

create or replace function public.history_is_permanent() returns trigger
language plpgsql as $$
begin
  raise exception 'Offer history cannot be changed or deleted';
end $$;
create trigger quote_offers_permanent before update or delete on public.quote_offers
  for each row when (pg_trigger_depth() = 0) execute function public.history_is_permanent();

alter table public.rides add column quote_id uuid references public.quotes (id);

-- At most this many offers per side on one quote, so nobody haggles forever.
create or replace function public.max_offers_per_side() returns int language sql immutable as $$ select 5 $$;

-- Requests past their time end; their open quotes end with them.
create or replace function public.expire_quote_requests() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with gone as (
    update public.quote_requests set status = 'expired' where status = 'open' and expires_at <= now() returning id
  )
  update public.quotes q set status = 'expired' from gone where q.request_id = gone.id and q.status = 'open';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Hiding phone numbers in chat before a link-up
-- ---------------------------------------------------------------------------

-- Kenyan mobile numbers in any common spacing (0712 345 678, +254-712-345678, 254712345678), and any
-- other run of 9 or more digits. Returns the text with each one replaced.
create or replace function public.hide_contact_numbers(p_text text) returns text
language sql immutable as $$
  select regexp_replace(
    regexp_replace(p_text, '(\+?\s*254|\m0)[\s.\-]*[17]([\s.\-]*[0-9]){8}', '[number hidden]', 'g'),
    '[0-9]([\s.\-]*[0-9]){8,}', '[number hidden]', 'g')
$$;

-- Each blocked attempt to share a number before a link-up, for the abuse checks (stage 3).
create table public.contact_share_blocks (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id),
  other_id    uuid not null references public.profiles (id),
  context     text not null check (context in ('quote', 'booking')),
  context_id  uuid not null,
  created_at  timestamptz not null default now()
);
create index contact_share_blocks_user_idx on public.contact_share_blocks (user_id, created_at desc);

create table public.quote_messages (
  id          uuid primary key default gen_random_uuid(),
  quote_id    uuid not null references public.quotes (id) on delete cascade,
  sender_id   uuid not null references public.profiles (id),
  body        text not null check (char_length(btrim(body)) between 1 and 1000),
  hidden_numbers boolean not null default false,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index quote_messages_quote_idx on public.quote_messages (quote_id, created_at);
create trigger quote_messages_read_only before update on public.quote_messages
  for each row execute function public.only_read_at_changes();

-- Booking chat (shared rides) gets the same protection while the booking is still a request.
create or replace function public.messages_hide_numbers() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
  v_clean text;
begin
  select * into b from public.bookings where id = new.booking_id;
  if b.status = 'requested' then
    v_clean := public.hide_contact_numbers(new.body);
    if v_clean is distinct from new.body then
      select * into j from public.journeys where id = b.journey_id;
      new.body := v_clean;
      insert into public.contact_share_blocks (user_id, other_id, context, context_id)
      values (new.sender_id, case when new.sender_id = b.passenger_id then j.driver_id else b.passenger_id end, 'booking', b.id);
    end if;
  end if;
  return new;
end $$;
create trigger messages_hide_numbers before insert on public.messages
  for each row execute function public.messages_hide_numbers();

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
  'wallet_credited', 'fee_refunded',
  'quote_requested', 'quote_received', 'quote_countered', 'quote_agreed', 'quote_message',
  'seat_price_offered'));

create or replace function public.quote_notice_data(p_quote uuid, p_to text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'to', p_to, 'quote_id', q.id, 'request_id', r.id, 'vehicle_class', r.vehicle_class,
    'pickup', r.pickup_name, 'dropoff', r.dropoff_name, 'amount_minor', q.amount_minor, 'currency', r.currency,
    'passenger_name', p.display_name, 'driver_name', d.display_name, 'ride_id', r.ride_id)
  from public.quotes q
  join public.quote_requests r on r.id = q.request_id
  join public.profiles p on p.id = r.passenger_id
  join public.profiles d on d.id = q.driver_id
  where q.id = p_quote
$$;

-- ---------------------------------------------------------------------------
-- Passenger: ask for quotes, compare, offer, accept
-- ---------------------------------------------------------------------------

create or replace function public.request_quotes(
  p_class public.vehicle_class,
  p_pickup_name text, p_pickup_lat double precision, p_pickup_lng double precision, p_pickup_note text,
  p_dropoff_name text, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_idempotency_key text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  f public.fare_rules;
  q record;
  v_pickup extensions.geography := public.geo_point(p_pickup_lat, p_pickup_lng);
  v_dropoff extensions.geography := public.geo_point(p_dropoff_lat, p_dropoff_lng);
  v_straight double precision;
  v_id uuid;
begin
  if uid is null then raise exception 'Sign in to ask for quotes'; end if;
  perform pg_advisory_xact_lock(hashtext('ride_request:' || uid::text));

  select id into v_id from public.quote_requests where passenger_id = uid and idempotency_key = p_idempotency_key;
  if v_id is not null then return v_id; end if;

  perform public.expire_ride_searches();
  perform public.expire_quote_requests();
  if exists (select 1 from public.rides where passenger_id = uid and status in ('searching', 'accepted', 'arrived', 'in_progress')) then
    raise exception 'You already have a ride in progress';
  end if;
  if exists (select 1 from public.quote_requests where passenger_id = uid and status = 'open') then
    raise exception 'You are already getting quotes. Accept one or cancel it first';
  end if;

  select * into f from public.fare_rules where country_code = 'KE' and vehicle_class = p_class and active;
  if f.vehicle_class is null then raise exception 'This vehicle type is not available'; end if;
  v_straight := st_distance(v_pickup, v_dropoff);
  if v_straight < 300 then raise exception 'Pickup and drop-off are too close together'; end if;
  if v_straight > 150000 then raise exception 'For trips over 150 km, offer or find a shared journey instead'; end if;
  select * into q from public.ride_fare(f, v_straight, now());

  insert into public.quote_requests (passenger_id, vehicle_class, country_code, pickup_name, pickup, pickup_note,
                                     dropoff_name, dropoff, distance_m, duration_s, night, guide_fare_minor, currency,
                                     idempotency_key, expires_at)
  values (uid, p_class, 'KE', btrim(p_pickup_name), v_pickup, nullif(btrim(p_pickup_note), ''), btrim(p_dropoff_name),
          v_dropoff, q.road_distance_m, greatest(q.duration_s, 60), q.night, q.fare_minor, f.currency,
          p_idempotency_key, now() + interval '10 minutes')
  returning id into v_id;

  insert into public.notifications (user_id, kind, data)
  select s.driver_id, 'quote_requested', jsonb_build_object('to', 'driver', 'request_id', v_id,
           'vehicle_class', p_class, 'pickup', btrim(p_pickup_name), 'dropoff', btrim(p_dropoff_name),
           'fare_minor', q.fare_minor, 'currency', f.currency)
    from public.driver_status s
   where s.vehicle_class = p_class and s.online and s.online_until > now() and s.current_ride is null
     and s.driver_id <> uid and st_dwithin(s.location, v_pickup, f.max_radius_m)
     and not public.is_blocked_between(uid, s.driver_id)
   order by st_distance(s.location, v_pickup)
   limit 10;
  return v_id;
end $$;

create or replace function public.cancel_quote_request(p_request uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.quote_requests;
begin
  select * into r from public.quote_requests where id = p_request for update;
  if r.id is null or r.passenger_id is distinct from auth.uid() then raise exception 'Request not found'; end if;
  if r.status <> 'open' then return; end if;
  update public.quote_requests set status = 'cancelled' where id = r.id;
  update public.quotes set status = 'lost' where request_id = r.id and status = 'open';
end $$;

create or replace function public.decline_quote(p_quote uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes;
  r public.quote_requests;
begin
  select * into q from public.quotes where id = p_quote for update;
  select * into r from public.quote_requests where id = q.request_id;
  if q.id is null or r.passenger_id is distinct from auth.uid() then raise exception 'Quote not found'; end if;
  if q.status <> 'open' then return; end if;
  update public.quotes set status = 'declined' where id = q.id;
end $$;

-- The passenger's view of their request: every quote with the driver's details (no phone, no plate
-- until they agree), the latest offer and who made it.
create or replace function public.quote_request_details(p_request uuid)
returns table (request_id uuid, status public.quote_request_status, vehicle_class public.vehicle_class,
               pickup_name text, dropoff_name text, distance_m int, duration_s int, guide_fare_minor bigint,
               currency char(3), expires_at timestamptz, ride_id uuid,
               quote_id uuid, quote_status public.quote_status, amount_minor bigint, last_offer_by text,
               my_offers_left int, driver_name text, driver_badge text, driver_rating numeric, driver_ratings int,
               vehicle text, driver_distance_m int, special_note text, unread_messages int)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.expire_quote_requests();
  return query
    select r.id, r.status, r.vehicle_class, r.pickup_name, r.dropoff_name, r.distance_m, r.duration_s,
      r.guide_fare_minor, r.currency, r.expires_at, r.ride_id,
      q.id, q.status, q.amount_minor, q.last_offer_by,
      case when q.id is null then null else public.max_offers_per_side()
        - (select count(*)::int from public.quote_offers o where o.quote_id = q.id and o.by_role = 'passenger') end,
      d.display_name, public.trust_badge(d.id), ur.average, ur.ratings,
      concat_ws(' ', v.colour, v.make, v.model),
      case when s.driver_id is not null then round(st_distance(s.location, r.pickup))::int end,
      q.rate_snapshot ->> 'special_note',
      (select count(*)::int from public.quote_messages m where m.quote_id = q.id and m.sender_id <> auth.uid() and m.read_at is null)
    from public.quote_requests r
    left join public.quotes q on q.request_id = r.id and q.status in ('open', 'agreed')
    left join public.profiles d on d.id = q.driver_id
    left join public.vehicles v on v.id = q.vehicle_id
    left join public.driver_status s on s.driver_id = q.driver_id
    left join lateral public.user_rating(q.driver_id) ur on true
    where r.id = p_request and r.passenger_id = auth.uid()
    order by q.amount_minor nulls last;
end $$;

-- ---------------------------------------------------------------------------
-- Driver: see requests, send a quote
-- ---------------------------------------------------------------------------

create or replace function public.open_quote_requests()
returns table (request_id uuid, vehicle_class public.vehicle_class, pickup_name text, pickup_note text,
               dropoff_name text, distance_m int, duration_s int, night boolean, guide_fare_minor bigint,
               suggested_minor bigint, currency char(3), pickup_distance_m int, passenger_name text,
               passenger_rating numeric, passenger_ratings int, expires_at timestamptz,
               my_quote_id uuid, my_quote_status public.quote_status, amount_minor bigint, last_offer_by text,
               fee_minor bigint, passenger_fee_ready boolean)
language plpgsql security definer set search_path = public, extensions as $$
declare s public.driver_status;
begin
  perform public.expire_quote_requests();
  select * into s from public.driver_status where driver_id = auth.uid();
  if s.driver_id is null or not s.online or s.online_until <= now() or s.current_ride is not null then return; end if;
  return query
    select r.id, r.vehicle_class, r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m, r.duration_s, r.night,
      r.guide_fare_minor,
      public.price_from_rates(public.rate_card(s.driver_id, r.vehicle_class, r.country_code), r.distance_m, r.duration_s, r.night),
      r.currency, round(st_distance(s.location, r.pickup))::int,
      p.display_name, ur.average, ur.ratings, r.expires_at,
      q.id, q.status, q.amount_minor, q.last_offer_by,
      public.connection_fee(r.vehicle_class::text, r.country_code),
      public.fee_ready(r.passenger_id, r.vehicle_class::text)
    from public.quote_requests r
    join public.fare_rules f on f.country_code = r.country_code and f.vehicle_class = r.vehicle_class
    join public.profiles p on p.id = r.passenger_id
    cross join lateral public.user_rating(r.passenger_id) ur
    left join public.quotes q on q.request_id = r.id and q.driver_id = s.driver_id
    where r.status = 'open' and r.vehicle_class = s.vehicle_class and r.passenger_id <> s.driver_id
      and st_dwithin(s.location, r.pickup, f.max_radius_m)
      and not public.is_blocked_between(r.passenger_id, s.driver_id)
      and (q.id is null or q.status = 'open')
    order by st_distance(s.location, r.pickup);
end $$;

create or replace function public.send_quote(p_request uuid, p_amount_minor bigint, p_note text default null) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  s public.driver_status;
  r public.quote_requests;
  f public.fare_rules;
  v_id uuid;
begin
  perform public.expire_quote_requests();
  select * into s from public.driver_status where driver_id = uid;
  if s.driver_id is null or not s.online or s.online_until <= now() then raise exception 'Go online to send quotes'; end if;
  if s.current_ride is not null then raise exception 'Finish your current ride first'; end if;
  if not public.can_drive_on_demand(uid) then raise exception 'Complete the checks for carrying paying passengers first'; end if;

  select * into r from public.quote_requests where id = p_request for update;
  if r.id is null or r.status <> 'open' then raise exception 'This request has ended'; end if;
  select * into f from public.fare_rules where country_code = r.country_code and vehicle_class = r.vehicle_class;
  if r.vehicle_class <> s.vehicle_class or r.passenger_id = uid or not st_dwithin(s.location, r.pickup, f.max_radius_m)
     or public.is_blocked_between(r.passenger_id, uid) then
    raise exception 'This request is not available to you';
  end if;
  if p_amount_minor is null or p_amount_minor < 1000 or p_amount_minor > 10000000 or p_amount_minor % 100 <> 0 then
    raise exception 'Quote a price in whole shillings, at least KSh 10';
  end if;
  if exists (select 1 from public.quotes where request_id = r.id and driver_id = uid) then
    raise exception 'You have already quoted. Change your price from the quote instead';
  end if;

  insert into public.quotes (request_id, driver_id, vehicle_id, rate_snapshot, amount_minor, last_offer_by)
  values (r.id, uid, s.vehicle_id, public.rate_card(uid, r.vehicle_class, r.country_code)
            || jsonb_build_object('distance_m', r.distance_m, 'duration_s', r.duration_s, 'night', r.night,
                                  'suggested_minor', public.price_from_rates(public.rate_card(uid, r.vehicle_class, r.country_code),
                                                                             r.distance_m, r.duration_s, r.night)),
          p_amount_minor, 'driver')
  returning id into v_id;
  insert into public.quote_offers (quote_id, by_role, amount_minor, note) values (v_id, 'driver', p_amount_minor, nullif(btrim(p_note), ''));
  insert into public.notifications (user_id, kind, data) values (r.passenger_id, 'quote_received', public.quote_notice_data(v_id, 'passenger'));
  return v_id;
end $$;

create or replace function public.withdraw_quote(p_quote uuid) returns void
language plpgsql security definer set search_path = public as $$
declare q public.quotes;
begin
  select * into q from public.quotes where id = p_quote for update;
  if q.id is null or q.driver_id is distinct from auth.uid() then raise exception 'Quote not found'; end if;
  if q.status <> 'open' then return; end if;
  update public.quotes set status = 'withdrawn' where id = q.id;
end $$;

-- ---------------------------------------------------------------------------
-- Either side: counter-offer, accept
-- ---------------------------------------------------------------------------

-- Locks the quote and its request and says which side the caller is on.
create or replace function public.quote_party(p_quote uuid, out q public.quotes, out r public.quote_requests, out role text)
language plpgsql security definer set search_path = public as $$
begin
  perform public.expire_quote_requests();
  select * into q from public.quotes where id = p_quote;
  if q.id is null then raise exception 'Quote not found'; end if;
  select * into r from public.quote_requests where id = q.request_id for update;
  select * into q from public.quotes where id = p_quote for update;
  role := case auth.uid() when r.passenger_id then 'passenger' when q.driver_id then 'driver' end;
  if role is null then raise exception 'Quote not found'; end if;
end $$;

create or replace function public.counter_offer(p_quote uuid, p_amount_minor bigint, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes;
  r public.quote_requests;
  v_role text;
  v record;
begin
  select * into v from public.quote_party(p_quote);
  q := v.q; r := v.r; v_role := v.role;
  if r.status <> 'open' or q.status <> 'open' then raise exception 'This quote has ended'; end if;
  if q.last_offer_by = v_role then raise exception 'Wait for the other person to answer your last offer'; end if;
  if p_amount_minor is null or p_amount_minor < 1000 or p_amount_minor > 10000000 or p_amount_minor % 100 <> 0 then
    raise exception 'Offer a price in whole shillings, at least KSh 10';
  end if;
  if p_amount_minor = q.amount_minor then raise exception 'That is the price already offered. Accept it instead'; end if;
  if (select count(*) from public.quote_offers where quote_id = q.id and by_role = v_role) >= public.max_offers_per_side() then
    raise exception 'You have made % offers on this quote. Accept the last price or try another quote', public.max_offers_per_side();
  end if;
  insert into public.quote_offers (quote_id, by_role, amount_minor, note) values (q.id, v_role, p_amount_minor, nullif(btrim(p_note), ''));
  update public.quotes set amount_minor = p_amount_minor, last_offer_by = v_role, offers = offers + 1 where id = q.id;
  -- Asking again gives the other side time to answer.
  update public.quote_requests set expires_at = greatest(expires_at, now() + interval '5 minutes') where id = r.id;
  insert into public.notifications (user_id, kind, data)
  values (case v_role when 'passenger' then q.driver_id else r.passenger_id end, 'quote_countered',
          public.quote_notice_data(q.id, case v_role when 'passenger' then 'driver' else 'passenger' end));
end $$;

-- Accepting the other side's latest offer locks the price, charges both fees (or neither) and starts the ride.
create or replace function public.accept_offer(p_quote uuid, p_pay_both boolean default false) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  q public.quotes;
  r public.quote_requests;
  v_role text;
  v record;
  s public.driver_status;
  v_ride uuid;
begin
  select * into v from public.quote_party(p_quote);
  q := v.q; r := v.r; v_role := v.role;
  if r.status = 'agreed' and q.status = 'agreed' then return r.ride_id; end if;   -- already done (a retry)
  if r.status <> 'open' or q.status <> 'open' then raise exception 'This quote has ended'; end if;
  if q.last_offer_by = v_role then raise exception 'The other person has to accept your offer'; end if;

  perform public.expire_ride_searches();
  select * into s from public.driver_status where driver_id = q.driver_id for update;
  if s.driver_id is null or s.current_ride is not null then raise exception 'This driver is busy with another ride now'; end if;
  if not public.can_drive_on_demand(q.driver_id) then raise exception 'This driver can''t take rides at the moment'; end if;
  if exists (select 1 from public.rides where passenger_id = r.passenger_id and status in ('searching', 'accepted', 'arrived', 'in_progress')) then
    raise exception 'The passenger already has a ride in progress';
  end if;

  insert into public.rides (passenger_id, vehicle_class, country_code, pickup_name, pickup, pickup_note, dropoff_name, dropoff,
                            distance_m, duration_s, fare_minor, currency, night, status, idempotency_key, search_expires_at,
                            driver_id, vehicle_id, accepted_at, quote_id)
  values (r.passenger_id, r.vehicle_class, r.country_code, r.pickup_name, r.pickup, r.pickup_note, r.dropoff_name, r.dropoff,
          r.distance_m, r.duration_s, q.amount_minor, r.currency, r.night, 'accepted', 'quote:' || q.id::text, now(),
          q.driver_id, q.vehicle_id, now(), q.id)
  returning id into v_ride;

  -- Both fees, or neither: if a wallet is short this raises and everything above is undone.
  perform public.establish_connection('ride', v_ride, r.vehicle_class::text, r.passenger_id, q.driver_id, auth.uid(),
    case when not p_pay_both then 'each'
         when v_role = 'passenger' then 'customer_pays_both' else 'provider_pays_both' end::public.connection_payer,
    r.country_code);

  update public.quotes set status = 'agreed' where id = q.id;
  update public.quotes set status = 'lost' where request_id = r.id and id <> q.id and status = 'open';
  update public.quote_requests set status = 'agreed', ride_id = v_ride where id = r.id;
  update public.driver_status set current_ride = v_ride where driver_id = q.driver_id;

  insert into public.notifications (user_id, kind, ride_id, data)
  values (case v_role when 'passenger' then q.driver_id else r.passenger_id end, 'quote_agreed', v_ride,
          public.quote_notice_data(q.id, case v_role when 'passenger' then 'driver' else 'passenger' end));
  return v_ride;
end $$;

-- Offer history for one quote, for either side.
create or replace function public.quote_history(p_quote uuid)
returns table (by_role text, amount_minor bigint, note text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select o.by_role, o.amount_minor, o.note, o.created_at
  from public.quote_offers o
  join public.quotes q on q.id = o.quote_id
  join public.quote_requests r on r.id = q.request_id
  where o.quote_id = p_quote and auth.uid() in (q.driver_id, r.passenger_id)
  order by o.created_at
$$;

-- ---------------------------------------------------------------------------
-- Chat on a quote
-- ---------------------------------------------------------------------------

create or replace function public.send_quote_message(p_quote uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes;
  r public.quote_requests;
  v_role text;
  v record;
  v_clean text;
  v_id uuid;
begin
  select * into v from public.quote_party(p_quote);
  q := v.q; r := v.r; v_role := v.role;
  if q.status <> 'open' then raise exception 'This conversation has ended'; end if;
  if char_length(btrim(coalesce(p_body, ''))) not between 1 and 1000 then raise exception 'Write a message up to 1,000 characters'; end if;
  v_clean := public.hide_contact_numbers(btrim(p_body));
  insert into public.quote_messages (quote_id, sender_id, body, hidden_numbers)
  values (q.id, auth.uid(), v_clean, v_clean is distinct from btrim(p_body))
  returning id into v_id;
  if v_clean is distinct from btrim(p_body) then
    insert into public.contact_share_blocks (user_id, other_id, context, context_id)
    values (auth.uid(), case v_role when 'passenger' then q.driver_id else r.passenger_id end, 'quote', q.id);
  end if;
  if not exists (select 1 from public.notifications
                  where kind = 'quote_message' and read_at is null and data ->> 'quote_id' = q.id::text
                    and user_id = case v_role when 'passenger' then q.driver_id else r.passenger_id end) then
    insert into public.notifications (user_id, kind, data)
    values (case v_role when 'passenger' then q.driver_id else r.passenger_id end, 'quote_message',
            public.quote_notice_data(q.id, case v_role when 'passenger' then 'driver' else 'passenger' end)
              || jsonb_build_object('sender_name', (select display_name from public.profiles where id = auth.uid()),
                                    'preview', left(v_clean, 80)));
  end if;
  return v_id;
end $$;

create or replace function public.mark_quote_chat_read(p_quote uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.quotes q join public.quote_requests r on r.id = q.request_id
                  where q.id = p_quote and auth.uid() in (q.driver_id, r.passenger_id)) then
    raise exception 'Conversation not found';
  end if;
  update public.quote_messages set read_at = now() where quote_id = p_quote and sender_id <> auth.uid() and read_at is null;
  update public.notifications set read_at = now()
   where user_id = auth.uid() and kind = 'quote_message' and read_at is null and data ->> 'quote_id' = p_quote::text;
end $$;

-- ---------------------------------------------------------------------------
-- A driver who cancels a negotiated ride ends it
-- ---------------------------------------------------------------------------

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
  values (r.passenger_id, 'ride_driver_cancelled', r.id,
          public.ride_notice_data(r.id, 'passenger') || jsonb_build_object('negotiated', r.quote_id is not null));
  perform public.write_audit('ride.driver_cancelled', 'rides', r.id::text,
    jsonb_build_object('driver_id', uid, 'reason', nullif(btrim(p_reason), ''), 'negotiated', r.quote_id is not null));

  if r.quote_id is not null then
    -- The price was agreed with this driver only, so the ride ends; the passenger can ask again.
    update public.rides set status = 'cancelled_by_driver', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
     where id = r.id;
    return 'cancelled_by_driver';
  end if;
  update public.rides
     set status = 'searching', driver_id = null, vehicle_id = null, accepted_at = null, arrived_at = null,
         search_started_at = now(), search_expires_at = now() + interval '3 minutes'
   where id = r.id;
  return 'searching';
end $$;

-- ---------------------------------------------------------------------------
-- Shared rides: negotiating the price per seat
-- ---------------------------------------------------------------------------

alter table public.bookings add column offer_by text check (offer_by in ('passenger', 'driver'));

create table public.booking_offers (
  id                    uuid primary key default gen_random_uuid(),
  booking_id            uuid not null references public.bookings (id) on delete cascade,
  by_role               text not null check (by_role in ('driver', 'passenger')),
  price_per_seat_minor  bigint not null check (price_per_seat_minor > 0),
  created_at            timestamptz not null default now()
);
create index booking_offers_booking_idx on public.booking_offers (booking_id, created_at);
create trigger booking_offers_permanent before update or delete on public.booking_offers
  for each row when (pg_trigger_depth() = 0) execute function public.history_is_permanent();

-- The fair range for a seat on this booking: from the cost-sharing minimum for the passenger's own
-- part of the route, up to the maximum for the whole journey.
create or replace function public.seat_price_range(p_booking uuid)
returns table (min_minor bigint, max_minor bigint, currency char(3))
language sql stable security definer set search_path = public, extensions as $$
  select lo.min_minor, hi.max_minor, hi.currency
  from public.bookings b
  join public.journeys j on j.id = b.journey_id
  cross join lateral public.suggested_contribution(round(st_distance(b.pickup, b.dropoff))::int, j.country_code) lo
  cross join lateral public.suggested_contribution(j.distance_m, j.country_code) hi
  where b.id = p_booking
$$;

-- Either side proposes a different price per seat while the booking is a request. The passenger
-- answers the driver's price and the driver answers the passenger's, alternately.
create or replace function public.offer_seat_price(p_booking uuid, p_price_minor bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
  v_role text;
  rng record;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'Booking not found'; end if;
  select * into j from public.journeys where id = b.journey_id for update;
  v_role := case auth.uid() when b.passenger_id then 'passenger' when j.driver_id then 'driver' end;
  if v_role is null then raise exception 'Booking not found'; end if;
  perform public.expire_booking_requests(j.id);
  select * into b from public.bookings where id = p_booking for update;
  if b.status <> 'requested' then raise exception 'This request has already been answered or has expired'; end if;
  if b.offer_by = v_role then raise exception 'Wait for the other person to answer your last price'; end if;
  if (select count(*) from public.booking_offers where booking_id = b.id and by_role = v_role) >= public.max_offers_per_side() then
    raise exception 'You have made % offers on this booking', public.max_offers_per_side();
  end if;
  select * into rng from public.seat_price_range(b.id);
  if p_price_minor is null or p_price_minor not between rng.min_minor and rng.max_minor then
    raise exception 'The price per seat must be between KSh % and KSh % (cost sharing)', rng.min_minor / 100, rng.max_minor / 100;
  end if;
  if p_price_minor = b.price_per_seat_minor then raise exception 'That is the price already on the request'; end if;

  insert into public.booking_offers (booking_id, by_role, price_per_seat_minor) values (b.id, v_role, p_price_minor);
  update public.bookings
     set price_per_seat_minor = p_price_minor, total_minor = p_price_minor * seats, offer_by = v_role,
         terms = terms || jsonb_build_object('price_per_seat_minor', p_price_minor, 'negotiated', true)
   where id = b.id;
  insert into public.notifications (user_id, kind, booking_id, journey_id, data)
  values (case v_role when 'passenger' then j.driver_id else b.passenger_id end, 'seat_price_offered', b.id, j.id,
          jsonb_build_object('to', case v_role when 'passenger' then 'driver' else 'passenger' end,
            'price_minor', p_price_minor, 'currency', b.currency, 'origin', j.origin_name, 'destination', j.destination_name,
            'pickup', b.pickup_name, 'dropoff', b.dropoff_name,
            'passenger_name', (select display_name from public.profiles where id = b.passenger_id),
            'driver_name', (select display_name from public.profiles where id = j.driver_id)));
end $$;

-- The driver confirms at the current price, unless it is their own counter-offer waiting for the passenger.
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
    if b.offer_by = 'driver' then raise exception 'Waiting for the passenger to answer your price'; end if;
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

-- The passenger accepts the driver's counter-price: that is the link-up, so the fee is charged here.
create or replace function public.accept_seat_price(p_booking uuid, p_pay_both boolean default false)
returns public.booking_status language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null or b.passenger_id is distinct from auth.uid() then raise exception 'Booking not found'; end if;
  select * into j from public.journeys where id = b.journey_id for update;
  perform public.expire_booking_requests(j.id);
  select * into b from public.bookings where id = p_booking for update;
  if b.status = 'confirmed' then return 'confirmed'; end if;
  if b.status <> 'requested' then raise exception 'This request has already been answered or has expired'; end if;
  if b.offer_by is distinct from 'driver' then raise exception 'There is no price from the driver to accept'; end if;
  if j.status <> 'scheduled' or j.departs_at <= now() then raise exception 'This journey is no longer taking bookings'; end if;
  perform public.establish_connection('booking', b.id, 'ride_share', b.passenger_id, j.driver_id, auth.uid(),
    case when p_pay_both then 'customer_pays_both' else 'each' end::public.connection_payer, j.country_code);
  update public.journeys set seats_held = seats_held - b.seats, seats_booked = seats_booked + b.seats where id = j.id;
  update public.bookings set status = 'confirmed', responded_at = now() where id = b.id;
  return 'confirmed';
end $$;

create or replace function public.booking_price_history(p_booking uuid)
returns table (by_role text, price_per_seat_minor bigint, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select o.by_role, o.price_per_seat_minor, o.created_at
  from public.booking_offers o
  join public.bookings b on b.id = o.booking_id
  join public.journeys j on j.id = b.journey_id
  where o.booking_id = p_booking and auth.uid() in (b.passenger_id, j.driver_id)
  order by o.created_at
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

-- Whether the signed-in user is the passenger or the driver on a quote (bypasses row security on purpose).
create or replace function public.is_quote_party(p_quote uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.quotes q join public.quote_requests r on r.id = q.request_id
                  where q.id = p_quote and auth.uid() in (q.driver_id, r.passenger_id))
$$;

alter table public.driver_rates enable row level security;
alter table public.quote_requests enable row level security;
alter table public.quotes enable row level security;
alter table public.quote_offers enable row level security;
alter table public.quote_messages enable row level security;
alter table public.contact_share_blocks enable row level security;
alter table public.booking_offers enable row level security;

create policy "Drivers read their own rates" on public.driver_rates for select to authenticated
  using (driver_id = auth.uid() or public.is_admin());
create policy "Passengers read their own quote requests" on public.quote_requests for select to authenticated
  using (passenger_id = auth.uid() or public.is_admin());
create policy "Both sides read a quote" on public.quotes for select to authenticated
  using (driver_id = auth.uid() or public.is_admin()
         or exists (select 1 from public.quote_requests r where r.id = request_id and r.passenger_id = auth.uid()));
create policy "Both sides read the offers" on public.quote_offers for select to authenticated
  using (public.is_admin() or public.is_quote_party(quote_id));
create policy "Both sides read the chat" on public.quote_messages for select to authenticated
  using (public.is_admin() or public.is_quote_party(quote_id));
create policy "Admins read blocked number shares" on public.contact_share_blocks for select to authenticated
  using (public.is_admin());
create policy "Both sides read seat offers" on public.booking_offers for select to authenticated
  using (public.is_admin() or exists (select 1 from public.bookings b join public.journeys j on j.id = b.journey_id
                                       where b.id = booking_id and auth.uid() in (b.passenger_id, j.driver_id)));

grant select on public.driver_rates, public.quote_requests, public.quotes, public.quote_offers, public.quote_messages,
  public.contact_share_blocks, public.booking_offers to authenticated;

revoke execute on function
  public.rate_card(uuid, public.vehicle_class, char), public.price_from_rates(jsonb, int, int, boolean),
  public.set_my_rates(public.vehicle_class, bigint, bigint, bigint, bigint, int, text),
  public.expire_quote_requests(), public.hide_contact_numbers(text), public.messages_hide_numbers(),
  public.quote_notice_data(uuid, text), public.history_is_permanent(), public.max_offers_per_side(),
  public.request_quotes(public.vehicle_class, text, double precision, double precision, text, text, double precision, double precision, text),
  public.cancel_quote_request(uuid), public.decline_quote(uuid), public.quote_request_details(uuid),
  public.open_quote_requests(), public.send_quote(uuid, bigint, text), public.withdraw_quote(uuid),
  public.quote_party(uuid), public.counter_offer(uuid, bigint, text), public.accept_offer(uuid, boolean),
  public.quote_history(uuid), public.send_quote_message(uuid, text), public.mark_quote_chat_read(uuid),
  public.cancel_ride(uuid, text), public.seat_price_range(uuid), public.offer_seat_price(uuid, bigint),
  public.respond_to_booking(uuid, boolean, text, boolean), public.accept_seat_price(uuid, boolean),
  public.booking_price_history(uuid)
  from public, anon;

grant execute on function
  public.set_my_rates(public.vehicle_class, bigint, bigint, bigint, bigint, int, text),
  public.request_quotes(public.vehicle_class, text, double precision, double precision, text, text, double precision, double precision, text),
  public.cancel_quote_request(uuid), public.decline_quote(uuid), public.quote_request_details(uuid),
  public.open_quote_requests(), public.send_quote(uuid, bigint, text), public.withdraw_quote(uuid),
  public.counter_offer(uuid, bigint, text), public.accept_offer(uuid, boolean),
  public.quote_history(uuid), public.send_quote_message(uuid, text), public.mark_quote_chat_read(uuid),
  public.cancel_ride(uuid, text), public.seat_price_range(uuid), public.offer_seat_price(uuid, bigint),
  public.respond_to_booking(uuid, boolean, text, boolean), public.accept_seat_price(uuid, boolean),
  public.booking_price_history(uuid), public.max_offers_per_side(), public.is_quote_party(uuid)
  to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.quotes;
    alter publication supabase_realtime add table public.quote_requests;
    alter publication supabase_realtime add table public.quote_messages;
  end if;
end $$;
