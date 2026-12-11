-- Cargo that travels with its owner. Much cargo in Kenya is accompanied: farm produce to market,
-- building materials to a site. The owner (and helpers) ride in the cab with the load, so a request says
-- how many people come along (0 = just the goods) and transporters see it before they quote.

alter table public.cargo_requests
  add column if not exists riders smallint not null default 0 check (riders between 0 and 6);

drop function if exists public.request_cargo(public.cargo_type, text, int, int, int, int, boolean, text, double precision,
  double precision, text, text, double precision, double precision, timestamptz, text);
create or replace function public.request_cargo(
  p_type public.cargo_type, p_description text, p_weight_kg int,
  p_length_cm int, p_width_cm int, p_height_cm int, p_needs_loading boolean,
  p_pickup_name text, p_pickup_lat double precision, p_pickup_lng double precision, p_pickup_note text,
  p_dropoff_name text, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_ready_at timestamptz, p_idempotency_key text, p_riders int default 0) returns uuid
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
  if coalesce(p_riders, 0) not between 0 and 6 then raise exception 'Up to 6 people can travel with the cargo'; end if;
  if v_ready < now() - interval '1 hour' or v_ready > now() + interval '30 days' then
    raise exception 'Choose when the cargo is ready, from now to 30 days ahead';
  end if;
  -- Ready within two hours: the sender is probably at the roadside with the load. Trucks on the road
  -- now are told first and the request closes sooner, so nobody quotes for a load that has already gone.
  v_urgent := v_ready <= now() + interval '2 hours';

  insert into public.cargo_requests (owner_id, cargo_type, description, weight_kg, length_cm, width_cm, height_cm,
                                     needs_loading, pickup_name, pickup, pickup_note, dropoff_name, dropoff, distance_m,
                                     ready_at, idempotency_key, expires_at, urgent, riders)
  values (uid, p_type, btrim(p_description), p_weight_kg, p_length_cm, p_width_cm, p_height_cm, coalesce(p_needs_loading, false),
          btrim(p_pickup_name), v_pickup, nullif(btrim(p_pickup_note), ''), btrim(p_dropoff_name), v_dropoff,
          greatest(round(v_straight * 1.3), 1)::int, greatest(v_ready, now()), p_idempotency_key,
          now() + case when v_urgent then interval '6 hours' else interval '24 hours' end, v_urgent, coalesce(p_riders, 0))
  returning id into v_id;

  -- Tell transporters: trucks on the road near the pickup right now first (for a load ready now), then those
  -- heading this way with space, then the nearest. Fifteen for a load ready now, ten otherwise.
  insert into public.notifications (user_id, kind, data)
  select c.provider_id, 'cargo_requested', jsonb_build_object('to', 'provider', 'cargo_request_id', v_id,
           'pickup', btrim(p_pickup_name), 'dropoff', btrim(p_dropoff_name), 'weight_kg', p_weight_kg,
           'cargo_type', p_type, 'riders', coalesce(p_riders, 0), 'on_the_way', c.on_the_way, 'on_road_now', c.on_road_now, 'urgent', v_urgent)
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

revoke execute on function public.request_cargo(public.cargo_type, text, int, int, int, int, boolean, text, double precision,
  double precision, text, text, double precision, double precision, timestamptz, text, int) from public, anon;
grant execute on function public.request_cargo(public.cargo_type, text, int, int, int, int, boolean, text, double precision,
  double precision, text, text, double precision, double precision, timestamptz, text, int) to authenticated;

drop function if exists public.open_cargo_requests();
create or replace function public.open_cargo_requests()
returns table (request_id uuid, cargo_type public.cargo_type, description text, weight_kg int,
               length_cm int, width_cm int, height_cm int, needs_loading boolean,
               pickup_name text, pickup_note text, dropoff_name text, distance_m int, ready_at timestamptz,
               currency char(3), pickup_distance_m int, owner_name text, owner_rating numeric, owner_ratings int,
               expires_at timestamptz, suggested jsonb, vehicle_id uuid, on_the_way boolean,
               my_quote_id uuid, amount_minor bigint, last_offer_by text, fee_minor bigint, owner_fee_ready boolean, riders int)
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
      public.connection_fee('cargo', r.country_code), public.fee_ready(r.owner_id, 'cargo'), r.riders::int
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
revoke execute on function public.open_cargo_requests() from public, anon;
grant execute on function public.open_cargo_requests() to authenticated;

drop function if exists public.cargo_job_details(uuid);
create or replace function public.cargo_job_details(p_job uuid)
returns table (job_id uuid, status public.cargo_job_status, my_role text, agreed_minor bigint, currency char(3),
               cargo_type public.cargo_type, description text, weight_kg int, needs_loading boolean,
               pickup_name text, pickup_note text, dropoff_name text, distance_m int, ready_at timestamptz,
               agreed_at timestamptz, collected_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
               cancel_reason text, owner_name text, owner_phone text, provider_name text, provider_phone text,
               vehicle text, plate text, capacity_kg int, quote_id uuid, can_rate boolean, riders int)
language sql stable security definer set search_path = public as $$
  select j.id, j.status, case auth.uid() when j.owner_id then 'owner' else 'provider' end, j.agreed_minor, j.currency,
    r.cargo_type, r.description, r.weight_kg, r.needs_loading, r.pickup_name, r.pickup_note, r.dropoff_name, r.distance_m,
    r.ready_at, j.agreed_at, j.collected_at, j.delivered_at, j.cancelled_at, j.cancel_reason,
    o.display_name, o.phone, p.display_name, p.phone,
    concat_ws(' ', v.colour, v.make, v.model), v.plate, v.capacity_kg, j.quote_id,
    j.status = 'delivered' and not exists (select 1 from public.ratings x where x.cargo_job_id = j.id and x.rater_id = auth.uid()),
    r.riders::int
  from public.cargo_jobs j
  join public.cargo_requests r on r.id = j.request_id
  join public.profiles o on o.id = j.owner_id
  join public.profiles p on p.id = j.provider_id
  join public.vehicles v on v.id = j.vehicle_id
  where j.id = p_job and auth.uid() in (j.owner_id, j.provider_id)
$$;
revoke execute on function public.cargo_job_details(uuid) from public, anon;
grant execute on function public.cargo_job_details(uuid) to authenticated;
