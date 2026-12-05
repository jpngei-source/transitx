-- Being online means being reachable (James, 2026-12-05). Going online is still a switch the rider
-- presses on purpose; having data on or opening the app never does it. But a rider who pressed it and
-- then locked the phone, closed the app or lost signal used to stay on the dispatch list at their old
-- spot for up to 12 hours. Now the app checks in at least once a minute while the rider is online, and
-- dispatch, the "drivers nearby" count and the live map only use riders heard from in the last
-- 5 minutes. Opening the app again puts them straight back, with no extra tap.
--
-- One account can travel and provide. Booking a ride or asking for quotes for yourself takes you
-- offline first, so you are never shown to passengers while you are a passenger.

alter table public.driver_status add column heard_at timestamptz not null default now();
update public.driver_status set heard_at = located_at;

-- The app's check-in while online. Returns whether the rider is still online (false once the 12 hours
-- are up or they went offline elsewhere), so the app can stop checking in.
create or replace function public.driver_still_here() returns boolean
language plpgsql security definer set search_path = public as $$
declare v_online boolean;
begin
  update public.driver_status set heard_at = now()
   where driver_id = auth.uid() and online and online_until > now()
  returning true into v_online;
  return coalesce(v_online, false);
end $$;

revoke execute on function public.driver_still_here() from public, anon;
grant execute on function public.driver_still_here() to authenticated;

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
                                    location_name, located_at, online_until, heard_at)
  values (uid, v.id, public.vehicle_class_of(v.category), 'KE', true, public.geo_point(p_lat, p_lng),
          nullif(btrim(p_location_name), ''), now(), until, now())
  on conflict (driver_id) do update
    set vehicle_id = excluded.vehicle_id, vehicle_class = excluded.vehicle_class, online = true,
        location = excluded.location, location_name = excluded.location_name, located_at = now(),
        online_until = until, heard_at = now();
  return until;
end $$;

create or replace function public.update_driver_location(p_lat double precision, p_lng double precision,
                                                         p_location_name text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  s public.driver_status;
  v_new extensions.geography;
  v_m double precision;
  v_secs double precision;
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Location is not valid';
  end if;
  select * into s from public.driver_status where driver_id = auth.uid() for update;
  if s.driver_id is null then return; end if;
  v_new := public.geo_point(p_lat, p_lng);
  v_m := st_distance(s.location, v_new);
  v_secs := extract(epoch from now() - s.located_at);
  update public.driver_status
     set location = v_new,
         location_name = nullif(btrim(p_location_name), ''),
         located_at = now(),
         heard_at = now(),
         speed_kmh = case when v_m >= 15 and v_secs between 1 and 600 then least(300, round(v_m / v_secs * 3.6))::int else 0 end,
         heading_deg = case when v_m >= 15 then (round(degrees(st_azimuth(s.location, v_new)))::int % 360) else s.heading_deg end,
         moved_at = case when v_m >= 15 then now() else s.moved_at end
   where driver_id = s.driver_id;
end $$;

create or replace function public.quote_ride(p_pickup_lat double precision, p_pickup_lng double precision,
                                             p_dropoff_lat double precision, p_dropoff_lng double precision)
returns table (vehicle_class public.vehicle_class, fare_minor bigint, currency char(3), distance_m int,
               duration_s int, night boolean, drivers_nearby int)
language sql stable security definer set search_path = public, extensions as $$
  select f.vehicle_class, q.fare_minor, f.currency, q.road_distance_m, q.duration_s, q.night,
    (select count(*)::int from public.driver_status s
      where s.vehicle_class = f.vehicle_class and s.online and s.online_until > now() and s.heard_at > now() - interval '5 minutes' and s.current_ride is null
        and s.driver_id <> auth.uid()
        and st_dwithin(s.location, public.geo_point(p_pickup_lat, p_pickup_lng), f.max_radius_m))
  from public.fare_rules f
  cross join lateral public.ride_fare(f, st_distance(public.geo_point(p_pickup_lat, p_pickup_lng),
                                                     public.geo_point(p_dropoff_lat, p_dropoff_lng)), now()) q
  where f.country_code = 'KE' and f.active and auth.uid() is not null
  order by array_position(array['motorbike', 'tuktuk', 'car']::public.vehicle_class[], f.vehicle_class)
$$;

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

  -- Booking for yourself takes you off the rider list: nobody is a passenger and an available rider at once.
  if exists (select 1 from public.driver_status where driver_id = uid and current_ride is not null) then
    raise exception 'Finish the trip you are driving first';
  end if;
  update public.driver_status set online = false, online_until = null where driver_id = uid and online;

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
   where s.vehicle_class = p_class and s.online and s.online_until > now() and s.heard_at > now() - interval '5 minutes' and s.current_ride is null
     and s.driver_id <> uid and st_dwithin(s.location, v_pickup, f.max_radius_m)
     and not public.is_blocked_between(uid, s.driver_id)
   order by st_distance(s.location, v_pickup)
   limit 10;
  return v_id;
end $$;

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

  -- Booking for yourself takes you off the rider list: nobody is a passenger and an available rider at once.
  if exists (select 1 from public.driver_status where driver_id = uid and current_ride is not null) then
    raise exception 'Finish the trip you are driving first';
  end if;
  update public.driver_status set online = false, online_until = null where driver_id = uid and online;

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
   where s.vehicle_class = p_class and s.online and s.online_until > now() and s.heard_at > now() - interval '5 minutes' and s.current_ride is null
     and s.driver_id <> uid and st_dwithin(s.location, v_pickup, f.max_radius_m)
     and not public.is_blocked_between(uid, s.driver_id)
   order by st_distance(s.location, v_pickup)
   limit 10;
  return v_id;
end $$;

create or replace function public.drivers_near(p_lat double precision, p_lng double precision,
                                               p_class public.vehicle_class default null)
returns table (vehicle_class public.vehicle_class, lat double precision, lng double precision, heading_deg int,
               speed_kmh int, moving boolean, busy boolean, seen_s int, distance_m int)
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  here extensions.geography := public.geo_point(p_lat, p_lng);
begin
  if uid is null then raise exception 'Sign in to see drivers nearby'; end if;
  return query
    select s.vehicle_class,
      round(st_y(s.location::geometry)::numeric, 4)::double precision,
      round(st_x(s.location::geometry)::numeric, 4)::double precision,
      s.heading_deg,
      coalesce(s.speed_kmh, 0),
      coalesce(s.moved_at > now() - interval '90 seconds' and s.speed_kmh >= 5, false),
      s.current_ride is not null,
      extract(epoch from now() - s.located_at)::int,
      round(st_distance(s.location, here))::int
    from public.driver_status s
    where s.online and s.online_until > now() and s.located_at > now() - interval '15 minutes'
      and s.heard_at > now() - interval '5 minutes'
      and s.driver_id <> uid
      and (p_class is null or s.vehicle_class = p_class)
      and st_dwithin(s.location, here, 5000)
      and not public.is_blocked_between(s.driver_id, uid)
    order by st_distance(s.location, here)
    limit 40;
end $$;
