-- Live map of nearby drivers (James, 2026-12-05): before requesting, a passenger sees where riders
-- really are, whether they are moving or parked, whether they already carry a customer and which way
-- they are heading, so nobody can claim to be "just around the corner".
--
-- Privacy: positions are shown only for drivers who are online, rounded to about 10 metres, without
-- names, plates or phone numbers, and never between people who have blocked each other. A busy
-- driver's passenger and destination are never shown, only the direction of travel.

alter table public.driver_status
  add column heading_deg int check (heading_deg between 0 and 359),
  add column speed_kmh   int check (speed_kmh between 0 and 300),
  add column moved_at    timestamptz;

-- Each position update also works out speed and direction from the previous one. Movements under
-- 15 metres are GPS jitter: the driver counts as standing still.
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
         speed_kmh = case when v_m >= 15 and v_secs between 1 and 600 then least(300, round(v_m / v_secs * 3.6))::int else 0 end,
         heading_deg = case when v_m >= 15 then (round(degrees(st_azimuth(s.location, v_new)))::int % 360) else s.heading_deg end,
         moved_at = case when v_m >= 15 then now() else s.moved_at end
   where driver_id = s.driver_id;
end $$;

-- Online drivers within 5 km of a point, nearest first. Anyone signed in may look.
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
      and s.driver_id <> uid
      and (p_class is null or s.vehicle_class = p_class)
      and st_dwithin(s.location, here, 5000)
      and not public.is_blocked_between(s.driver_id, uid)
    order by st_distance(s.location, here)
    limit 40;
end $$;

revoke execute on function public.drivers_near(double precision, double precision, public.vehicle_class) from public, anon;
grant execute on function public.drivers_near(double precision, double precision, public.vehicle_class) to authenticated;
