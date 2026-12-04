-- Private ride sharing: vehicles, journeys, seat bookings and the matching engine.
--
-- The chain is the one every TransitX service will share: a vehicle offers capacity on a journey,
-- a passenger asks for seats, the driver accepts or declines, and an accepted request becomes a
-- confirmed booking that holds those seats.
--
-- Rules enforced here, so they hold even if the app is tampered with:
--   * Only drivers with approved, unexpired identity and share_private_journeys verification can
--     publish journeys, and their journeys disappear from search if that approval lapses.
--   * Seats can never be oversold: held plus booked seats stay within the total (a constraint),
--     and every change to them happens inside a function that locks the journey row first.
--   * A driver or vehicle cannot have two journeys whose times overlap (an exclusion constraint).
--   * Nothing is auto-assigned. A seat request holds seats until the driver answers or the request
--     expires; only the driver's acceptance confirms it.
--   * Retried requests carry an idempotency key, so a weak connection cannot book twice.
--   * Money is stored in minor units (cents) beside a currency code.
--   * A booking keeps a snapshot of the terms agreed when it was made.
--   * Passengers meet the car at a point on its route. The real detour by road is checked once a
--     routing provider is connected; until then distances are straight-line estimates.

create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------------
-- Configuration: suggested contributions and matching weights (editable by admins)
-- ---------------------------------------------------------------------------

create type public.transport_service as enum ('ride_share', 'public_transport', 'on_demand', 'cargo');

-- Cost-sharing contribution per seat, suggested from the journey distance. Starting values for
-- Kenya, based on fuel cost shared between a few passengers; to be tuned from the admin site.
create table public.pricing_rules (
  country_code     char(2) not null references public.countries (code),
  service          public.transport_service not null,
  currency         char(3) not null,
  per_km_min_minor int not null check (per_km_min_minor >= 0),
  per_km_max_minor int not null check (per_km_max_minor >= per_km_min_minor),
  min_fare_minor   int not null check (min_fare_minor >= 0),
  max_fare_minor   int not null check (max_fare_minor >= min_fare_minor),
  round_to_minor   int not null default 1 check (round_to_minor > 0),
  updated_at       timestamptz not null default now(),
  primary key (country_code, service)
);

insert into public.pricing_rules
  (country_code, service, currency, per_km_min_minor, per_km_max_minor, min_fare_minor, max_fare_minor, round_to_minor)
values ('KE', 'ride_share', 'KES', 300, 1000, 5000, 1000000, 1000);  -- KES 3 to 10 per km, at least KES 50

create trigger pricing_rules_touch before update on public.pricing_rules
  for each row execute function public.touch_updated_at();

-- Matching weights and search distances, versioned per country and service. Only the newest
-- active version is used; old versions stay so past rankings can be explained.
create table public.matching_configs (
  id                     uuid primary key default gen_random_uuid(),
  country_code           char(2) not null references public.countries (code),
  service                public.transport_service not null,
  version                int not null check (version > 0),
  active                 boolean not null default true,
  weights                jsonb not null,
  corridor_city_m        int not null check (corridor_city_m between 100 and 20000),
  corridor_intercity_m   int not null check (corridor_intercity_m between 100 and 50000),
  intercity_threshold_m  int not null check (intercity_threshold_m > 0),
  min_segment_m          int not null default 1000 check (min_segment_m >= 0),
  created_by             uuid references public.profiles (id),
  created_at             timestamptz not null default now(),
  unique (country_code, service, version),
  check (jsonb_typeof(weights) = 'object')
);

insert into public.matching_configs
  (country_code, service, version, weights, corridor_city_m, corridor_intercity_m, intercity_threshold_m)
values ('KE', 'ride_share', 1,
  '{"pickup": 0.25, "dropoff": 0.20, "time": 0.20, "price": 0.15, "reliability": 0.10, "confidence": 0.10}',
  2000, 5000, 50000);

-- ---------------------------------------------------------------------------
-- Vehicles
-- ---------------------------------------------------------------------------

create table public.vehicles (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  category    text not null check (category in ('saloon', 'hatchback', 'station_wagon', 'suv', 'van', 'pickup')),
  make        text not null check (char_length(btrim(make)) between 1 and 40),
  model       text not null check (char_length(btrim(model)) between 1 and 40),
  colour      text not null check (char_length(btrim(colour)) between 1 and 30),
  plate       text not null check (plate ~ '^[A-Z0-9]{3,10}$'),
  year        int check (year between 1980 and 2100),
  -- Passenger seats, not counting the driver. Private ride sharing is for cars, not matatus.
  seats       int not null check (seats between 1 and 7),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (owner_id, plate)
);

create index vehicles_owner_idx on public.vehicles (owner_id);

create trigger vehicles_touch before update on public.vehicles
  for each row execute function public.touch_updated_at();

-- Plates are stored in one form ("KDA 123A" and "kda123a" both become "KDA123A").
create or replace function public.vehicles_normalise() returns trigger
language plpgsql as $$
begin
  new.plate := upper(regexp_replace(coalesce(new.plate, ''), '[^A-Za-z0-9]', '', 'g'));
  new.make := btrim(new.make);
  new.model := btrim(new.model);
  new.colour := btrim(new.colour);
  if tg_op = 'UPDATE' and new.owner_id <> old.owner_id then
    raise exception 'A vehicle cannot be moved to another owner';
  end if;
  return new;
end $$;

create trigger vehicles_normalise before insert or update on public.vehicles
  for each row execute function public.vehicles_normalise();

-- ---------------------------------------------------------------------------
-- Journeys
-- ---------------------------------------------------------------------------

create type public.journey_status as enum ('scheduled', 'in_progress', 'completed', 'cancelled');
-- 'routed': the line came from a map routing service. 'straight_line': only the two end points
-- were known, so the route is an estimate and ranks lower.
create type public.route_source as enum ('routed', 'straight_line');

create table public.journeys (
  id                    uuid primary key default gen_random_uuid(),
  service               public.transport_service not null default 'ride_share',
  driver_id             uuid not null references public.profiles (id),
  vehicle_id            uuid not null references public.vehicles (id),
  country_code          char(2) not null references public.countries (code),
  origin_name           text not null check (char_length(btrim(origin_name)) between 1 and 120),
  origin                extensions.geography(Point, 4326) not null,
  destination_name      text not null check (char_length(btrim(destination_name)) between 1 and 120),
  destination           extensions.geography(Point, 4326) not null,
  route                 extensions.geography(LineString, 4326) not null,
  route_source          public.route_source not null,
  distance_m            int not null check (distance_m > 0),
  departs_at            timestamptz not null,
  arrives_at            timestamptz not null,
  seats_total           int not null check (seats_total between 1 and 7),
  seats_held            int not null default 0,
  seats_booked          int not null default 0,
  price_per_seat_minor  bigint not null check (price_per_seat_minor >= 0),
  currency              char(3) not null,
  notes                 text check (notes is null or char_length(notes) <= 500),
  status                public.journey_status not null default 'scheduled',
  cancelled_at          timestamptz,
  cancel_reason         text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (arrives_at > departs_at),
  check (arrives_at - departs_at <= interval '24 hours'),
  -- Capacity can never go negative or be oversold.
  check (seats_held >= 0 and seats_booked >= 0 and seats_held + seats_booked <= seats_total),
  -- One driver, and one vehicle, cannot be on two live journeys at once.
  constraint journeys_driver_no_overlap exclude using gist
    (driver_id with =, tstzrange(departs_at, arrives_at, '[)') with &&)
    where (status in ('scheduled', 'in_progress')),
  constraint journeys_vehicle_no_overlap exclude using gist
    (vehicle_id with =, tstzrange(departs_at, arrives_at, '[)') with &&)
    where (status in ('scheduled', 'in_progress'))
);

create index journeys_route_gix on public.journeys using gist (route) where status = 'scheduled';
create index journeys_departs_idx on public.journeys (departs_at) where status = 'scheduled';
create index journeys_driver_idx on public.journeys (driver_id, departs_at desc);

create trigger journeys_touch before update on public.journeys
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------

create type public.booking_status as enum (
  'requested',              -- seats held, waiting for the driver
  'confirmed',              -- driver accepted
  'declined',               -- driver declined
  'expired',                -- driver did not answer in time
  'cancelled_by_passenger',
  'cancelled_by_driver',
  'completed'
);

create table public.bookings (
  id                    uuid primary key default gen_random_uuid(),
  journey_id            uuid not null references public.journeys (id),
  passenger_id          uuid not null references public.profiles (id),
  seats                 int not null check (seats between 1 and 7),
  status                public.booking_status not null default 'requested',
  pickup_name           text not null check (char_length(btrim(pickup_name)) between 1 and 120),
  pickup                extensions.geography(Point, 4326) not null,
  dropoff_name          text not null check (char_length(btrim(dropoff_name)) between 1 and 120),
  dropoff               extensions.geography(Point, 4326) not null,
  pickup_eta            timestamptz not null,
  dropoff_eta           timestamptz not null,
  price_per_seat_minor  bigint not null check (price_per_seat_minor >= 0),
  total_minor           bigint not null check (total_minor >= 0),
  currency              char(3) not null,
  message               text check (message is null or char_length(message) <= 300),
  terms                 jsonb not null,           -- snapshot of what was agreed
  idempotency_key       text not null check (char_length(idempotency_key) between 8 and 100),
  respond_by            timestamptz not null,
  requested_at          timestamptz not null default now(),
  responded_at          timestamptz,
  cancelled_at          timestamptz,
  cancel_reason         text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  updated_at            timestamptz not null default now(),
  check (total_minor = price_per_seat_minor * seats),
  unique (passenger_id, idempotency_key)
);

-- One live booking per passenger per journey.
create unique index bookings_one_live
  on public.bookings (journey_id, passenger_id) where status in ('requested', 'confirmed');
create index bookings_passenger_idx on public.bookings (passenger_id, requested_at desc);
create index bookings_journey_idx on public.bookings (journey_id);
create index bookings_waiting_idx on public.bookings (respond_by) where status = 'requested';

create trigger bookings_touch before update on public.bookings
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Blocking and match records
-- ---------------------------------------------------------------------------

create table public.user_blocks (
  blocker_id  uuid not null references public.profiles (id) on delete cascade,
  blocked_id  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index user_blocks_blocked_idx on public.user_blocks (blocked_id);

-- Every search is recorded with its inputs and the score breakdown of what was shown, so any
-- ranking can be explained afterwards and the weights tuned from evidence.
create table public.match_runs (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid references public.profiles (id) on delete set null,
  service         public.transport_service not null,
  config_id       uuid references public.matching_configs (id),
  inputs          jsonb not null,
  result_count    int not null,
  results         jsonb not null,
  created_at      timestamptz not null default now()
);
create index match_runs_at_idx on public.match_runs (created_at desc);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.geo_point(p_lat double precision, p_lng double precision)
returns extensions.geography language plpgsql immutable set search_path = public, extensions as $$
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'That location is not valid';
  end if;
  return st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography;
end $$;

create or replace function public.is_blocked_between(p_a uuid, p_b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.user_blocks
     where (blocker_id = p_a and blocked_id = p_b) or (blocker_id = p_b and blocked_id = p_a))
$$;

-- Can this driver offer ride sharing right now? Checked when publishing, searching and booking.
create or replace function public.can_share_journeys(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'share_private_journeys')
$$;

-- Suggested contribution range for one seat over a distance.
create or replace function public.suggested_contribution(p_distance_m int, p_country char(2) default 'KE')
returns table (min_minor bigint, max_minor bigint, suggested_minor bigint, currency char(3))
language sql stable security definer set search_path = public as $$
  with r as (
    select *, greatest(p_distance_m, 0) / 1000.0 as km
      from public.pricing_rules where country_code = p_country and service = 'ride_share'
  ), b as (
    select r.*,
      least(r.max_fare_minor, greatest(r.min_fare_minor, r.per_km_min_minor * r.km)) as lo,
      least(r.max_fare_minor, greatest(r.min_fare_minor, r.per_km_max_minor * r.km)) as hi
    from r
  )
  select
    (floor(lo / round_to_minor) * round_to_minor)::bigint,
    (ceil(hi / round_to_minor) * round_to_minor)::bigint,
    (round(((lo + hi) / 2) / round_to_minor) * round_to_minor)::bigint,
    b.currency
  from b
$$;

create type public.journey_fit as (
  pickup_off_m   double precision,  -- straight-line distance from the pickup to the route
  dropoff_off_m  double precision,
  pickup_frac    double precision,  -- how far along the route (0 to 1) the meeting point is
  dropoff_frac   double precision,
  corridor_m     int,               -- how far from the route a pickup may be for this journey
  segment_m      double precision   -- distance travelled with the driver
);

-- How a passenger's pickup and drop-off sit against a journey's route.
create or replace function public.journey_fit(
  p_route extensions.geography, p_distance_m int, p_pickup extensions.geography, p_dropoff extensions.geography,
  p_config public.matching_configs)
returns public.journey_fit language sql immutable set search_path = public, extensions as $$
  select
    st_distance(p_route, p_pickup),
    st_distance(p_route, p_dropoff),
    st_linelocatepoint(p_route::geometry, p_pickup::geometry),
    st_linelocatepoint(p_route::geometry, p_dropoff::geometry),
    case when p_distance_m >= p_config.intercity_threshold_m then p_config.corridor_intercity_m
         else p_config.corridor_city_m end,
    (st_linelocatepoint(p_route::geometry, p_dropoff::geometry)
      - st_linelocatepoint(p_route::geometry, p_pickup::geometry)) * p_distance_m
$$;

create or replace function public.active_matching_config(p_country char(2), p_service public.transport_service)
returns public.matching_configs language sql stable security definer set search_path = public as $$
  select * from public.matching_configs
   where country_code = p_country and service = p_service and active
   order by version desc limit 1
$$;

-- Requests the driver did not answer in time give their seats back.
create or replace function public.expire_booking_requests(p_journey uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  b record;
  n int := 0;
begin
  for b in
    select id, journey_id, seats from public.bookings
     where status = 'requested' and respond_by <= now() and (p_journey is null or journey_id = p_journey)
     order by journey_id
     for update skip locked
  loop
    update public.journeys set seats_held = seats_held - b.seats where id = b.journey_id;
    update public.bookings set status = 'expired' where id = b.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Publishing and cancelling journeys (drivers)
-- ---------------------------------------------------------------------------

-- p_route is optional: an array of [longitude, latitude] pairs, for example through stops the driver
-- picked along the way. Without it the route is a straight line between the two ends. Either way the
-- route came from the app, so it is labelled an estimate; 'routed' is reserved for lines that the
-- server itself gets from a map routing service, once one is connected.
create or replace function public.publish_journey(
  p_vehicle uuid,
  p_origin_name text, p_origin_lat double precision, p_origin_lng double precision,
  p_destination_name text, p_destination_lat double precision, p_destination_lng double precision,
  p_departs_at timestamptz,
  p_seats int,
  p_price_per_seat_minor bigint,
  p_arrives_at timestamptz default null,
  p_route jsonb default null,
  p_notes text default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  v public.vehicles;
  prof public.profiles;
  v_origin geography := public.geo_point(p_origin_lat, p_origin_lng);
  v_dest geography := public.geo_point(p_destination_lat, p_destination_lng);
  v_route geography;
  v_source public.route_source;
  v_distance int;
  v_arrives timestamptz;
  price record;
  new_id uuid;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if not public.can_share_journeys(uid) then
    raise exception 'Finish identity and driver verification before offering rides';
  end if;
  select * into prof from public.profiles where id = uid;
  select * into v from public.vehicles where id = p_vehicle and owner_id = uid;
  if v.id is null or not v.active then raise exception 'Choose one of your active vehicles'; end if;
  if p_seats is null or p_seats < 1 or p_seats > v.seats then
    raise exception 'This vehicle has % passenger seats', v.seats;
  end if;
  if p_departs_at is null or p_departs_at < now() + interval '30 minutes' then
    raise exception 'Departure must be at least 30 minutes from now';
  end if;
  if p_departs_at > now() + interval '60 days' then
    raise exception 'Journeys can be offered up to 60 days ahead';
  end if;

  if p_route is not null then
    if jsonb_typeof(p_route) <> 'array' or jsonb_array_length(p_route) not between 2 and 5000 then
      raise exception 'The route is not valid';
    end if;
    select st_makeline(array_agg(public.geo_point((pt->>1)::float8, (pt->>0)::float8)::geometry order by ord))::geography
      into v_route
      from jsonb_array_elements(p_route) with ordinality as e(pt, ord);
    if st_distance(st_startpoint(v_route::geometry)::geography, v_origin) > 2000
       or st_distance(st_endpoint(v_route::geometry)::geography, v_dest) > 2000 then
      raise exception 'The route does not start and end at the places chosen';
    end if;
  else
    v_route := st_makeline(v_origin::geometry, v_dest::geometry)::geography;
  end if;
  v_source := 'straight_line';

  v_distance := round(st_length(v_route))::int;
  if v_distance < 1000 then raise exception 'The journey must be at least 1 km long'; end if;

  -- Without an arrival time, estimate one at 45 km/h average door to door.
  v_arrives := coalesce(p_arrives_at, p_departs_at + make_interval(secs => v_distance / 12.5));
  if v_arrives <= p_departs_at then raise exception 'Arrival must be after departure'; end if;

  select * into price from public.suggested_contribution(v_distance, prof.country_code);
  if not found then raise exception 'Ride sharing is not available in this country yet'; end if;
  if p_price_per_seat_minor is null or p_price_per_seat_minor not between price.min_minor and price.max_minor then
    raise exception 'Choose a contribution between % % and % % per seat',
      price.currency, price.min_minor / 100, price.currency, price.max_minor / 100;
  end if;

  begin
    insert into public.journeys (
      driver_id, vehicle_id, country_code, origin_name, origin, destination_name, destination,
      route, route_source, distance_m, departs_at, arrives_at, seats_total, price_per_seat_minor, currency, notes)
    values (
      uid, v.id, prof.country_code, btrim(p_origin_name), v_origin, btrim(p_destination_name), v_dest,
      v_route, v_source, v_distance, p_departs_at, v_arrives, p_seats, p_price_per_seat_minor, price.currency,
      nullif(btrim(p_notes), ''))
    returning id into new_id;
  exception when exclusion_violation then
    raise exception 'You already have a journey at that time, with you or this vehicle';
  end;

  insert into public.user_roles (user_id, role) values (uid, 'private_driver') on conflict do nothing;
  return new_id;
end $$;

create or replace function public.cancel_journey(p_journey uuid, p_reason text default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  j public.journeys;
  n int;
begin
  select * into j from public.journeys where id = p_journey for update;
  if j.id is null or j.driver_id is distinct from auth.uid() then raise exception 'Journey not found'; end if;
  if j.status <> 'scheduled' then raise exception 'Only a journey that has not started can be cancelled'; end if;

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
-- Search (the matching engine for ride sharing)
-- ---------------------------------------------------------------------------

create type public.journey_match as (
  journey_id            uuid,
  driver_name           text,
  driver_badge          text,
  vehicle               text,
  vehicle_category      text,
  origin_name           text,
  destination_name      text,
  departs_at            timestamptz,
  arrives_at            timestamptz,
  pickup_eta            timestamptz,
  dropoff_eta           timestamptz,
  seats_left            int,
  price_per_seat_minor  bigint,
  currency              char(3),
  pickup_distance_m     int,
  dropoff_distance_m    int,
  meet_lat              double precision,
  meet_lng              double precision,
  leave_lat             double precision,
  leave_lng             double precision,
  confidence            text,
  score                 numeric,
  score_breakdown       jsonb
);

-- Stage 1 finds journeys whose route passes near both ends (spatial index). Stage 2 removes
-- anything that breaks a hard rule. Stage 3 checks direction (pickup before drop-off along the
-- route). Stage 4 scores what remains with the country's weights. Hard rules run before scoring,
-- so an ineligible journey can never appear however good its route.
create or replace function public.rank_journeys(
  p_user uuid, p_config public.matching_configs,
  p_pickup extensions.geography, p_dropoff extensions.geography,
  p_earliest timestamptz, p_latest timestamptz, p_seats int, p_preferred timestamptz)
returns setof public.journey_match language sql stable security definer set search_path = public, extensions as $$
  with cand as (
    select j.*, fit.*
      from public.journeys j
      cross join lateral public.journey_fit(j.route, j.distance_m, p_pickup, p_dropoff, p_config) fit
     where j.status = 'scheduled'
       and j.service = 'ride_share'
       and j.country_code = p_config.country_code
       and j.departs_at > now()
       and j.departs_at < p_latest                 -- cannot pick up before it leaves
       and j.arrives_at > p_earliest
       and st_dwithin(j.route, p_pickup, greatest(p_config.corridor_city_m, p_config.corridor_intercity_m))
       and st_dwithin(j.route, p_dropoff, greatest(p_config.corridor_city_m, p_config.corridor_intercity_m))
  ), timed as (
    select c.*,
      c.departs_at + (c.arrives_at - c.departs_at) * c.pickup_frac as p_eta,
      c.departs_at + (c.arrives_at - c.departs_at) * c.dropoff_frac as d_eta,
      c.seats_total - c.seats_held - c.seats_booked as free,
      (select s.min_minor from public.suggested_contribution(c.distance_m, c.country_code) s) as pmin,
      (select s.max_minor from public.suggested_contribution(c.distance_m, c.country_code) s) as pmax
    from cand c
  ), eligible as (
    select t.* from timed t
     where t.pickup_off_m <= t.corridor_m
       and t.dropoff_off_m <= t.corridor_m
       and t.segment_m >= p_config.min_segment_m          -- pickup comes before drop-off
       and t.free >= p_seats
       and t.p_eta between p_earliest and p_latest
       and t.p_eta > now()
       and t.driver_id <> coalesce(p_user, '00000000-0000-0000-0000-000000000000'::uuid)
       and not public.is_blocked_between(t.driver_id, p_user)
       and public.can_share_journeys(t.driver_id)
       and not exists (select 1 from public.bookings b
                        where b.journey_id = t.id and b.passenger_id = p_user and b.status in ('requested', 'confirmed'))
  ), factors as (
    select e.*,
      1 - least(1, e.pickup_off_m / e.corridor_m) as f_pickup,
      1 - least(1, e.dropoff_off_m / e.corridor_m) as f_dropoff,
      1 - least(1, abs(extract(epoch from e.p_eta - p_preferred))
                   / greatest(1800, extract(epoch from p_latest - p_earliest) / 2)) as f_time,
      case when e.pmax > e.pmin then 1 - least(1, greatest(0, (e.price_per_seat_minor - e.pmin)::numeric / (e.pmax - e.pmin)))
           else 1 end as f_price,
      0.5 as f_reliability,                                 -- neutral until ratings exist
      case e.route_source when 'routed' then 0.7 else 0.4 end as f_confidence
    from eligible e
  ), w as (
    select coalesce((p_config.weights->>'pickup')::numeric, 0) wp,
           coalesce((p_config.weights->>'dropoff')::numeric, 0) wd,
           coalesce((p_config.weights->>'time')::numeric, 0) wt,
           coalesce((p_config.weights->>'price')::numeric, 0) wpr,
           coalesce((p_config.weights->>'reliability')::numeric, 0) wr,
           coalesce((p_config.weights->>'confidence')::numeric, 0) wc
  )
  select
    f.id,
    p.display_name,
    public.trust_badge(f.driver_id),
    v.colour || ' ' || v.make || ' ' || v.model,
    v.category,
    f.origin_name, f.destination_name, f.departs_at, f.arrives_at,
    f.p_eta, f.d_eta, f.free, f.price_per_seat_minor, f.currency,
    round(f.pickup_off_m)::int, round(f.dropoff_off_m)::int,
    st_y(st_lineinterpolatepoint(f.route::geometry, f.pickup_frac)),
    st_x(st_lineinterpolatepoint(f.route::geometry, f.pickup_frac)),
    st_y(st_lineinterpolatepoint(f.route::geometry, f.dropoff_frac)),
    st_x(st_lineinterpolatepoint(f.route::geometry, f.dropoff_frac)),
    case f.route_source when 'routed' then 'scheduled' else 'estimated' end,
    round((w.wp * f.f_pickup + w.wd * f.f_dropoff + w.wt * f.f_time + w.wpr * f.f_price
           + w.wr * f.f_reliability + w.wc * f.f_confidence)::numeric
          / nullif(w.wp + w.wd + w.wt + w.wpr + w.wr + w.wc, 0), 4),
    jsonb_build_object(
      'pickup', round(f.f_pickup::numeric, 3), 'dropoff', round(f.f_dropoff::numeric, 3),
      'time', round(f.f_time::numeric, 3), 'price', round(f.f_price::numeric, 3),
      'reliability', f.f_reliability, 'confidence', f.f_confidence,
      'corridor_m', f.corridor_m, 'config_version', p_config.version)
  from factors f
  cross join w
  join public.profiles p on p.id = f.driver_id
  join public.vehicles v on v.id = f.vehicle_id
  order by 22 desc, f.departs_at
  limit 50
$$;

create or replace function public.search_journeys(
  p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_earliest timestamptz, p_latest timestamptz,
  p_seats int default 1,
  p_preferred timestamptz default null)
returns setof public.journey_match language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  v_country char(2);
  cfg public.matching_configs;
  v_pickup geography := public.geo_point(p_pickup_lat, p_pickup_lng);
  v_dropoff geography := public.geo_point(p_dropoff_lat, p_dropoff_lng);
  v_rows public.journey_match[];
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if p_seats is null or p_seats not between 1 and 7 then raise exception 'Choose between 1 and 7 seats'; end if;
  if p_earliest is null or p_latest is null or p_latest <= p_earliest then
    raise exception 'Choose when you want to travel';
  end if;
  if p_latest - p_earliest > interval '7 days' then raise exception 'Search up to 7 days at a time'; end if;
  if st_distance(v_pickup, v_dropoff) < 1000 then raise exception 'Pickup and destination are too close together'; end if;

  select country_code into v_country from public.profiles where id = uid;
  cfg := public.active_matching_config(v_country, 'ride_share');
  if cfg.id is null then raise exception 'Ride sharing is not available in this country yet'; end if;

  select coalesce(array_agg(r), '{}') into v_rows
    from public.rank_journeys(uid, cfg, v_pickup, v_dropoff, greatest(p_earliest, now()), p_latest, p_seats,
                              coalesce(p_preferred, p_earliest + (p_latest - p_earliest) / 2)) r;

  insert into public.match_runs (user_id, service, config_id, inputs, result_count, results)
  values (uid, 'ride_share', cfg.id,
    jsonb_build_object('pickup', jsonb_build_array(round(p_pickup_lat::numeric, 3), round(p_pickup_lng::numeric, 3)),
                       'dropoff', jsonb_build_array(round(p_dropoff_lat::numeric, 3), round(p_dropoff_lng::numeric, 3)),
                       'earliest', p_earliest, 'latest', p_latest, 'seats', p_seats, 'preferred', p_preferred),
    coalesce(array_length(v_rows, 1), 0),
    coalesce((select jsonb_agg(jsonb_build_object('journey_id', r.journey_id, 'score', r.score, 'breakdown', r.score_breakdown))
                from unnest(v_rows[1:20]) r), '[]'::jsonb));

  return query select * from unnest(v_rows);
end $$;

-- ---------------------------------------------------------------------------
-- Seat requests and the driver's answer
-- ---------------------------------------------------------------------------

-- Locks the journey, re-checks every hard rule and holds the seats, all in one transaction.
create or replace function public.request_seats(
  p_journey uuid, p_seats int,
  p_pickup_name text, p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_name text, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_idempotency_key text,
  p_message text default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  j public.journeys;
  v public.vehicles;
  cfg public.matching_configs;
  fit public.journey_fit;
  existing public.bookings;
  v_pickup geography := public.geo_point(p_pickup_lat, p_pickup_lng);
  v_dropoff geography := public.geo_point(p_dropoff_lat, p_dropoff_lng);
  v_p_eta timestamptz;
  v_d_eta timestamptz;
  new_id uuid;
begin
  if uid is null then raise exception 'Sign in first'; end if;

  -- A retried request returns the booking already made.
  select * into existing from public.bookings where passenger_id = uid and idempotency_key = p_idempotency_key;
  if existing.id is not null then
    if existing.journey_id <> p_journey then raise exception 'This request key was already used'; end if;
    return existing.id;
  end if;

  select * into j from public.journeys where id = p_journey for update;
  if j.id is null then raise exception 'Journey not found'; end if;
  -- Two copies of the same request sent at once: the second waits for the lock, then finds the first.
  select * into existing from public.bookings where passenger_id = uid and idempotency_key = p_idempotency_key;
  if existing.id is not null then return existing.id; end if;
  perform public.expire_booking_requests(j.id);
  select * into j from public.journeys where id = p_journey;

  if j.status <> 'scheduled' or j.departs_at <= now() then raise exception 'This journey is no longer taking bookings'; end if;
  if j.driver_id = uid then raise exception 'You cannot book your own journey'; end if;
  if public.is_blocked_between(j.driver_id, uid) then raise exception 'This journey is not available to you'; end if;
  if not public.can_share_journeys(j.driver_id) then raise exception 'This journey is not available at the moment'; end if;
  if p_seats is null or p_seats < 1 then raise exception 'Choose at least one seat'; end if;
  if j.seats_total - j.seats_held - j.seats_booked < p_seats then
    raise exception 'Only % seats are left on this journey', j.seats_total - j.seats_held - j.seats_booked;
  end if;
  if exists (select 1 from public.bookings where journey_id = j.id and passenger_id = uid and status in ('requested', 'confirmed')) then
    raise exception 'You already have a booking on this journey';
  end if;

  cfg := public.active_matching_config(j.country_code, 'ride_share');
  fit := public.journey_fit(j.route, j.distance_m, v_pickup, v_dropoff, cfg);
  if fit.pickup_off_m > fit.corridor_m or fit.dropoff_off_m > fit.corridor_m then
    raise exception 'Your pickup or drop-off is too far from this journey''s route';
  end if;
  if fit.segment_m < cfg.min_segment_m then
    raise exception 'This journey does not go from your pickup to your destination';
  end if;
  v_p_eta := j.departs_at + (j.arrives_at - j.departs_at) * fit.pickup_frac;
  v_d_eta := j.departs_at + (j.arrives_at - j.departs_at) * fit.dropoff_frac;

  select * into v from public.vehicles where id = j.vehicle_id;

  insert into public.bookings (
    journey_id, passenger_id, seats, pickup_name, pickup, dropoff_name, dropoff, pickup_eta, dropoff_eta,
    price_per_seat_minor, total_minor, currency, message, terms, idempotency_key, respond_by)
  values (
    j.id, uid, p_seats, btrim(p_pickup_name), v_pickup, btrim(p_dropoff_name), v_dropoff, v_p_eta, v_d_eta,
    j.price_per_seat_minor, j.price_per_seat_minor * p_seats, j.currency, nullif(btrim(p_message), ''),
    jsonb_build_object(
      'service', 'ride_share',
      'origin', j.origin_name, 'destination', j.destination_name,
      'departs_at', j.departs_at, 'arrives_at', j.arrives_at,
      'price_per_seat_minor', j.price_per_seat_minor, 'currency', j.currency,
      'vehicle', jsonb_build_object('category', v.category, 'make', v.make, 'model', v.model, 'colour', v.colour),
      'payment', 'pay_driver_directly',
      'cancellation', 'free',
      'route_source', j.route_source,
      'pickup_distance_m', round(fit.pickup_off_m), 'dropoff_distance_m', round(fit.dropoff_off_m)),
    p_idempotency_key,
    -- The driver has up to 6 hours to answer, and never past departure.
    least(now() + interval '6 hours', j.departs_at))
  returning id into new_id;

  update public.journeys set seats_held = seats_held + p_seats where id = j.id;
  insert into public.user_roles (user_id, role) values (uid, 'passenger') on conflict do nothing;
  return new_id;
end $$;

create or replace function public.respond_to_booking(p_booking uuid, p_accept boolean, p_reason text default null)
returns public.booking_status language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null then raise exception 'Booking not found'; end if;
  select * into j from public.journeys where id = b.journey_id for update;
  if j.driver_id is distinct from auth.uid() then raise exception 'Booking not found'; end if;
  perform public.expire_booking_requests(j.id);
  select * into b from public.bookings where id = p_booking;
  if b.status <> 'requested' then raise exception 'This request has already been answered or has expired'; end if;

  if p_accept then
    if j.status <> 'scheduled' then raise exception 'This journey is no longer taking bookings'; end if;
    update public.journeys set seats_held = seats_held - b.seats, seats_booked = seats_booked + b.seats where id = j.id;
    update public.bookings set status = 'confirmed', responded_at = now() where id = b.id;
    return 'confirmed';
  end if;
  update public.journeys set seats_held = seats_held - b.seats where id = j.id;
  update public.bookings set status = 'declined', responded_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = b.id;
  return 'declined';
end $$;

-- Either side may cancel before the journey starts. Cancellation is free while customers pay
-- drivers directly; fee rules arrive with payments.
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
  end if;
  update public.bookings set status = v_status, cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = b.id;
  return v_status;
end $$;

-- ---------------------------------------------------------------------------
-- What each side may see about the other
-- ---------------------------------------------------------------------------

-- Journey details for anyone signed in. The plate and the driver's phone number are shown only to
-- passengers with a confirmed booking, so they can find the right car.
create or replace function public.journey_details(p_journey uuid)
returns table (
  journey_id uuid, status public.journey_status, driver_id uuid, driver_name text, driver_badge text,
  driver_phone text, vehicle text, vehicle_category text, plate text,
  origin_name text, destination_name text, departs_at timestamptz, arrives_at timestamptz,
  distance_m int, seats_total int, seats_left int, price_per_seat_minor bigint, currency char(3),
  notes text, confidence text, route_geojson jsonb, my_booking_id uuid, my_booking_status public.booking_status)
language sql stable security definer set search_path = public, extensions as $$
  with me as (
    select b.id, b.status from public.bookings b
     where b.journey_id = p_journey and b.passenger_id = auth.uid()
     order by b.requested_at desc limit 1
  )
  select j.id, j.status, j.driver_id, p.display_name, public.trust_badge(j.driver_id),
    case when j.driver_id = auth.uid() or me.status = 'confirmed' then p.phone end,
    v.colour || ' ' || v.make || ' ' || v.model, v.category,
    case when j.driver_id = auth.uid() or me.status = 'confirmed' then v.plate end,
    j.origin_name, j.destination_name, j.departs_at, j.arrives_at, j.distance_m, j.seats_total,
    j.seats_total - j.seats_held - j.seats_booked, j.price_per_seat_minor, j.currency, j.notes,
    case j.route_source when 'routed' then 'scheduled' else 'estimated' end,
    st_asgeojson(j.route, 5)::jsonb,
    me.id, me.status
  from public.journeys j
  join public.profiles p on p.id = j.driver_id
  join public.vehicles v on v.id = j.vehicle_id
  left join me on true
  where j.id = p_journey
    and auth.uid() is not null
    and (j.driver_id = auth.uid() or me.id is not null or public.is_admin()
         or (j.status = 'scheduled' and not public.is_blocked_between(j.driver_id, auth.uid())))
$$;

-- The driver's passenger list. Phone numbers appear once a booking is confirmed.
create or replace function public.journey_passengers(p_journey uuid)
returns table (
  booking_id uuid, status public.booking_status, passenger_id uuid, passenger_name text, passenger_badge text,
  passenger_phone text, seats int, pickup_name text, pickup_lat double precision, pickup_lng double precision,
  pickup_eta timestamptz, dropoff_name text, dropoff_eta timestamptz, message text,
  total_minor bigint, currency char(3), requested_at timestamptz, respond_by timestamptz)
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from public.journeys where id = p_journey and driver_id = auth.uid()) then
    raise exception 'Journey not found';
  end if;
  perform public.expire_booking_requests(p_journey);
  return query
  select b.id, b.status, b.passenger_id, p.display_name, public.trust_badge(b.passenger_id),
    case when b.status = 'confirmed' then p.phone end,
    b.seats, b.pickup_name, st_y(b.pickup::geometry), st_x(b.pickup::geometry), b.pickup_eta,
    b.dropoff_name, b.dropoff_eta, b.message, b.total_minor, b.currency, b.requested_at, b.respond_by
  from public.bookings b
  join public.profiles p on p.id = b.passenger_id
  where b.journey_id = p_journey
  order by (b.status = 'requested') desc, b.pickup_eta;
end $$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.pricing_rules enable row level security;
alter table public.matching_configs enable row level security;
alter table public.vehicles enable row level security;
alter table public.journeys enable row level security;
alter table public.bookings enable row level security;
alter table public.user_blocks enable row level security;
alter table public.match_runs enable row level security;

create policy "Anyone signed in reads pricing" on public.pricing_rules for select to authenticated using (true);
create policy "Admins manage pricing" on public.pricing_rules for all to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'))
  with check (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));

create policy "Admins read matching configs" on public.matching_configs for select to authenticated
  using (public.is_admin());
create policy "Admins manage matching configs" on public.matching_configs for all to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'))
  with check (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));

create policy "Owners manage their vehicles" on public.vehicles for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "Admins read vehicles" on public.vehicles for select to authenticated using (public.is_admin());

-- Journeys are written only through publish_journey and the booking functions. Others see them
-- through search_journeys and journey_details, which leave out private fields.
-- The two checks below look across journeys and bookings without going through each other's
-- policies (which would recurse).
create or replace function public.is_journey_driver(p_journey uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.journeys where id = p_journey and driver_id = auth.uid())
$$;
create or replace function public.has_booking_on(p_journey uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.bookings where journey_id = p_journey and passenger_id = auth.uid())
$$;

create policy "Drivers and their passengers read journeys" on public.journeys for select to authenticated
  using (driver_id = auth.uid() or public.has_booking_on(id) or public.is_admin());

create policy "Passengers and drivers read bookings" on public.bookings for select to authenticated
  using (passenger_id = auth.uid() or public.is_journey_driver(journey_id) or public.is_admin());

create policy "Users manage their blocks" on public.user_blocks for all to authenticated
  using (blocker_id = auth.uid()) with check (blocker_id = auth.uid());

create policy "Admins read match runs" on public.match_runs for select to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));

grant select on public.pricing_rules, public.matching_configs, public.journeys, public.bookings, public.match_runs to authenticated;
grant insert, update, delete on public.pricing_rules, public.matching_configs to authenticated;
grant select, insert, update on public.vehicles to authenticated;
grant select, insert, delete on public.user_blocks to authenticated;

-- Internal helpers are not callable from the app.
revoke execute on function
  public.rank_journeys(uuid, public.matching_configs, extensions.geography, extensions.geography, timestamptz, timestamptz, int, timestamptz),
  public.journey_fit(extensions.geography, int, extensions.geography, extensions.geography, public.matching_configs),
  public.active_matching_config(char, public.transport_service),
  public.expire_booking_requests(uuid),
  public.is_blocked_between(uuid, uuid),
  public.vehicles_normalise()
from public, anon, authenticated;
grant execute on function public.expire_booking_requests(uuid) to service_role;

grant execute on function
  public.geo_point(double precision, double precision),
  public.can_share_journeys(uuid),
  public.suggested_contribution(int, char),
  public.publish_journey(uuid, text, double precision, double precision, text, double precision, double precision,
                         timestamptz, int, bigint, timestamptz, jsonb, text),
  public.cancel_journey(uuid, text),
  public.search_journeys(double precision, double precision, double precision, double precision,
                         timestamptz, timestamptz, int, timestamptz),
  public.request_seats(uuid, int, text, double precision, double precision, text, double precision, double precision, text, text),
  public.respond_to_booking(uuid, boolean, text),
  public.cancel_booking(uuid, text),
  public.journey_details(uuid),
  public.journey_passengers(uuid),
  public.is_journey_driver(uuid),
  public.has_booking_on(uuid)
to authenticated;
revoke execute on function
  public.publish_journey(uuid, text, double precision, double precision, text, double precision, double precision,
                         timestamptz, int, bigint, timestamptz, jsonb, text),
  public.cancel_journey(uuid, text),
  public.search_journeys(double precision, double precision, double precision, double precision,
                         timestamptz, timestamptz, int, timestamptz),
  public.request_seats(uuid, int, text, double precision, double precision, text, double precision, double precision, text, text),
  public.respond_to_booking(uuid, boolean, text),
  public.cancel_booking(uuid, text),
  public.journey_details(uuid),
  public.journey_passengers(uuid)
from public, anon;
