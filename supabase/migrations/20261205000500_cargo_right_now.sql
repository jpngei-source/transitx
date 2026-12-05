-- Cargo "right now" (ADR 0016).
--
-- Much cargo in a small town moves the way shared rides do: a truck is already on the road, empty or half
-- empty, or about to leave, and someone at the roadside has a load that needs to go now. So:
--   * a transporter can say "I'm on the road now (or leaving within 3 hours) with this much space";
--     that offer lasts until two hours after the stated departure and then drops off by itself;
--   * a load that is ready within two hours is "urgent": trucks on the road near the pickup right now are
--     told first, 15 transporters are told instead of 10, and the request closes after 6 hours, not 24;
--   * the sender sees, before sending, how many trucks with enough space are heading their way now.

alter table public.cargo_return_trips
  add column leaves_at       timestamptz,
  add column available_until timestamptz,
  add constraint cargo_return_trips_now_check check ((leaves_at is null) = (available_until is null));
create index cargo_return_trips_now_idx on public.cargo_return_trips (available_until) where active and leaves_at is not null;

alter table public.cargo_requests add column urgent boolean not null default false;

-- Requests and on-the-road offers both run out on their own.
create or replace function public.expire_cargo_requests() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.cargo_return_trips set active = false where active and available_until <= now();
  with gone as (
    update public.cargo_requests set status = 'expired' where status = 'open' and expires_at <= now() returning id
  )
  update public.cargo_quotes q set status = 'expired' from gone where q.request_id = gone.id and q.status = 'open';
  get diagnostics n = row_count;
  return n;
end $$;

-- "I'm on the road now with space." p_leaves_in_min is 0 when already moving, up to 180 for leaving soon.
-- One such offer per vehicle: a new one replaces the last.
create or replace function public.post_road_space(
  p_vehicle uuid, p_from_name text, p_from_lat double precision, p_from_lng double precision,
  p_to_name text, p_to_lat double precision, p_to_lng double precision, p_leaves_in_min int, p_space_kg int)
returns uuid language plpgsql security definer set search_path = public as $$
declare v public.vehicles; v_at timestamptz; v_id uuid;
begin
  if not public.can_carry_cargo(auth.uid()) then raise exception 'Complete the checks for carrying cargo for hire first'; end if;
  select * into v from public.vehicles where id = p_vehicle and owner_id = auth.uid() and active;
  if v.id is null or v.capacity_kg is null then raise exception 'Choose one of your vehicles with its carrying capacity'; end if;
  if p_leaves_in_min is null or p_leaves_in_min not between 0 and 180 then
    raise exception 'Say whether you are on the road now or leaving within 3 hours';
  end if;
  if p_space_kg is null or p_space_kg < 10 or p_space_kg > v.capacity_kg then
    raise exception 'Space must be between 10 kg and the vehicle''s capacity (% kg)', v.capacity_kg;
  end if;
  if char_length(btrim(coalesce(p_from_name, ''))) = 0 or char_length(btrim(coalesce(p_to_name, ''))) = 0 then
    raise exception 'Say where you are and where you are heading';
  end if;
  if extensions.st_distance(public.geo_point(p_from_lat, p_from_lng), public.geo_point(p_to_lat, p_to_lng)) < 1000 then
    raise exception 'Where you are heading is too close to where you are';
  end if;
  update public.cargo_return_trips set active = false
   where provider_id = auth.uid() and vehicle_id = v.id and active and leaves_at is not null;
  if (select count(*) from public.cargo_return_trips where provider_id = auth.uid() and active
        and leaves_on >= (now() at time zone 'Africa/Nairobi')::date) >= 10 then
    raise exception 'You can list up to 10 upcoming trips';
  end if;
  v_at := now() + make_interval(mins => p_leaves_in_min);
  insert into public.cargo_return_trips (provider_id, vehicle_id, from_name, from_point, to_name, to_point, leaves_on, space_kg,
                                         leaves_at, available_until)
  values (auth.uid(), v.id, btrim(p_from_name), public.geo_point(p_from_lat, p_from_lng), btrim(p_to_name),
          public.geo_point(p_to_lat, p_to_lng), (v_at at time zone 'Africa/Nairobi')::date, p_space_kg,
          v_at, v_at + interval '2 hours')
  returning id into v_id;
  return v_id;
end $$;

-- How many trucks with room for this load are on the road heading this way right now. A count only:
-- who they are stays private until they send a price.
create or replace function public.cargo_space_now(
  p_pickup_lat double precision, p_pickup_lng double precision, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_weight_kg int)
returns int language plpgsql stable security definer set search_path = public, extensions as $$
declare v_pickup extensions.geography := public.geo_point(p_pickup_lat, p_pickup_lng);
        v_dropoff extensions.geography := public.geo_point(p_dropoff_lat, p_dropoff_lng);
begin
  if auth.uid() is null then return 0; end if;
  return (select count(distinct t.provider_id)::int from public.cargo_return_trips t
           where t.active and t.leaves_at is not null and t.available_until > now()
             and t.space_kg >= greatest(coalesce(p_weight_kg, 1), 1) and t.provider_id <> auth.uid()
             and st_dwithin(t.from_point, v_pickup, 30000) and st_dwithin(t.to_point, v_dropoff, 30000)
             and public.can_carry_cargo(t.provider_id) and not public.is_blocked_between(auth.uid(), t.provider_id));
end $$;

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
  v_urgent boolean;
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
  -- Ready within two hours: the sender is probably at the roadside with the load. Trucks on the road
  -- now are told first and the request closes sooner, so nobody quotes for a load that has already gone.
  v_urgent := v_ready <= now() + interval '2 hours';

  insert into public.cargo_requests (owner_id, cargo_type, description, weight_kg, length_cm, width_cm, height_cm,
                                     needs_loading, pickup_name, pickup, pickup_note, dropoff_name, dropoff, distance_m,
                                     ready_at, idempotency_key, expires_at, urgent)
  values (uid, p_type, btrim(p_description), p_weight_kg, p_length_cm, p_width_cm, p_height_cm, coalesce(p_needs_loading, false),
          btrim(p_pickup_name), v_pickup, nullif(btrim(p_pickup_note), ''), btrim(p_dropoff_name), v_dropoff,
          greatest(round(v_straight * 1.3), 1)::int, greatest(v_ready, now()), p_idempotency_key,
          now() + case when v_urgent then interval '6 hours' else interval '24 hours' end, v_urgent)
  returning id into v_id;

  -- Tell transporters: trucks on the road near the pickup right now first (for a load ready now), then those
  -- heading this way with space, then the nearest. Fifteen for a load ready now, ten otherwise.
  insert into public.notifications (user_id, kind, data)
  select c.provider_id, 'cargo_requested', jsonb_build_object('to', 'provider', 'cargo_request_id', v_id,
           'pickup', btrim(p_pickup_name), 'dropoff', btrim(p_dropoff_name), 'weight_kg', p_weight_kg,
           'cargo_type', p_type, 'on_the_way', c.on_the_way, 'on_road_now', c.on_road_now, 'urgent', v_urgent)
  from (
    select cp.provider_id,
      exists (select 1 from public.cargo_return_trips t
               where t.provider_id = cp.provider_id and t.active and t.space_kg >= p_weight_kg
                 and st_dwithin(t.from_point, v_pickup, 30000) and st_dwithin(t.to_point, v_dropoff, 30000)
                 and t.leaves_on between (v_ready at time zone 'Africa/Nairobi')::date - 1 and (v_ready at time zone 'Africa/Nairobi')::date + 1) as on_the_way,
      v_urgent and exists (select 1 from public.cargo_return_trips t
               where t.provider_id = cp.provider_id and t.active and t.leaves_at is not null and t.available_until > now()
                 and t.space_kg >= p_weight_kg
                 and st_dwithin(t.from_point, v_pickup, 30000) and st_dwithin(t.to_point, v_dropoff, 30000)) as on_road_now,
      st_dwithin(cp.base, v_pickup, cp.reach_km * 1000) as in_reach,
      st_distance(cp.base, v_pickup) as away
    from public.cargo_profiles cp
    where cp.active and cp.provider_id <> uid
      and public.can_carry_cargo(cp.provider_id) and not public.is_blocked_between(uid, cp.provider_id)
      and exists (select 1 from public.vehicles v where v.owner_id = cp.provider_id and v.active and v.capacity_kg >= p_weight_kg)
  ) c
  where c.in_reach or c.on_the_way
  order by c.on_road_now desc, c.on_the_way desc, c.away
  limit case when v_urgent then 15 else 10 end;
  return v_id;
end $$;

revoke execute on function
  public.post_road_space(uuid, text, double precision, double precision, text, double precision, double precision, int, int),
  public.cargo_space_now(double precision, double precision, double precision, double precision, int)
  from public, anon;
grant execute on function
  public.post_road_space(uuid, text, double precision, double precision, text, double precision, double precision, int, int),
  public.cargo_space_now(double precision, double precision, double precision, double precision, int)
  to authenticated;
