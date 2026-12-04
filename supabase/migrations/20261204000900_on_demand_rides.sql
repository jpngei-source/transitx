-- On-demand rides: request a car (taxi), motorbike (boda boda) or tuk-tuk now, like a ride-hailing app.
--
--   * Drivers verified for paying passengers (identity + drive_commercial_passengers) go online with
--     one of their vehicles and a location: where they are, or the area they are waiting in (so a
--     driver can stay at home and only leave when a request comes in). Online lasts 12 hours unless
--     they go offline sooner.
--   * A passenger asks for a vehicle type. The fare is fixed up front from the fare rules for that
--     type (base + distance + time, a minimum, and a night surcharge), and paid to the driver directly.
--   * The request is offered to available drivers of that type near the pickup. The search circle
--     starts small and widens every minute (at night few drivers are nearby), up to a maximum. The
--     first driver to accept gets the ride; nobody is assigned without accepting. After 3 minutes
--     with no taker the request ends as "no driver", and the passenger can try another type.
--   * Accepted -> arrived -> in progress -> completed, all by the driver. Phone numbers are shown to
--     both sides once a driver accepts. If the driver cancels before the trip starts, the request goes
--     back to searching for another driver.
--   * SOS and ratings work for rides as they do for shared journeys.

-- ---------------------------------------------------------------------------
-- Vehicle types
-- ---------------------------------------------------------------------------

alter table public.vehicles drop constraint vehicles_category_check;
alter table public.vehicles add constraint vehicles_category_check check (category in (
  'saloon', 'hatchback', 'station_wagon', 'suv', 'van', 'pickup', 'motorbike', 'tuktuk'));
-- A boda boda carries one passenger; a tuk-tuk at most three.
alter table public.vehicles add constraint vehicles_class_seats check (
  (category <> 'motorbike' or seats = 1) and (category <> 'tuktuk' or seats <= 3));

create type public.vehicle_class as enum ('car', 'motorbike', 'tuktuk');

create or replace function public.vehicle_class_of(p_category text) returns public.vehicle_class
language sql immutable as $$
  select case p_category when 'motorbike' then 'motorbike' when 'tuktuk' then 'tuktuk' else 'car' end::public.vehicle_class
$$;

-- ---------------------------------------------------------------------------
-- Fares and dispatch settings, per country and vehicle type (the owner can change them)
-- ---------------------------------------------------------------------------

create table public.fare_rules (
  country_code      char(2) not null references public.countries (code),
  vehicle_class     public.vehicle_class not null,
  currency          char(3) not null,
  base_minor        bigint not null check (base_minor >= 0),
  per_km_minor      bigint not null check (per_km_minor >= 0),
  per_minute_minor  bigint not null check (per_minute_minor >= 0),
  minimum_minor     bigint not null check (minimum_minor >= 0),
  night_percent     int not null default 0 check (night_percent between 0 and 100),  -- 22:00 to 05:00 local
  road_factor       numeric(3,2) not null default 1.30 check (road_factor between 1 and 2),  -- road vs straight line
  average_kmh       int not null check (average_kmh between 5 and 120),
  search_radius_m   int not null check (search_radius_m between 500 and 50000),
  max_radius_m      int not null check (max_radius_m between 500 and 50000),
  active            boolean not null default true,
  updated_at        timestamptz not null default now(),
  primary key (country_code, vehicle_class),
  check (max_radius_m >= search_radius_m)
);

-- Starting values for Nairobi, in cents. The owner should set real prices before launch.
insert into public.fare_rules (country_code, vehicle_class, currency, base_minor, per_km_minor, per_minute_minor,
                               minimum_minor, night_percent, average_kmh, search_radius_m, max_radius_m) values
  ('KE', 'car',       'KES', 10000, 4000, 400, 25000, 20, 22, 4000, 15000),
  ('KE', 'motorbike', 'KES',  5000, 2500, 200, 10000, 20, 28, 3000, 10000),
  ('KE', 'tuktuk',    'KES',  7000, 3000, 300, 15000, 20, 20, 3000, 10000);

create trigger fare_rules_touch before update on public.fare_rules
  for each row execute function public.touch_updated_at();

-- Owner and admins change fares through this, so every change is audited.
create or replace function public.set_fare_rule(
  p_country char(2), p_class public.vehicle_class, p_base_minor bigint, p_per_km_minor bigint,
  p_per_minute_minor bigint, p_minimum_minor bigint, p_night_percent int, p_active boolean)
returns void language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'), false) is false then
    raise exception 'Only the platform owner and administrators can change fares';
  end if;
  select to_jsonb(f) into before from public.fare_rules f where country_code = p_country and vehicle_class = p_class;
  if before is null then raise exception 'No fare rule for that country and vehicle type'; end if;
  update public.fare_rules
     set base_minor = p_base_minor, per_km_minor = p_per_km_minor, per_minute_minor = p_per_minute_minor,
         minimum_minor = p_minimum_minor, night_percent = p_night_percent, active = p_active
   where country_code = p_country and vehicle_class = p_class;
  perform public.write_audit('fares.changed', 'fare_rules', p_country || ':' || p_class::text, jsonb_build_object(
    'before', before - 'updated_at',
    'after', (select to_jsonb(f) - 'updated_at' from public.fare_rules f where country_code = p_country and vehicle_class = p_class)));
end $$;

create or replace function public.is_night(p_at timestamptz) returns boolean
language sql immutable as $$
  -- Kenya keeps East Africa Time (UTC+3) all year.
  select extract(hour from (p_at at time zone 'UTC') + interval '3 hours') >= 22
      or extract(hour from (p_at at time zone 'UTC') + interval '3 hours') < 5
$$;

-- The fixed fare for a trip, from the straight-line distance between pickup and drop-off.
create or replace function public.ride_fare(p_rule public.fare_rules, p_straight_m double precision, p_at timestamptz)
returns table (fare_minor bigint, road_distance_m int, duration_s int, night boolean)
language sql immutable as $$
  with t as (
    select greatest(p_straight_m * p_rule.road_factor, 0) as road_m,
           public.is_night(p_at) as at_night
  ), d as (
    select road_m, at_night, road_m / (p_rule.average_kmh / 3.6) as secs from t
  ), f as (
    select road_m, at_night, secs,
      greatest(p_rule.base_minor + p_rule.per_km_minor * road_m / 1000 + p_rule.per_minute_minor * secs / 60,
               p_rule.minimum_minor)
      * (100 + case when at_night then p_rule.night_percent else 0 end) / 100.0 as raw
    from d
  )
  -- Rounded to the nearest 10 shillings (1,000 cents), as fares are quoted in Kenya.
  select (round(raw / 1000) * 1000)::bigint, round(road_m)::int, round(secs)::int, at_night from f
$$;

-- ---------------------------------------------------------------------------
-- Drivers online
-- ---------------------------------------------------------------------------

create table public.driver_status (
  driver_id      uuid primary key references public.profiles (id) on delete cascade,
  vehicle_id     uuid not null references public.vehicles (id),
  vehicle_class  public.vehicle_class not null,
  country_code   char(2) not null references public.countries (code),
  online         boolean not null default false,
  location       extensions.geography(Point, 4326) not null,
  location_name  text check (location_name is null or char_length(location_name) <= 120),
  located_at     timestamptz not null default now(),
  online_until   timestamptz,
  current_ride   uuid,
  updated_at     timestamptz not null default now()
);
create index driver_status_location_gix on public.driver_status using gist (location) where online;

create trigger driver_status_touch before update on public.driver_status
  for each row execute function public.touch_updated_at();

create or replace function public.can_drive_on_demand(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'drive_commercial_passengers')
$$;

-- ---------------------------------------------------------------------------
-- Rides
-- ---------------------------------------------------------------------------

create type public.ride_status as enum (
  'searching',               -- offered to nearby drivers
  'accepted',                -- a driver is on the way to the pickup
  'arrived',                 -- the driver is at the pickup
  'in_progress',             -- passenger on board
  'completed',
  'cancelled_by_passenger',
  'no_driver'                -- nobody accepted in time
);

create table public.rides (
  id                 uuid primary key default gen_random_uuid(),
  passenger_id       uuid not null references public.profiles (id),
  vehicle_class      public.vehicle_class not null,
  country_code       char(2) not null references public.countries (code),
  pickup_name        text not null check (char_length(btrim(pickup_name)) between 1 and 120),
  pickup             extensions.geography(Point, 4326) not null,
  pickup_note        text check (pickup_note is null or char_length(pickup_note) <= 200),
  dropoff_name       text not null check (char_length(btrim(dropoff_name)) between 1 and 120),
  dropoff            extensions.geography(Point, 4326) not null,
  distance_m         int not null check (distance_m > 0),
  duration_s         int not null check (duration_s > 0),
  fare_minor         bigint not null check (fare_minor >= 0),
  currency           char(3) not null,
  night              boolean not null default false,
  status             public.ride_status not null default 'searching',
  idempotency_key    text not null check (char_length(idempotency_key) between 8 and 100),
  requested_at       timestamptz not null default now(),
  search_started_at  timestamptz not null default now(),   -- restarts if a driver cancels
  search_expires_at  timestamptz not null,
  driver_id          uuid references public.profiles (id),
  vehicle_id         uuid references public.vehicles (id),
  accepted_at        timestamptz,
  arrived_at         timestamptz,
  started_at         timestamptz,
  completed_at       timestamptz,
  cancelled_at       timestamptz,
  cancel_reason      text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  updated_at         timestamptz not null default now(),
  unique (passenger_id, idempotency_key),
  check ((status in ('searching', 'cancelled_by_passenger', 'no_driver')) or driver_id is not null)
);

create unique index rides_one_active_per_passenger on public.rides (passenger_id)
  where status in ('searching', 'accepted', 'arrived', 'in_progress');
create index rides_searching_gix on public.rides using gist (pickup) where status = 'searching';
create index rides_passenger_idx on public.rides (passenger_id, requested_at desc);
create index rides_driver_idx on public.rides (driver_id, requested_at desc);

create trigger rides_touch before update on public.rides
  for each row execute function public.touch_updated_at();

alter table public.driver_status
  add constraint driver_status_current_ride_fkey foreign key (current_ride) references public.rides (id) on delete set null;

-- Notices about rides.
alter table public.notifications add column ride_id uuid references public.rides (id) on delete cascade;
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_requested', 'booking_confirmed', 'booking_declined', 'booking_expired',
  'booking_cancelled_by_passenger', 'booking_cancelled_by_driver', 'new_message',
  'trip_started', 'trip_completed', 'sos_raised',
  'ride_requested', 'ride_accepted', 'ride_arrived', 'ride_completed', 'ride_cancelled_by_passenger',
  'ride_driver_cancelled'));

create or replace function public.ride_notice_data(p_ride uuid, p_to text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'to', p_to, 'vehicle_class', r.vehicle_class, 'pickup', r.pickup_name, 'dropoff', r.dropoff_name,
    'origin', r.pickup_name, 'destination', r.dropoff_name, 'fare_minor', r.fare_minor, 'currency', r.currency,
    'passenger_name', p.display_name, 'driver_name', d.display_name,
    'vehicle', case when v.id is not null then concat_ws(' ', v.colour, v.make, v.model) end, 'plate', v.plate)
  from public.rides r
  join public.profiles p on p.id = r.passenger_id
  left join public.profiles d on d.id = r.driver_id
  left join public.vehicles v on v.id = r.vehicle_id
  where r.id = p_ride
$$;

-- How far a request currently reaches: the starting circle, widened every minute it waits.
create or replace function public.ride_reach_m(p_rule public.fare_rules, p_search_started timestamptz)
returns int language sql stable as $$
  select least(p_rule.max_radius_m,
               p_rule.search_radius_m * (1 + floor(extract(epoch from now() - p_search_started) / 60)::int))
$$;

-- Requests nobody took end as "no driver". Run lazily whenever rides are read.
create or replace function public.expire_ride_searches() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.rides set status = 'no_driver'
   where status = 'searching' and search_expires_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Every vehicle type with its fixed fare for this trip, and how many drivers are free nearby.
create or replace function public.quote_ride(p_pickup_lat double precision, p_pickup_lng double precision,
                                             p_dropoff_lat double precision, p_dropoff_lng double precision)
returns table (vehicle_class public.vehicle_class, fare_minor bigint, currency char(3), distance_m int,
               duration_s int, night boolean, drivers_nearby int)
language sql stable security definer set search_path = public, extensions as $$
  select f.vehicle_class, q.fare_minor, f.currency, q.road_distance_m, q.duration_s, q.night,
    (select count(*)::int from public.driver_status s
      where s.vehicle_class = f.vehicle_class and s.online and s.online_until > now() and s.current_ride is null
        and s.driver_id <> auth.uid()
        and st_dwithin(s.location, public.geo_point(p_pickup_lat, p_pickup_lng), f.max_radius_m))
  from public.fare_rules f
  cross join lateral public.ride_fare(f, st_distance(public.geo_point(p_pickup_lat, p_pickup_lng),
                                                     public.geo_point(p_dropoff_lat, p_dropoff_lng)), now()) q
  where f.country_code = 'KE' and f.active and auth.uid() is not null
  order by array_position(array['motorbike', 'tuktuk', 'car']::public.vehicle_class[], f.vehicle_class)
$$;

-- ---------------------------------------------------------------------------
-- Driver actions
-- ---------------------------------------------------------------------------

create or replace function public.go_online(p_vehicle uuid, p_lat double precision, p_lng double precision,
                                            p_location_name text default null) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  v public.vehicles;
  until timestamptz := now() + interval '12 hours';
begin
  if not public.can_drive_on_demand(uid) then
    raise exception 'Complete the checks for carrying paying passengers before going online';
  end if;
  select * into v from public.vehicles where id = p_vehicle and owner_id = uid and active;
  if v.id is null then raise exception 'Vehicle not found'; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Location is not valid';
  end if;
  insert into public.driver_status (driver_id, vehicle_id, vehicle_class, country_code, online, location,
                                    location_name, located_at, online_until)
  values (uid, v.id, public.vehicle_class_of(v.category), 'KE', true, public.geo_point(p_lat, p_lng),
          nullif(btrim(p_location_name), ''), now(), until)
  on conflict (driver_id) do update
    set vehicle_id = excluded.vehicle_id, vehicle_class = excluded.vehicle_class, online = true,
        location = excluded.location, location_name = excluded.location_name, located_at = now(),
        online_until = until;
  return until;
end $$;

create or replace function public.update_driver_location(p_lat double precision, p_lng double precision,
                                                         p_location_name text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Location is not valid';
  end if;
  update public.driver_status
     set location = public.geo_point(p_lat, p_lng), location_name = nullif(btrim(p_location_name), ''), located_at = now()
   where driver_id = auth.uid();
end $$;

create or replace function public.go_offline() returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.driver_status set online = false, online_until = null where driver_id = auth.uid();
end $$;

-- The driver's own status, for the online screen.
create or replace function public.my_driver_status()
returns table (online boolean, online_until timestamptz, vehicle_id uuid, vehicle_class public.vehicle_class,
               location_name text, lat double precision, lng double precision, located_at timestamptz,
               current_ride uuid, can_drive boolean)
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(s.online and s.online_until > now(), false), s.online_until, s.vehicle_id, s.vehicle_class,
    s.location_name, st_y(s.location::geometry), st_x(s.location::geometry), s.located_at, s.current_ride,
    public.can_drive_on_demand(auth.uid())
  from (select auth.uid() as uid) me
  left join public.driver_status s on s.driver_id = me.uid
  where me.uid is not null
$$;

-- Requests an online, free driver can take: their vehicle type, within the request's current reach.
create or replace function public.open_ride_requests()
returns table (ride_id uuid, vehicle_class public.vehicle_class, pickup_name text, pickup_note text,
               dropoff_name text, distance_m int, duration_s int, fare_minor bigint, currency char(3), night boolean,
               pickup_distance_m int, passenger_name text, passenger_rating numeric, passenger_ratings int,
               requested_at timestamptz, search_expires_at timestamptz)
language plpgsql security definer set search_path = public, extensions as $$
declare s public.driver_status;
begin
  perform public.expire_ride_searches();
  select * into s from public.driver_status where driver_id = auth.uid();
  if s.driver_id is null or not s.online or s.online_until <= now() or s.current_ride is not null then return; end if;
  return query
    select r.id, r.vehicle_class, r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m, r.duration_s,
      r.fare_minor, r.currency, r.night, round(st_distance(s.location, r.pickup))::int,
      p.display_name, ur.average, ur.ratings, r.requested_at, r.search_expires_at
    from public.rides r
    join public.fare_rules f on f.country_code = r.country_code and f.vehicle_class = r.vehicle_class
    join public.profiles p on p.id = r.passenger_id
    cross join lateral public.user_rating(r.passenger_id) ur
    where r.status = 'searching' and r.vehicle_class = s.vehicle_class and r.passenger_id <> s.driver_id
      and st_dwithin(s.location, r.pickup, public.ride_reach_m(f, r.search_started_at))
      and not public.is_blocked_between(r.passenger_id, s.driver_id)
    order by st_distance(s.location, r.pickup);
end $$;

create or replace function public.accept_ride(p_ride uuid) returns void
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

  update public.rides set status = 'accepted', driver_id = uid, vehicle_id = s.vehicle_id, accepted_at = now()
   where id = r.id;
  update public.driver_status set current_ride = r.id where driver_id = uid;
  insert into public.notifications (user_id, kind, ride_id, data)
  values (r.passenger_id, 'ride_accepted', r.id, public.ride_notice_data(r.id, 'passenger'));
end $$;

-- The driver moves a ride along: arrived at the pickup, passenger on board, trip finished.
create or replace function public.advance_ride(p_ride uuid, p_to public.ride_status) returns void
language plpgsql security definer set search_path = public as $$
declare r public.rides;
begin
  select * into r from public.rides where id = p_ride for update;
  if r.id is null or r.driver_id is distinct from auth.uid() then raise exception 'Ride not found'; end if;
  if p_to = 'arrived' and r.status = 'accepted' then
    update public.rides set status = 'arrived', arrived_at = now() where id = r.id;
    insert into public.notifications (user_id, kind, ride_id, data)
    values (r.passenger_id, 'ride_arrived', r.id, public.ride_notice_data(r.id, 'passenger'));
  elsif p_to = 'in_progress' and r.status in ('accepted', 'arrived') then
    update public.rides set status = 'in_progress', started_at = now(), arrived_at = coalesce(arrived_at, now()) where id = r.id;
  elsif p_to = 'completed' and r.status = 'in_progress' then
    update public.rides set status = 'completed', completed_at = now() where id = r.id;
    update public.driver_status set current_ride = null where driver_id = r.driver_id and current_ride = r.id;
    insert into public.notifications (user_id, kind, ride_id, data)
    values (r.passenger_id, 'ride_completed', r.id, public.ride_notice_data(r.id, 'passenger'));
  else
    raise exception 'The ride cannot move from % to %', r.status, p_to;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Passenger actions
-- ---------------------------------------------------------------------------

create or replace function public.request_ride(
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
  if uid is null then raise exception 'Sign in to request a ride'; end if;
  perform pg_advisory_xact_lock(hashtext('ride_request:' || uid::text));

  select id into v_id from public.rides where passenger_id = uid and idempotency_key = p_idempotency_key;
  if v_id is not null then return v_id; end if;

  perform public.expire_ride_searches();
  if exists (select 1 from public.rides where passenger_id = uid
               and status in ('searching', 'accepted', 'arrived', 'in_progress')) then
    raise exception 'You already have a ride in progress';
  end if;

  select * into f from public.fare_rules where country_code = 'KE' and vehicle_class = p_class and active;
  if f.vehicle_class is null then raise exception 'This vehicle type is not available'; end if;
  v_straight := st_distance(v_pickup, v_dropoff);
  if v_straight < 300 then raise exception 'Pickup and drop-off are too close together'; end if;
  if v_straight > 150000 then raise exception 'For trips over 150 km, offer or find a shared journey instead'; end if;
  select * into q from public.ride_fare(f, v_straight, now());

  insert into public.rides (passenger_id, vehicle_class, country_code, pickup_name, pickup, pickup_note,
                            dropoff_name, dropoff, distance_m, duration_s, fare_minor, currency, night,
                            idempotency_key, search_expires_at)
  values (uid, p_class, 'KE', btrim(p_pickup_name), v_pickup, nullif(btrim(p_pickup_note), ''),
          btrim(p_dropoff_name), v_dropoff, q.road_distance_m, greatest(q.duration_s, 60), q.fare_minor, f.currency,
          q.night, p_idempotency_key, now() + interval '3 minutes')
  returning id into v_id;

  -- Tell the nearest free drivers of that type (their phones ring once push is connected; the app
  -- also shows open requests live while it is open).
  insert into public.notifications (user_id, kind, ride_id, data)
  select s.driver_id, 'ride_requested', v_id, public.ride_notice_data(v_id, 'driver')
    from public.driver_status s
   where s.vehicle_class = p_class and s.online and s.online_until > now() and s.current_ride is null
     and s.driver_id <> uid and st_dwithin(s.location, v_pickup, f.max_radius_m)
     and not public.is_blocked_between(uid, s.driver_id)
   order by st_distance(s.location, v_pickup)
   limit 10;
  return v_id;
end $$;

-- Cancelling: a passenger ends the ride; a driver hands it back to be offered to others.
create or replace function public.cancel_ride(p_ride uuid, p_reason text default null) returns public.ride_status
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.rides;
begin
  select * into r from public.rides where id = p_ride for update;
  if r.id is null or uid not in (r.passenger_id, coalesce(r.driver_id, r.passenger_id)) then raise exception 'Ride not found'; end if;

  if uid = r.passenger_id then
    if r.status not in ('searching', 'accepted', 'arrived') then raise exception 'This ride can no longer be cancelled'; end if;
    update public.rides set status = 'cancelled_by_passenger', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
     where id = r.id;
    if r.driver_id is not null then
      update public.driver_status set current_ride = null where driver_id = r.driver_id and current_ride = r.id;
      insert into public.notifications (user_id, kind, ride_id, data)
      values (r.driver_id, 'ride_cancelled_by_passenger', r.id,
              public.ride_notice_data(r.id, 'driver') || jsonb_build_object('reason', nullif(btrim(p_reason), '')));
    end if;
    return 'cancelled_by_passenger';
  end if;

  if r.status not in ('accepted', 'arrived') then raise exception 'This ride can no longer be cancelled'; end if;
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

-- One ride as either side sees it. Phone numbers and the plate appear once a driver has accepted;
-- the driver's position is shown to the passenger until pickup.
create or replace function public.ride_details(p_ride uuid)
returns table (ride_id uuid, status public.ride_status, my_role text, vehicle_class public.vehicle_class,
               pickup_name text, pickup_note text, dropoff_name text, distance_m int, duration_s int,
               fare_minor bigint, currency char(3), night boolean, requested_at timestamptz,
               search_expires_at timestamptz, accepted_at timestamptz, arrived_at timestamptz,
               started_at timestamptz, completed_at timestamptz,
               passenger_name text, passenger_phone text, driver_id uuid, driver_name text, driver_badge text,
               driver_phone text, vehicle text, plate text, driver_lat double precision, driver_lng double precision,
               driver_located_at timestamptz, driver_distance_m int,
               pickup_lat double precision, pickup_lng double precision,
               dropoff_lat double precision, dropoff_lng double precision)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.expire_ride_searches();
  return query
    select r.id, r.status, case when r.passenger_id = auth.uid() then 'passenger' else 'driver' end,
      r.vehicle_class, r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m, r.duration_s, r.fare_minor,
      r.currency, r.night, r.requested_at, r.search_expires_at, r.accepted_at, r.arrived_at, r.started_at,
      r.completed_at, p.display_name,
      case when r.driver_id = auth.uid() and r.status in ('accepted', 'arrived', 'in_progress') then p.phone end,
      r.driver_id, d.display_name, case when d.id is not null then public.trust_badge(d.id) end,
      case when r.passenger_id = auth.uid() and r.status in ('accepted', 'arrived', 'in_progress') then d.phone end,
      case when v.id is not null then concat_ws(' ', v.colour, v.make, v.model) end,
      case when r.status in ('accepted', 'arrived', 'in_progress', 'completed') then v.plate end,
      case when r.status in ('accepted', 'arrived') then st_y(s.location::geometry) end,
      case when r.status in ('accepted', 'arrived') then st_x(s.location::geometry) end,
      case when r.status in ('accepted', 'arrived') then s.located_at end,
      case when r.status in ('accepted', 'arrived') then round(st_distance(s.location, r.pickup))::int end,
      st_y(r.pickup::geometry), st_x(r.pickup::geometry), st_y(r.dropoff::geometry), st_x(r.dropoff::geometry)
    from public.rides r
    join public.profiles p on p.id = r.passenger_id
    left join public.profiles d on d.id = r.driver_id
    left join public.vehicles v on v.id = r.vehicle_id
    left join public.driver_status s on s.driver_id = r.driver_id
    where r.id = p_ride and (auth.uid() in (r.passenger_id, r.driver_id) or public.is_admin());
end $$;

-- ---------------------------------------------------------------------------
-- Safety and ratings for rides
-- ---------------------------------------------------------------------------

alter table public.sos_alerts add column ride_id uuid references public.rides (id) on delete set null;

create or replace function public.raise_ride_sos(p_ride uuid, p_lat double precision default null,
                                                 p_lng double precision default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.rides;
  who public.profiles;
  v_id uuid;
begin
  if uid is null then raise exception 'Sign in to send an alert'; end if;
  if (p_lat is null) <> (p_lng is null) or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Location is not valid';
  end if;
  select * into r from public.rides where id = p_ride;
  if r.id is null or uid not in (r.passenger_id, coalesce(r.driver_id, r.passenger_id)) then raise exception 'Ride not found'; end if;

  select id into v_id from public.sos_alerts
   where user_id = uid and ride_id = r.id and resolved_at is null and created_at > now() - interval '10 minutes'
   order by created_at desc limit 1;
  if v_id is not null then
    if p_lat is not null then update public.sos_alerts set lat = p_lat, lng = p_lng, located_at = now() where id = v_id; end if;
    return v_id;
  end if;

  insert into public.sos_alerts (user_id, ride_id, lat, lng, located_at)
  values (uid, r.id, p_lat, p_lng, case when p_lat is not null then now() end)
  returning id into v_id;
  perform public.write_audit('sos.raised', 'sos_alerts', v_id::text, jsonb_build_object('ride_id', r.id, 'located', p_lat is not null));

  select * into who from public.profiles where id = uid;
  insert into public.notifications (user_id, kind, ride_id, data)
  select a.user_id, 'sos_raised', r.id, jsonb_build_object(
      'to', 'admin', 'alert_id', v_id, 'name', who.display_name, 'phone', who.phone,
      'role', case when r.driver_id = uid then 'driver' else 'passenger' end,
      'origin', r.pickup_name, 'destination', r.dropoff_name, 'lat', p_lat, 'lng', p_lng)
    from public.platform_admins a;
  return v_id;
end $$;

-- Open alerts now include rides as well as shared journeys.
create or replace function public.open_sos_alerts()
returns table (id uuid, created_at timestamptz, user_id uuid, name text, phone text, role text,
               journey_id uuid, origin_name text, destination_name text, departs_at timestamptz,
               driver_name text, driver_phone text, plate text, lat double precision, lng double precision,
               located_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Not allowed'; end if;
  return query
    select s.id, s.created_at, s.user_id, p.display_name, p.phone,
      case when j.id is not null then case when j.driver_id = s.user_id then 'driver' else 'passenger' end
           when r.id is not null then case when r.driver_id = s.user_id then 'driver' else 'passenger' end end,
      j.id, coalesce(j.origin_name, r.pickup_name), coalesce(j.destination_name, r.dropoff_name),
      coalesce(j.departs_at, r.requested_at), d.display_name, d.phone, v.plate,
      s.lat, s.lng, s.located_at
    from public.sos_alerts s
    join public.profiles p on p.id = s.user_id
    left join public.journeys j on j.id = s.journey_id
    left join public.rides r on r.id = s.ride_id
    left join public.profiles d on d.id = coalesce(j.driver_id, r.driver_id)
    left join public.vehicles v on v.id = coalesce(j.vehicle_id, r.vehicle_id)
    where s.resolved_at is null
    order by s.created_at desc;
end $$;

alter table public.ratings alter column booking_id drop not null;
alter table public.ratings add column ride_id uuid references public.rides (id) on delete cascade;
alter table public.ratings add constraint ratings_one_subject check ((booking_id is null) <> (ride_id is null));
alter table public.ratings add constraint ratings_ride_rater_key unique (ride_id, rater_id);

create or replace function public.rate_ride(p_ride uuid, p_stars int, p_comment text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.rides;
  v_id uuid;
begin
  select * into r from public.rides where id = p_ride;
  if r.id is null or uid not in (r.passenger_id, coalesce(r.driver_id, r.passenger_id)) then raise exception 'Ride not found'; end if;
  if r.status <> 'completed' then raise exception 'A ride can be rated once it is completed'; end if;
  if now() > r.completed_at + interval '14 days' then raise exception 'Rides can be rated for 14 days'; end if;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Choose from one to five stars'; end if;
  begin
    insert into public.ratings (ride_id, rater_id, ratee_id, rater_role, stars, comment)
    values (r.id, uid, case when uid = r.passenger_id then r.driver_id else r.passenger_id end,
            case when uid = r.passenger_id then 'passenger' else 'driver' end, p_stars, nullif(btrim(p_comment), ''))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'You have already rated this ride';
  end;
  return v_id;
end $$;

-- Completed rides the caller can still rate, with the other person's first name.
create or replace function public.rides_to_rate()
returns table (ride_id uuid, my_role text, other_name text, pickup_name text, dropoff_name text, completed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.id, case when r.passenger_id = auth.uid() then 'passenger' else 'driver' end,
    case when r.passenger_id = auth.uid() then d.display_name else p.display_name end,
    r.pickup_name, r.dropoff_name, r.completed_at
  from public.rides r
  join public.profiles p on p.id = r.passenger_id
  join public.profiles d on d.id = r.driver_id
  where auth.uid() in (r.passenger_id, r.driver_id)
    and r.status = 'completed' and r.completed_at > now() - interval '14 days'
    and not exists (select 1 from public.ratings x where x.ride_id = r.id and x.rater_id = auth.uid())
  order by r.completed_at desc
$$;

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------

alter table public.fare_rules enable row level security;
alter table public.driver_status enable row level security;
alter table public.rides enable row level security;

create policy "Anyone signed in reads fares" on public.fare_rules for select to authenticated using (true);
create policy "Drivers read their own status" on public.driver_status for select to authenticated
  using (driver_id = auth.uid() or public.is_admin());
create policy "Passengers and drivers read their rides" on public.rides for select to authenticated
  using (passenger_id = auth.uid() or driver_id = auth.uid() or public.is_admin());

grant select on public.fare_rules, public.driver_status, public.rides to authenticated;

revoke execute on function public.ride_notice_data(uuid, text), public.expire_ride_searches(),
  public.ride_reach_m(public.fare_rules, timestamptz),
  public.ride_fare(public.fare_rules, double precision, timestamptz)
  from public, anon, authenticated;

revoke execute on function public.set_fare_rule(char, public.vehicle_class, bigint, bigint, bigint, bigint, int, boolean),
  public.can_drive_on_demand(uuid), public.quote_ride(double precision, double precision, double precision, double precision),
  public.go_online(uuid, double precision, double precision, text),
  public.update_driver_location(double precision, double precision, text), public.go_offline(),
  public.my_driver_status(), public.open_ride_requests(), public.accept_ride(uuid),
  public.advance_ride(uuid, public.ride_status),
  public.request_ride(public.vehicle_class, text, double precision, double precision, text, text, double precision, double precision, text),
  public.cancel_ride(uuid, text), public.ride_details(uuid),
  public.raise_ride_sos(uuid, double precision, double precision), public.rate_ride(uuid, int, text),
  public.rides_to_rate()
  from public, anon;
grant execute on function public.set_fare_rule(char, public.vehicle_class, bigint, bigint, bigint, bigint, int, boolean),
  public.can_drive_on_demand(uuid), public.quote_ride(double precision, double precision, double precision, double precision),
  public.go_online(uuid, double precision, double precision, text),
  public.update_driver_location(double precision, double precision, text), public.go_offline(),
  public.my_driver_status(), public.open_ride_requests(), public.accept_ride(uuid),
  public.advance_ride(uuid, public.ride_status),
  public.request_ride(public.vehicle_class, text, double precision, double precision, text, text, double precision, double precision, text),
  public.cancel_ride(uuid, text), public.ride_details(uuid),
  public.raise_ride_sos(uuid, double precision, double precision), public.rate_ride(uuid, int, text),
  public.rides_to_rate()
  to authenticated;
grant execute on function public.vehicle_class_of(text), public.is_night(timestamptz) to authenticated;
grant execute on function public.expire_ride_searches() to service_role;

-- Ride changes reach the passenger's and driver's screens straight away.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.rides;
  end if;
end $$;
