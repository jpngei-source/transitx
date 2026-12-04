-- Cargo and freight (stage 4 of payments, and the cargo service from the plan).
--
-- A cargo owner describes a load (type, weight, size, loading help), where it is and where it goes,
-- and when it is ready. Up to 10 suitable transporters are told: first those who said they are already
-- heading that way with space (return loads), then the nearest by their base. Each transporter can
-- quote a price, suggested from their own rates (per km, per tonne, minimum, loading) and editable
-- before sending. Either side can counter; every offer is kept. When one side accepts the other's
-- latest offer, the price is locked, the Sojona fee is charged to both sides (both or neither, with
-- "pay both" if one side is short), and a cargo job starts: collected, then delivered.
--
-- Requests stay open for 24 hours (James, 2026-12-04). Chat before agreement hides phone numbers, as
-- for rides. Phone numbers and the plate are shown once the price is agreed. The fee is KSh 10 per side
-- (the 'cargo' fee), whatever the freight price.
--
-- Transporters need the "carry cargo for hire" checks (driving licence, logbook, commercial insurance).

-- ---------------------------------------------------------------------------
-- Vehicles that carry goods
-- ---------------------------------------------------------------------------

alter table public.vehicles drop constraint vehicles_category_check;
alter table public.vehicles add constraint vehicles_category_check check (category in (
  'saloon', 'hatchback', 'station_wagon', 'suv', 'van', 'pickup', 'motorbike', 'tuktuk',
  'light_truck', 'lorry', 'trailer'));
-- How much the vehicle can carry, in kilograms. Needed for cargo, optional otherwise.
alter table public.vehicles add column capacity_kg int check (capacity_kg is null or capacity_kg between 10 and 60000);

create or replace function public.is_goods_vehicle(p_category text) returns boolean
language sql immutable as $$ select p_category in ('light_truck', 'lorry', 'trailer') $$;

-- Trucks carry goods, not paying passengers: they can't go online for rides.
create or replace function public.driver_status_no_trucks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.online and exists (select 1 from public.vehicles where id = new.vehicle_id and public.is_goods_vehicle(category)) then
    raise exception 'Lorries and trucks can''t take passenger rides. Use Cargo instead';
  end if;
  return new;
end $$;
create trigger driver_status_no_trucks before insert or update on public.driver_status
  for each row execute function public.driver_status_no_trucks();

-- Nor can they be used for shared rides.
create or replace function public.journeys_no_trucks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.vehicles where id = new.vehicle_id and public.is_goods_vehicle(category)) then
    raise exception 'Lorries and trucks can''t be used for shared rides';
  end if;
  return new;
end $$;
create trigger journeys_no_trucks before insert on public.journeys
  for each row execute function public.journeys_no_trucks();

create or replace function public.can_carry_cargo(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'carry_cargo_for_hire')
$$;

-- ---------------------------------------------------------------------------
-- Transporter profile and rates
-- ---------------------------------------------------------------------------

create table public.cargo_profiles (
  provider_id            uuid primary key references public.profiles (id) on delete cascade,
  base_name              text not null check (char_length(btrim(base_name)) between 1 and 120),
  base                   extensions.geography(Point, 4326) not null,
  reach_km               int not null default 100 check (reach_km between 5 and 1000),
  currency               char(3) not null default 'KES',
  per_km_minor           bigint not null check (per_km_minor between 0 and 1000000),
  per_tonne_minor        bigint not null default 0 check (per_tonne_minor between 0 and 10000000),
  minimum_minor          bigint not null check (minimum_minor between 0 and 100000000),
  loading_minor          bigint not null default 0 check (loading_minor between 0 and 10000000),   -- loading and offloading
  waiting_per_hour_minor bigint not null default 0 check (waiting_per_hour_minor between 0 and 10000000),
  special_note           text check (special_note is null or char_length(special_note) <= 200),  -- e.g. fragile goods, cold
  active                 boolean not null default true,
  updated_at             timestamptz not null default now()
);
create index cargo_profiles_base_gix on public.cargo_profiles using gist (base) where active;
create trigger cargo_profiles_touch before update on public.cargo_profiles
  for each row execute function public.touch_updated_at();

create or replace function public.set_cargo_profile(
  p_base_name text, p_base_lat double precision, p_base_lng double precision, p_reach_km int,
  p_per_km_minor bigint, p_per_tonne_minor bigint, p_minimum_minor bigint, p_loading_minor bigint,
  p_waiting_per_hour_minor bigint, p_special_note text, p_active boolean default true)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.vehicles where owner_id = auth.uid() and active and capacity_kg is not null) then
    raise exception 'Add a vehicle with its carrying capacity first';
  end if;
  insert into public.cargo_profiles (provider_id, base_name, base, reach_km, per_km_minor, per_tonne_minor, minimum_minor,
                                     loading_minor, waiting_per_hour_minor, special_note, active)
  values (auth.uid(), btrim(p_base_name), public.geo_point(p_base_lat, p_base_lng), coalesce(p_reach_km, 100), p_per_km_minor,
          coalesce(p_per_tonne_minor, 0), p_minimum_minor, coalesce(p_loading_minor, 0), coalesce(p_waiting_per_hour_minor, 0),
          nullif(btrim(p_special_note), ''), coalesce(p_active, true))
  on conflict (provider_id) do update
    set base_name = excluded.base_name, base = excluded.base, reach_km = excluded.reach_km,
        per_km_minor = excluded.per_km_minor, per_tonne_minor = excluded.per_tonne_minor,
        minimum_minor = excluded.minimum_minor, loading_minor = excluded.loading_minor,
        waiting_per_hour_minor = excluded.waiting_per_hour_minor, special_note = excluded.special_note,
        active = excluded.active;
end $$;

-- The transporter's rates as a card, copied into each quote so later changes never alter it.
create or replace function public.cargo_rate_card(p_provider uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('per_km_minor', per_km_minor, 'per_tonne_minor', per_tonne_minor,
    'minimum_minor', minimum_minor, 'loading_minor', loading_minor, 'waiting_per_hour_minor', waiting_per_hour_minor,
    'special_note', special_note, 'currency', currency)
  from public.cargo_profiles where provider_id = p_provider
$$;

-- Suggested price: distance × per km + tonnes × per tonne (+ loading if asked), at least the minimum,
-- rounded to KSh 10. The parts are returned too, so the screen can show how it was worked out.
create or replace function public.cargo_price(p_card jsonb, p_road_m int, p_weight_kg int, p_loading boolean)
returns jsonb language sql immutable as $$
  with p as (
    select (p_card ->> 'per_km_minor')::bigint * p_road_m / 1000.0 as distance_part,
           (p_card ->> 'per_tonne_minor')::bigint * p_weight_kg / 1000.0 as weight_part,
           case when p_loading then (p_card ->> 'loading_minor')::bigint else 0 end as loading_part,
           (p_card ->> 'minimum_minor')::bigint as minimum
  )
  select jsonb_build_object(
    'distance_minor', round(distance_part)::bigint, 'weight_minor', round(weight_part)::bigint,
    'loading_minor', loading_part, 'minimum_minor', minimum,
    'total_minor', (round(greatest(distance_part + weight_part + loading_part, minimum) / 1000) * 1000)::bigint)
  from p
$$;

-- ---------------------------------------------------------------------------
-- Return loads: a transporter already heading somewhere with space
-- ---------------------------------------------------------------------------

create table public.cargo_return_trips (
  id            uuid primary key default gen_random_uuid(),
  provider_id   uuid not null references public.profiles (id) on delete cascade,
  vehicle_id    uuid not null references public.vehicles (id),
  from_name     text not null check (char_length(btrim(from_name)) between 1 and 120),
  from_point    extensions.geography(Point, 4326) not null,
  to_name       text not null check (char_length(btrim(to_name)) between 1 and 120),
  to_point      extensions.geography(Point, 4326) not null,
  leaves_on     date not null,
  space_kg      int not null check (space_kg between 10 and 60000),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);
create index cargo_return_trips_idx on public.cargo_return_trips (leaves_on) where active;

create or replace function public.post_return_trip(
  p_vehicle uuid, p_from_name text, p_from_lat double precision, p_from_lng double precision,
  p_to_name text, p_to_lat double precision, p_to_lng double precision, p_leaves_on date, p_space_kg int)
returns uuid language plpgsql security definer set search_path = public as $$
declare v public.vehicles; v_id uuid;
begin
  if not public.can_carry_cargo(auth.uid()) then raise exception 'Complete the checks for carrying cargo for hire first'; end if;
  select * into v from public.vehicles where id = p_vehicle and owner_id = auth.uid() and active;
  if v.id is null or v.capacity_kg is null then raise exception 'Choose one of your vehicles with its carrying capacity'; end if;
  if p_leaves_on is null or p_leaves_on < (now() at time zone 'Africa/Nairobi')::date
     or p_leaves_on > (now() at time zone 'Africa/Nairobi')::date + 30 then
    raise exception 'Choose a day from today to 30 days ahead';
  end if;
  if p_space_kg is null or p_space_kg < 10 or p_space_kg > v.capacity_kg then
    raise exception 'Space must be between 10 kg and the vehicle''s capacity (% kg)', v.capacity_kg;
  end if;
  if (select count(*) from public.cargo_return_trips where provider_id = auth.uid() and active
        and leaves_on >= (now() at time zone 'Africa/Nairobi')::date) >= 10 then
    raise exception 'You can list up to 10 upcoming trips';
  end if;
  insert into public.cargo_return_trips (provider_id, vehicle_id, from_name, from_point, to_name, to_point, leaves_on, space_kg)
  values (auth.uid(), v.id, btrim(p_from_name), public.geo_point(p_from_lat, p_from_lng), btrim(p_to_name),
          public.geo_point(p_to_lat, p_to_lng), p_leaves_on, p_space_kg)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.remove_return_trip(p_trip uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.cargo_return_trips set active = false where id = p_trip and provider_id = auth.uid();
  if not found then raise exception 'Trip not found'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- Requests, quotes, offers, chat and jobs
-- ---------------------------------------------------------------------------

create type public.cargo_type as enum (
  'general', 'household', 'building_materials', 'farm_produce', 'livestock', 'fragile', 'perishable', 'machinery', 'other');
create type public.cargo_job_status as enum ('agreed', 'collected', 'delivered', 'cancelled_by_owner', 'cancelled_by_provider');

create table public.cargo_requests (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references public.profiles (id),
  country_code     char(2) not null references public.countries (code) default 'KE',
  cargo_type       public.cargo_type not null,
  description      text not null check (char_length(btrim(description)) between 3 and 300),
  weight_kg        int not null check (weight_kg between 1 and 60000),
  length_cm        int check (length_cm is null or length_cm between 1 and 2000),
  width_cm         int check (width_cm is null or width_cm between 1 and 300),
  height_cm        int check (height_cm is null or height_cm between 1 and 500),
  needs_loading    boolean not null default false,
  pickup_name      text not null check (char_length(btrim(pickup_name)) between 1 and 120),
  pickup           extensions.geography(Point, 4326) not null,
  pickup_note      text check (pickup_note is null or char_length(pickup_note) <= 200),
  dropoff_name     text not null check (char_length(btrim(dropoff_name)) between 1 and 120),
  dropoff          extensions.geography(Point, 4326) not null,
  distance_m       int not null check (distance_m > 0),     -- estimated road distance
  ready_at         timestamptz not null,
  currency         char(3) not null default 'KES',
  status           public.quote_request_status not null default 'open',
  idempotency_key  text not null check (char_length(idempotency_key) between 8 and 100),
  expires_at       timestamptz not null,
  job_id           uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (owner_id, idempotency_key)
);
create index cargo_requests_owner_idx on public.cargo_requests (owner_id, created_at desc);
create index cargo_requests_open_gix on public.cargo_requests using gist (pickup) where status = 'open';
create trigger cargo_requests_touch before update on public.cargo_requests
  for each row execute function public.touch_updated_at();

create table public.cargo_quotes (
  id             uuid primary key default gen_random_uuid(),
  request_id     uuid not null references public.cargo_requests (id) on delete cascade,
  provider_id    uuid not null references public.profiles (id),
  vehicle_id     uuid not null references public.vehicles (id),
  status         public.quote_status not null default 'open',
  rate_snapshot  jsonb not null,
  amount_minor   bigint not null check (amount_minor > 0),
  last_offer_by  text not null check (last_offer_by in ('provider', 'owner')),
  offers         int not null default 1,
  return_trip_id uuid references public.cargo_return_trips (id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (request_id, provider_id)
);
create index cargo_quotes_provider_idx on public.cargo_quotes (provider_id, created_at desc);
create trigger cargo_quotes_touch before update on public.cargo_quotes
  for each row execute function public.touch_updated_at();

create table public.cargo_offers (
  id            uuid primary key default gen_random_uuid(),
  quote_id      uuid not null references public.cargo_quotes (id) on delete cascade,
  by_role       text not null check (by_role in ('provider', 'owner')),
  amount_minor  bigint not null check (amount_minor > 0),
  note          text check (note is null or char_length(note) <= 200),
  created_at    timestamptz not null default now()
);
create index cargo_offers_quote_idx on public.cargo_offers (quote_id, created_at);
create trigger cargo_offers_permanent before update or delete on public.cargo_offers
  for each row when (pg_trigger_depth() = 0) execute function public.history_is_permanent();

create table public.cargo_messages (
  id             uuid primary key default gen_random_uuid(),
  quote_id       uuid not null references public.cargo_quotes (id) on delete cascade,
  sender_id      uuid not null references public.profiles (id),
  body           text not null check (char_length(btrim(body)) between 1 and 1000),
  hidden_numbers boolean not null default false,
  read_at        timestamptz,
  created_at     timestamptz not null default now()
);
create index cargo_messages_quote_idx on public.cargo_messages (quote_id, created_at);
create trigger cargo_messages_read_only before update on public.cargo_messages
  for each row execute function public.only_read_at_changes();

create table public.cargo_jobs (
  id             uuid primary key default gen_random_uuid(),
  request_id     uuid not null unique references public.cargo_requests (id),
  quote_id       uuid not null unique references public.cargo_quotes (id),
  owner_id       uuid not null references public.profiles (id),
  provider_id    uuid not null references public.profiles (id),
  vehicle_id     uuid not null references public.vehicles (id),
  agreed_minor   bigint not null check (agreed_minor > 0),    -- locked: paid to the transporter directly
  currency       char(3) not null,
  status         public.cargo_job_status not null default 'agreed',
  agreed_at      timestamptz not null default now(),
  collected_at   timestamptz,
  delivered_at   timestamptz,
  cancelled_at   timestamptz,
  cancel_reason  text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  updated_at     timestamptz not null default now()
);
create index cargo_jobs_owner_idx on public.cargo_jobs (owner_id, agreed_at desc);
create index cargo_jobs_provider_idx on public.cargo_jobs (provider_id, agreed_at desc);
create trigger cargo_jobs_touch before update on public.cargo_jobs
  for each row execute function public.touch_updated_at();
alter table public.cargo_requests add constraint cargo_requests_job_fk foreign key (job_id) references public.cargo_jobs (id);

-- Ratings after delivery, in the same table as ride and shared-ride ratings.
alter table public.ratings add column cargo_job_id uuid references public.cargo_jobs (id) on delete cascade;
alter table public.ratings drop constraint ratings_one_subject;
alter table public.ratings add constraint ratings_one_subject check (num_nonnulls(booking_id, ride_id, cargo_job_id) = 1);
alter table public.ratings add constraint ratings_cargo_rater_key unique (cargo_job_id, rater_id);
alter table public.ratings drop constraint ratings_rater_role_check;
alter table public.ratings add constraint ratings_rater_role_check check (rater_role in ('passenger', 'driver', 'cargo_owner', 'transporter'));

-- Chat number hiding and the abuse checks cover cargo too.
alter table public.contact_share_blocks drop constraint contact_share_blocks_context_check;
alter table public.contact_share_blocks add constraint contact_share_blocks_context_check check (context in ('quote', 'booking', 'cargo'));

create or replace function public.expire_cargo_requests() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with gone as (
    update public.cargo_requests set status = 'expired' where status = 'open' and expires_at <= now() returning id
  )
  update public.cargo_quotes q set status = 'expired' from gone where q.request_id = gone.id and q.status = 'open';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.is_cargo_party(p_quote uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.cargo_quotes q join public.cargo_requests r on r.id = q.request_id
                  where q.id = p_quote and auth.uid() in (q.provider_id, r.owner_id))
$$;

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
  'seat_price_offered',
  'account_warning', 'account_restricted', 'account_case_closed', 'appeal_decided',
  'cargo_requested', 'cargo_quote_received', 'cargo_countered', 'cargo_agreed', 'cargo_message',
  'cargo_collected', 'cargo_delivered', 'cargo_cancelled'));

create or replace function public.cargo_notice_data(p_quote uuid, p_to text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'to', p_to, 'cargo_quote_id', q.id, 'cargo_request_id', r.id, 'cargo_job_id', r.job_id,
    'pickup', r.pickup_name, 'dropoff', r.dropoff_name, 'weight_kg', r.weight_kg, 'cargo_type', r.cargo_type,
    'amount_minor', q.amount_minor, 'currency', r.currency,
    'owner_name', o.display_name, 'provider_name', p.display_name)
  from public.cargo_quotes q
  join public.cargo_requests r on r.id = q.request_id
  join public.profiles o on o.id = r.owner_id
  join public.profiles p on p.id = q.provider_id
  where q.id = p_quote
$$;

-- ---------------------------------------------------------------------------
-- Cargo owner: request, compare, offer, accept
-- ---------------------------------------------------------------------------

create or replace function public.request_cargo(
  p_type public.cargo_type, p_description text, p_weight_kg int,
  p_length_cm int, p_width_cm int, p_height_cm int, p_needs_loading boolean,
  p_pickup_name text, p_pickup_lat double precision, p_pickup_lng double precision, p_pickup_note text,
  p_dropoff_name text, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_ready_at timestamptz, p_idempotency_key text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  v_pickup extensions.geography := public.geo_point(p_pickup_lat, p_pickup_lng);
  v_dropoff extensions.geography := public.geo_point(p_dropoff_lat, p_dropoff_lng);
  v_straight double precision;
  v_ready timestamptz := coalesce(p_ready_at, now());
  v_id uuid;
begin
  if uid is null then raise exception 'Sign in to send cargo'; end if;
  perform pg_advisory_xact_lock(hashtext('cargo_request:' || uid::text));
  select id into v_id from public.cargo_requests where owner_id = uid and idempotency_key = p_idempotency_key;
  if v_id is not null then return v_id; end if;

  perform public.expire_cargo_requests();
  if (select count(*) from public.cargo_requests where owner_id = uid and status = 'open') >= 5 then
    raise exception 'You have 5 cargo requests waiting for quotes. Agree on one or cancel one first';
  end if;
  if char_length(btrim(coalesce(p_description, ''))) < 3 then raise exception 'Say briefly what the cargo is'; end if;
  if p_weight_kg is null or p_weight_kg not between 1 and 60000 then raise exception 'Give the weight in kg, up to 60,000'; end if;
  v_straight := st_distance(v_pickup, v_dropoff);
  if v_straight < 200 then raise exception 'Pickup and delivery are too close together'; end if;
  if v_straight > 1500000 then raise exception 'Delivery is too far away'; end if;
  if v_ready < now() - interval '1 hour' or v_ready > now() + interval '30 days' then
    raise exception 'Choose when the cargo is ready, from now to 30 days ahead';
  end if;

  insert into public.cargo_requests (owner_id, cargo_type, description, weight_kg, length_cm, width_cm, height_cm,
                                     needs_loading, pickup_name, pickup, pickup_note, dropoff_name, dropoff, distance_m,
                                     ready_at, idempotency_key, expires_at)
  values (uid, p_type, btrim(p_description), p_weight_kg, p_length_cm, p_width_cm, p_height_cm, coalesce(p_needs_loading, false),
          btrim(p_pickup_name), v_pickup, nullif(btrim(p_pickup_note), ''), btrim(p_dropoff_name), v_dropoff,
          greatest(round(v_straight * 1.3), 1)::int, greatest(v_ready, now()), p_idempotency_key, now() + interval '24 hours')
  returning id into v_id;

  -- Tell up to 10 transporters: those already heading this way with space first, then the nearest.
  insert into public.notifications (user_id, kind, data)
  select c.provider_id, 'cargo_requested', jsonb_build_object('to', 'provider', 'cargo_request_id', v_id,
           'pickup', btrim(p_pickup_name), 'dropoff', btrim(p_dropoff_name), 'weight_kg', p_weight_kg,
           'cargo_type', p_type, 'on_the_way', c.on_the_way)
  from (
    select cp.provider_id,
      exists (select 1 from public.cargo_return_trips t
               where t.provider_id = cp.provider_id and t.active and t.space_kg >= p_weight_kg
                 and st_dwithin(t.from_point, v_pickup, 30000) and st_dwithin(t.to_point, v_dropoff, 30000)
                 and t.leaves_on between (v_ready at time zone 'Africa/Nairobi')::date - 1 and (v_ready at time zone 'Africa/Nairobi')::date + 1) as on_the_way,
      st_dwithin(cp.base, v_pickup, cp.reach_km * 1000) as in_reach,
      st_distance(cp.base, v_pickup) as away
    from public.cargo_profiles cp
    where cp.active and cp.provider_id <> uid
      and public.can_carry_cargo(cp.provider_id) and not public.is_blocked_between(uid, cp.provider_id)
      and exists (select 1 from public.vehicles v where v.owner_id = cp.provider_id and v.active and v.capacity_kg >= p_weight_kg)
  ) c
  where c.in_reach or c.on_the_way
  order by c.on_the_way desc, c.away
  limit 10;
  return v_id;
end $$;

create or replace function public.cancel_cargo_request(p_request uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.cargo_requests;
begin
  select * into r from public.cargo_requests where id = p_request for update;
  if r.id is null or r.owner_id is distinct from auth.uid() then raise exception 'Request not found'; end if;
  if r.status <> 'open' then return; end if;
  update public.cargo_requests set status = 'cancelled' where id = r.id;
  update public.cargo_quotes set status = 'lost' where request_id = r.id and status = 'open';
end $$;

create or replace function public.decline_cargo_quote(p_quote uuid) returns void
language plpgsql security definer set search_path = public as $$
declare q public.cargo_quotes; r public.cargo_requests;
begin
  select * into q from public.cargo_quotes where id = p_quote for update;
  select * into r from public.cargo_requests where id = q.request_id;
  if q.id is null or r.owner_id is distinct from auth.uid() then raise exception 'Quote not found'; end if;
  if q.status <> 'open' then return; end if;
  update public.cargo_quotes set status = 'declined' where id = q.id;
end $$;

-- The owner's requests, newest first, with how many quotes each has.
create or replace function public.my_cargo_requests()
returns table (request_id uuid, status public.quote_request_status, cargo_type public.cargo_type, description text,
               weight_kg int, pickup_name text, dropoff_name text, ready_at timestamptz, expires_at timestamptz,
               quotes int, lowest_minor bigint, job_id uuid, job_status public.cargo_job_status, agreed_minor bigint,
               currency char(3), created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  perform public.expire_cargo_requests();
  return query
    select r.id, r.status, r.cargo_type, r.description, r.weight_kg, r.pickup_name, r.dropoff_name, r.ready_at, r.expires_at,
      (select count(*)::int from public.cargo_quotes q where q.request_id = r.id and q.status = 'open'),
      (select min(q.amount_minor) from public.cargo_quotes q where q.request_id = r.id and q.status = 'open'),
      j.id, j.status, j.agreed_minor, r.currency, r.created_at
    from public.cargo_requests r
    left join public.cargo_jobs j on j.id = r.job_id
    where r.owner_id = auth.uid()
    order by r.created_at desc
    limit 50;
end $$;

-- One request with every open quote: transporter, rating, vehicle and capacity, how the price was worked out.
create or replace function public.cargo_request_details(p_request uuid)
returns table (request_id uuid, status public.quote_request_status, cargo_type public.cargo_type, description text,
               weight_kg int, length_cm int, width_cm int, height_cm int, needs_loading boolean,
               pickup_name text, pickup_note text, dropoff_name text, distance_m int, ready_at timestamptz,
               currency char(3), expires_at timestamptz, job_id uuid,
               quote_id uuid, quote_status public.quote_status, amount_minor bigint, last_offer_by text, my_offers_left int,
               provider_name text, provider_badge text, provider_rating numeric, provider_ratings int,
               vehicle text, vehicle_category text, capacity_kg int, per_km_minor bigint, per_tonne_minor bigint,
               suggested_minor bigint, special_note text, on_the_way boolean, unread_messages int)
language plpgsql security definer set search_path = public as $$
begin
  perform public.expire_cargo_requests();
  return query
    select r.id, r.status, r.cargo_type, r.description, r.weight_kg, r.length_cm, r.width_cm, r.height_cm, r.needs_loading,
      r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m, r.ready_at, r.currency, r.expires_at, r.job_id,
      q.id, q.status, q.amount_minor, q.last_offer_by,
      case when q.id is null then null else public.max_offers_per_side()
        - (select count(*)::int from public.cargo_offers o where o.quote_id = q.id and o.by_role = 'owner') end,
      p.display_name, public.trust_badge(p.id), ur.average, ur.ratings,
      concat_ws(' ', v.colour, v.make, v.model), v.category, v.capacity_kg,
      (q.rate_snapshot ->> 'per_km_minor')::bigint, (q.rate_snapshot ->> 'per_tonne_minor')::bigint,
      (q.rate_snapshot -> 'suggested' ->> 'total_minor')::bigint, q.rate_snapshot ->> 'special_note',
      q.return_trip_id is not null,
      (select count(*)::int from public.cargo_messages m where m.quote_id = q.id and m.sender_id <> auth.uid() and m.read_at is null)
    from public.cargo_requests r
    left join public.cargo_quotes q on q.request_id = r.id and q.status in ('open', 'agreed')
    left join public.profiles p on p.id = q.provider_id
    left join public.vehicles v on v.id = q.vehicle_id
    left join lateral public.user_rating(q.provider_id) ur on true
    where r.id = p_request and r.owner_id = auth.uid()
    order by q.amount_minor nulls last;
end $$;

-- ---------------------------------------------------------------------------
-- Transporter: see requests, quote
-- ---------------------------------------------------------------------------

create or replace function public.open_cargo_requests()
returns table (request_id uuid, cargo_type public.cargo_type, description text, weight_kg int,
               length_cm int, width_cm int, height_cm int, needs_loading boolean,
               pickup_name text, pickup_note text, dropoff_name text, distance_m int, ready_at timestamptz,
               currency char(3), pickup_distance_m int, owner_name text, owner_rating numeric, owner_ratings int,
               expires_at timestamptz, suggested jsonb, vehicle_id uuid, on_the_way boolean,
               my_quote_id uuid, amount_minor bigint, last_offer_by text, fee_minor bigint, owner_fee_ready boolean)
language plpgsql security definer set search_path = public, extensions as $$
declare cp public.cargo_profiles;
begin
  perform public.expire_cargo_requests();
  select * into cp from public.cargo_profiles where provider_id = auth.uid();
  if cp.provider_id is null or not cp.active or not public.can_carry_cargo(auth.uid()) then return; end if;
  return query
    select r.id, r.cargo_type, r.description, r.weight_kg, r.length_cm, r.width_cm, r.height_cm, r.needs_loading,
      r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m, r.ready_at, r.currency,
      round(st_distance(cp.base, r.pickup))::int, o.display_name, ur.average, ur.ratings, r.expires_at,
      public.cargo_price(public.cargo_rate_card(cp.provider_id), r.distance_m, r.weight_kg, r.needs_loading),
      fit.id, trip.id is not null,
      q.id, q.amount_minor, q.last_offer_by,
      public.connection_fee('cargo', r.country_code), public.fee_ready(r.owner_id, 'cargo')
    from public.cargo_requests r
    join public.profiles o on o.id = r.owner_id
    cross join lateral public.user_rating(r.owner_id) ur
    -- The smallest of the transporter's vehicles that can take the load.
    cross join lateral (select v.id from public.vehicles v where v.owner_id = cp.provider_id and v.active
                          and v.capacity_kg >= r.weight_kg order by v.capacity_kg limit 1) fit
    left join lateral (select t.id from public.cargo_return_trips t
                        where t.provider_id = cp.provider_id and t.active and t.space_kg >= r.weight_kg
                          and st_dwithin(t.from_point, r.pickup, 30000) and st_dwithin(t.to_point, r.dropoff, 30000)
                          and t.leaves_on between (r.ready_at at time zone 'Africa/Nairobi')::date - 1
                                              and (r.ready_at at time zone 'Africa/Nairobi')::date + 1
                        limit 1) trip on true
    left join public.cargo_quotes q on q.request_id = r.id and q.provider_id = cp.provider_id
    where r.status = 'open' and r.owner_id <> cp.provider_id
      and (st_dwithin(cp.base, r.pickup, cp.reach_km * 1000) or trip.id is not null)
      and not public.is_blocked_between(r.owner_id, cp.provider_id)
      and (q.id is null or q.status = 'open')
    order by (trip.id is not null) desc, st_distance(cp.base, r.pickup)
    limit 100;
end $$;

create or replace function public.send_cargo_quote(p_request uuid, p_vehicle uuid, p_amount_minor bigint, p_note text default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  cp public.cargo_profiles;
  r public.cargo_requests;
  v public.vehicles;
  v_trip uuid;
  v_id uuid;
begin
  perform public.expire_cargo_requests();
  if not public.can_carry_cargo(uid) then raise exception 'Complete the checks for carrying cargo for hire first'; end if;
  select * into cp from public.cargo_profiles where provider_id = uid;
  if cp.provider_id is null or not cp.active then raise exception 'Set your cargo rates and base first'; end if;
  select * into r from public.cargo_requests where id = p_request for update;
  if r.id is null or r.status <> 'open' then raise exception 'This request has ended'; end if;
  select * into v from public.vehicles where id = p_vehicle and owner_id = uid and active;
  if v.id is null then raise exception 'Choose one of your vehicles'; end if;
  if coalesce(v.capacity_kg, 0) < r.weight_kg then raise exception 'This vehicle can''t carry % kg', r.weight_kg; end if;
  select t.id into v_trip from public.cargo_return_trips t
   where t.provider_id = uid and t.active and t.space_kg >= r.weight_kg
     and st_dwithin(t.from_point, r.pickup, 30000) and st_dwithin(t.to_point, r.dropoff, 30000)
     and t.leaves_on between (r.ready_at at time zone 'Africa/Nairobi')::date - 1 and (r.ready_at at time zone 'Africa/Nairobi')::date + 1
   limit 1;
  if r.owner_id = uid or public.is_blocked_between(r.owner_id, uid)
     or (not st_dwithin(cp.base, r.pickup, cp.reach_km * 1000) and v_trip is null) then
    raise exception 'This request is not available to you';
  end if;
  if p_amount_minor is null or p_amount_minor < 1000 or p_amount_minor > 100000000 or p_amount_minor % 100 <> 0 then
    raise exception 'Quote a price in whole shillings, at least KSh 10';
  end if;
  if exists (select 1 from public.cargo_quotes where request_id = r.id and provider_id = uid) then
    raise exception 'You have already quoted. Change your price from the quote instead';
  end if;

  insert into public.cargo_quotes (request_id, provider_id, vehicle_id, rate_snapshot, amount_minor, last_offer_by, return_trip_id)
  values (r.id, uid, v.id, public.cargo_rate_card(uid)
            || jsonb_build_object('distance_m', r.distance_m, 'weight_kg', r.weight_kg, 'needs_loading', r.needs_loading,
                                  'suggested', public.cargo_price(public.cargo_rate_card(uid), r.distance_m, r.weight_kg, r.needs_loading)),
          p_amount_minor, 'provider', v_trip)
  returning id into v_id;
  insert into public.cargo_offers (quote_id, by_role, amount_minor, note) values (v_id, 'provider', p_amount_minor, nullif(btrim(p_note), ''));
  insert into public.notifications (user_id, kind, data) values (r.owner_id, 'cargo_quote_received', public.cargo_notice_data(v_id, 'owner'));
  return v_id;
end $$;

create or replace function public.withdraw_cargo_quote(p_quote uuid) returns void
language plpgsql security definer set search_path = public as $$
declare q public.cargo_quotes;
begin
  select * into q from public.cargo_quotes where id = p_quote for update;
  if q.id is null or q.provider_id is distinct from auth.uid() then raise exception 'Quote not found'; end if;
  if q.status <> 'open' then return; end if;
  update public.cargo_quotes set status = 'withdrawn' where id = q.id;
end $$;

-- ---------------------------------------------------------------------------
-- Either side: counter-offer, accept
-- ---------------------------------------------------------------------------

create or replace function public.cargo_party(p_quote uuid, out q public.cargo_quotes, out r public.cargo_requests, out role text)
language plpgsql security definer set search_path = public as $$
begin
  perform public.expire_cargo_requests();
  select * into q from public.cargo_quotes where id = p_quote;
  if q.id is null then raise exception 'Quote not found'; end if;
  select * into r from public.cargo_requests where id = q.request_id for update;
  select * into q from public.cargo_quotes where id = p_quote for update;
  role := case auth.uid() when r.owner_id then 'owner' when q.provider_id then 'provider' end;
  if role is null then raise exception 'Quote not found'; end if;
end $$;

create or replace function public.cargo_counter_offer(p_quote uuid, p_amount_minor bigint, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  q public.cargo_quotes;
  r public.cargo_requests;
  v_role text;
  v record;
begin
  select * into v from public.cargo_party(p_quote);
  q := v.q; r := v.r; v_role := v.role;
  if r.status <> 'open' or q.status <> 'open' then raise exception 'This quote has ended'; end if;
  if q.last_offer_by = v_role then raise exception 'Wait for the other person to answer your last offer'; end if;
  if p_amount_minor is null or p_amount_minor < 1000 or p_amount_minor > 100000000 or p_amount_minor % 100 <> 0 then
    raise exception 'Offer a price in whole shillings, at least KSh 10';
  end if;
  if p_amount_minor = q.amount_minor then raise exception 'That is the price already offered. Accept it instead'; end if;
  if (select count(*) from public.cargo_offers where quote_id = q.id and by_role = v_role) >= public.max_offers_per_side() then
    raise exception 'You have made % offers on this quote. Accept the last price or try another quote', public.max_offers_per_side();
  end if;
  insert into public.cargo_offers (quote_id, by_role, amount_minor, note) values (q.id, v_role, p_amount_minor, nullif(btrim(p_note), ''));
  update public.cargo_quotes set amount_minor = p_amount_minor, last_offer_by = v_role, offers = offers + 1 where id = q.id;
  -- Asking again gives the other side at least two hours to answer.
  update public.cargo_requests set expires_at = greatest(expires_at, now() + interval '2 hours') where id = r.id;
  insert into public.notifications (user_id, kind, data)
  values (case v_role when 'owner' then q.provider_id else r.owner_id end, 'cargo_countered',
          public.cargo_notice_data(q.id, case v_role when 'owner' then 'provider' else 'owner' end));
end $$;

-- Accepting the other side's latest offer locks the price, charges both fees (or neither) and starts the job.
-- A retry returns the same job.
create or replace function public.accept_cargo_offer(p_quote uuid, p_pay_both boolean default false) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  q public.cargo_quotes;
  r public.cargo_requests;
  v_role text;
  v record;
  v_job uuid;
begin
  select * into v from public.cargo_party(p_quote);
  q := v.q; r := v.r; v_role := v.role;
  if r.status = 'agreed' and q.status = 'agreed' then return r.job_id; end if;
  if r.status <> 'open' or q.status <> 'open' then raise exception 'This quote has ended'; end if;
  if q.last_offer_by = v_role then raise exception 'The other person has to accept your offer'; end if;
  if not public.can_carry_cargo(q.provider_id) then raise exception 'This transporter can''t take cargo at the moment'; end if;

  insert into public.cargo_jobs (request_id, quote_id, owner_id, provider_id, vehicle_id, agreed_minor, currency)
  values (r.id, q.id, r.owner_id, q.provider_id, q.vehicle_id, q.amount_minor, r.currency)
  returning id into v_job;

  -- Both fees, or neither: if a wallet is short this raises and everything above is undone.
  perform public.establish_connection('cargo', v_job, 'cargo', r.owner_id, q.provider_id, auth.uid(),
    case when not p_pay_both then 'each'
         when v_role = 'owner' then 'customer_pays_both' else 'provider_pays_both' end::public.connection_payer,
    r.country_code);

  update public.cargo_quotes set status = 'agreed' where id = q.id;
  update public.cargo_quotes set status = 'lost' where request_id = r.id and id <> q.id and status = 'open';
  update public.cargo_requests set status = 'agreed', job_id = v_job where id = r.id;
  if q.return_trip_id is not null then
    update public.cargo_return_trips set space_kg = greatest(space_kg - r.weight_kg, 10) where id = q.return_trip_id;
  end if;

  insert into public.notifications (user_id, kind, data)
  values (case v_role when 'owner' then q.provider_id else r.owner_id end, 'cargo_agreed',
          public.cargo_notice_data(q.id, case v_role when 'owner' then 'provider' else 'owner' end));
  return v_job;
end $$;

create or replace function public.cargo_offer_history(p_quote uuid)
returns table (by_role text, amount_minor bigint, note text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select o.by_role, o.amount_minor, o.note, o.created_at
  from public.cargo_offers o
  where o.quote_id = p_quote and (public.is_cargo_party(p_quote) or public.is_admin())
  order by o.created_at
$$;

-- ---------------------------------------------------------------------------
-- The job: details for both sides, collected, delivered, cancelled
-- ---------------------------------------------------------------------------

-- Phone numbers and the plate are shown only here, after the price is agreed and the fee charged.
create or replace function public.cargo_job_details(p_job uuid)
returns table (job_id uuid, status public.cargo_job_status, my_role text, agreed_minor bigint, currency char(3),
               cargo_type public.cargo_type, description text, weight_kg int, needs_loading boolean,
               pickup_name text, pickup_note text, dropoff_name text, distance_m int, ready_at timestamptz,
               agreed_at timestamptz, collected_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
               cancel_reason text, owner_name text, owner_phone text, provider_name text, provider_phone text,
               vehicle text, plate text, capacity_kg int, quote_id uuid, can_rate boolean)
language sql stable security definer set search_path = public as $$
  select j.id, j.status, case auth.uid() when j.owner_id then 'owner' else 'provider' end, j.agreed_minor, j.currency,
    r.cargo_type, r.description, r.weight_kg, r.needs_loading, r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m,
    r.ready_at, j.agreed_at, j.collected_at, j.delivered_at, j.cancelled_at, j.cancel_reason,
    o.display_name, o.phone, p.display_name, p.phone,
    concat_ws(' ', v.colour, v.make, v.model), v.plate, v.capacity_kg, j.quote_id,
    j.status = 'delivered' and not exists (select 1 from public.ratings x where x.cargo_job_id = j.id and x.rater_id = auth.uid())
  from public.cargo_jobs j
  join public.cargo_requests r on r.id = j.request_id
  join public.profiles o on o.id = j.owner_id
  join public.profiles p on p.id = j.provider_id
  join public.vehicles v on v.id = j.vehicle_id
  where j.id = p_job and auth.uid() in (j.owner_id, j.provider_id)
$$;

-- The transporter's jobs, current first.
create or replace function public.my_cargo_jobs()
returns table (job_id uuid, status public.cargo_job_status, my_role text, agreed_minor bigint, currency char(3),
               pickup_name text, dropoff_name text, weight_kg int, ready_at timestamptz, other_name text, agreed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select j.id, j.status, case auth.uid() when j.owner_id then 'owner' else 'provider' end, j.agreed_minor, j.currency,
    r.pickup_name, r.dropoff_name, r.weight_kg, r.ready_at,
    case auth.uid() when j.owner_id then p.display_name else o.display_name end, j.agreed_at
  from public.cargo_jobs j
  join public.cargo_requests r on r.id = j.request_id
  join public.profiles o on o.id = j.owner_id
  join public.profiles p on p.id = j.provider_id
  where auth.uid() in (j.owner_id, j.provider_id)
  order by (j.status in ('agreed', 'collected')) desc, j.agreed_at desc
  limit 50
$$;

create or replace function public.advance_cargo_job(p_job uuid, p_to public.cargo_job_status) returns void
language plpgsql security definer set search_path = public as $$
declare j public.cargo_jobs;
begin
  select * into j from public.cargo_jobs where id = p_job for update;
  if j.id is null or j.provider_id is distinct from auth.uid() then raise exception 'Job not found'; end if;
  if p_to = 'collected' and j.status = 'agreed' then
    update public.cargo_jobs set status = 'collected', collected_at = now() where id = j.id;
  elsif p_to = 'delivered' and j.status = 'collected' then
    update public.cargo_jobs set status = 'delivered', delivered_at = now() where id = j.id;
  elsif j.status = p_to then
    return;   -- a retry
  else
    raise exception 'This job can''t move to that step now';
  end if;
  insert into public.notifications (user_id, kind, data)
  values (j.owner_id, case p_to when 'collected' then 'cargo_collected' else 'cargo_delivered' end,
          public.cargo_notice_data(j.quote_id, 'owner'));
end $$;

-- Either side can cancel before the cargo is collected. The other side's fee comes back; the canceller's
-- does not (as for rides). The request does not reopen: the owner can ask again.
create or replace function public.cancel_cargo_job(p_job uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  j public.cargo_jobs;
  v_side text;
begin
  select * into j from public.cargo_jobs where id = p_job for update;
  if j.id is null or auth.uid() not in (j.owner_id, j.provider_id) then raise exception 'Job not found'; end if;
  if j.status in ('cancelled_by_owner', 'cancelled_by_provider') then return; end if;
  if j.status <> 'agreed' then raise exception 'The cargo has already been collected, so the job can''t be cancelled here'; end if;
  v_side := case auth.uid() when j.owner_id then 'customer' else 'provider' end;
  update public.cargo_jobs
     set status = case v_side when 'customer' then 'cancelled_by_owner' else 'cancelled_by_provider' end::public.cargo_job_status,
         cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = j.id;
  perform public.end_connection('cargo', j.id, v_side, p_reason);
  insert into public.notifications (user_id, kind, data)
  values (case v_side when 'customer' then j.provider_id else j.owner_id end, 'cargo_cancelled',
          public.cargo_notice_data(j.quote_id, case v_side when 'customer' then 'provider' else 'owner' end)
            || jsonb_build_object('reason', nullif(btrim(p_reason), '')));
end $$;

create or replace function public.rate_cargo_job(p_job uuid, p_stars int, p_comment text default null) returns void
language plpgsql security definer set search_path = public as $$
declare j public.cargo_jobs;
begin
  select * into j from public.cargo_jobs where id = p_job;
  if j.id is null or auth.uid() not in (j.owner_id, j.provider_id) then raise exception 'Job not found'; end if;
  if j.status <> 'delivered' then raise exception 'You can rate once the cargo is delivered'; end if;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Choose 1 to 5 stars'; end if;
  insert into public.ratings (cargo_job_id, rater_id, ratee_id, rater_role, stars, comment)
  values (j.id, auth.uid(), case auth.uid() when j.owner_id then j.provider_id else j.owner_id end,
          case auth.uid() when j.owner_id then 'cargo_owner' else 'transporter' end, p_stars, nullif(btrim(p_comment), ''))
  on conflict (cargo_job_id, rater_id) do nothing;
end $$;

-- ---------------------------------------------------------------------------
-- Chat on a cargo quote (numbers hidden until agreement)
-- ---------------------------------------------------------------------------

create or replace function public.send_cargo_message(p_quote uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  q public.cargo_quotes;
  r public.cargo_requests;
  v_role text;
  v record;
  v_clean text;
  v_other uuid;
  v_id uuid;
begin
  select * into v from public.cargo_party(p_quote);
  q := v.q; r := v.r; v_role := v.role;
  if q.status <> 'open' then raise exception 'This conversation has ended'; end if;
  if char_length(btrim(coalesce(p_body, ''))) not between 1 and 1000 then raise exception 'Write a message up to 1,000 characters'; end if;
  v_other := case v_role when 'owner' then q.provider_id else r.owner_id end;
  v_clean := public.hide_contact_numbers(btrim(p_body));
  insert into public.cargo_messages (quote_id, sender_id, body, hidden_numbers)
  values (q.id, auth.uid(), v_clean, v_clean is distinct from btrim(p_body))
  returning id into v_id;
  if v_clean is distinct from btrim(p_body) then
    insert into public.contact_share_blocks (user_id, other_id, context, context_id) values (auth.uid(), v_other, 'cargo', q.id);
  end if;
  if not exists (select 1 from public.notifications
                  where kind = 'cargo_message' and read_at is null and data ->> 'cargo_quote_id' = q.id::text and user_id = v_other) then
    insert into public.notifications (user_id, kind, data)
    values (v_other, 'cargo_message', public.cargo_notice_data(q.id, case v_role when 'owner' then 'provider' else 'owner' end)
              || jsonb_build_object('sender_name', (select display_name from public.profiles where id = auth.uid()),
                                    'preview', left(v_clean, 80)));
  end if;
  return v_id;
end $$;

create or replace function public.mark_cargo_chat_read(p_quote uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_cargo_party(p_quote) then raise exception 'Conversation not found'; end if;
  update public.cargo_messages set read_at = now() where quote_id = p_quote and sender_id <> auth.uid() and read_at is null;
  update public.notifications set read_at = now()
   where user_id = auth.uid() and kind = 'cargo_message' and read_at is null and data ->> 'cargo_quote_id' = p_quote::text;
end $$;

-- ---------------------------------------------------------------------------
-- Abuse checks and restrictions (stage 3) cover cargo
-- ---------------------------------------------------------------------------

create or replace function public.cargo_quotes_abuse_signal() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_owner uuid;
begin
  if old.status = 'open' and new.status in ('declined', 'withdrawn', 'lost', 'expired') and new.offers >= 2
     and not (new.status = 'lost' and exists (select 1 from public.cargo_quotes o where o.request_id = new.request_id and o.status = 'agreed')) then
    select owner_id into v_owner from public.cargo_requests where id = new.request_id;
    perform public.record_abuse_signal(v_owner, 'abandoned_negotiation', new.provider_id, 'cargo', new.id);
    perform public.record_abuse_signal(new.provider_id, 'abandoned_negotiation', v_owner, 'cargo', new.id);
  end if;
  return new;
end $$;
create trigger cargo_quotes_abuse_signal after update of status on public.cargo_quotes
  for each row execute function public.cargo_quotes_abuse_signal();

-- The restriction check reads the person's column by table.
create or replace function public.refuse_if_restricted() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  v_user := (to_jsonb(new) ->> case tg_table_name
    when 'quotes' then 'driver_id'
    when 'journeys' then 'driver_id'
    when 'cargo_requests' then 'owner_id'
    when 'cargo_quotes' then 'provider_id'
    when 'cargo_return_trips' then 'provider_id'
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
create trigger cargo_requests_refuse_if_restricted before insert on public.cargo_requests
  for each row execute function public.refuse_if_restricted();
create trigger cargo_quotes_refuse_if_restricted before insert on public.cargo_quotes
  for each row execute function public.refuse_if_restricted();
create trigger cargo_return_trips_refuse_if_restricted before insert on public.cargo_return_trips
  for each row execute function public.refuse_if_restricted();

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.cargo_profiles enable row level security;
alter table public.cargo_return_trips enable row level security;
alter table public.cargo_requests enable row level security;
alter table public.cargo_quotes enable row level security;
alter table public.cargo_offers enable row level security;
alter table public.cargo_messages enable row level security;
alter table public.cargo_jobs enable row level security;

create policy "Transporters read their own profile" on public.cargo_profiles for select to authenticated
  using (provider_id = auth.uid() or public.is_admin());
create policy "Transporters read their own trips" on public.cargo_return_trips for select to authenticated
  using (provider_id = auth.uid() or public.is_admin());
create policy "Owners read their own cargo requests" on public.cargo_requests for select to authenticated
  using (owner_id = auth.uid() or public.is_admin());
create policy "Both sides read a cargo quote" on public.cargo_quotes for select to authenticated
  using (public.is_admin() or public.is_cargo_party(id));
create policy "Both sides read cargo offers" on public.cargo_offers for select to authenticated
  using (public.is_admin() or public.is_cargo_party(quote_id));
create policy "Both sides read cargo chat" on public.cargo_messages for select to authenticated
  using (public.is_admin() or public.is_cargo_party(quote_id));
create policy "Both sides read a cargo job" on public.cargo_jobs for select to authenticated
  using (auth.uid() in (owner_id, provider_id) or public.is_admin());

grant select on public.cargo_profiles, public.cargo_return_trips, public.cargo_requests, public.cargo_quotes,
  public.cargo_offers, public.cargo_messages, public.cargo_jobs to authenticated;

revoke execute on function
  public.is_goods_vehicle(text), public.driver_status_no_trucks(), public.journeys_no_trucks(), public.can_carry_cargo(uuid),
  public.set_cargo_profile(text, double precision, double precision, int, bigint, bigint, bigint, bigint, bigint, text, boolean),
  public.cargo_rate_card(uuid), public.cargo_price(jsonb, int, int, boolean),
  public.post_return_trip(uuid, text, double precision, double precision, text, double precision, double precision, date, int),
  public.remove_return_trip(uuid), public.expire_cargo_requests(), public.is_cargo_party(uuid), public.cargo_notice_data(uuid, text),
  public.request_cargo(public.cargo_type, text, int, int, int, int, boolean, text, double precision, double precision, text,
                       text, double precision, double precision, timestamptz, text),
  public.cancel_cargo_request(uuid), public.decline_cargo_quote(uuid), public.my_cargo_requests(), public.cargo_request_details(uuid),
  public.open_cargo_requests(), public.send_cargo_quote(uuid, uuid, bigint, text), public.withdraw_cargo_quote(uuid),
  public.cargo_party(uuid), public.cargo_counter_offer(uuid, bigint, text), public.accept_cargo_offer(uuid, boolean),
  public.cargo_offer_history(uuid), public.cargo_job_details(uuid), public.my_cargo_jobs(),
  public.advance_cargo_job(uuid, public.cargo_job_status), public.cancel_cargo_job(uuid, text), public.rate_cargo_job(uuid, int, text),
  public.send_cargo_message(uuid, text), public.mark_cargo_chat_read(uuid), public.cargo_quotes_abuse_signal()
  from public, anon;

grant execute on function
  public.can_carry_cargo(uuid),
  public.set_cargo_profile(text, double precision, double precision, int, bigint, bigint, bigint, bigint, bigint, text, boolean),
  public.cargo_price(jsonb, int, int, boolean),
  public.post_return_trip(uuid, text, double precision, double precision, text, double precision, double precision, date, int),
  public.remove_return_trip(uuid), public.is_cargo_party(uuid),
  public.request_cargo(public.cargo_type, text, int, int, int, int, boolean, text, double precision, double precision, text,
                       text, double precision, double precision, timestamptz, text),
  public.cancel_cargo_request(uuid), public.decline_cargo_quote(uuid), public.my_cargo_requests(), public.cargo_request_details(uuid),
  public.open_cargo_requests(), public.send_cargo_quote(uuid, uuid, bigint, text), public.withdraw_cargo_quote(uuid),
  public.cargo_counter_offer(uuid, bigint, text), public.accept_cargo_offer(uuid, boolean),
  public.cargo_offer_history(uuid), public.cargo_job_details(uuid), public.my_cargo_jobs(),
  public.advance_cargo_job(uuid, public.cargo_job_status), public.cancel_cargo_job(uuid, text), public.rate_cargo_job(uuid, int, text),
  public.send_cargo_message(uuid, text), public.mark_cargo_chat_read(uuid)
  to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.cargo_quotes, public.cargo_messages, public.cargo_jobs;
  end if;
end $$;
