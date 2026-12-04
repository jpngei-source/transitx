-- Matatu and bus (stage 5 of payments, and the public transport service from the plan).
--
-- Licensed operators (a SACCO, a company or an owner with the "operate public transport" checks) list
-- their routes: the stages in order, the minutes from the first stage, and the fare from the first
-- stage to each one. They then post departures: a vehicle on a route at a time, with the number of
-- seats they want to sell on Sojona (the rest stay for people boarding at the stage).
--
-- Fares are fixed by the operator, with no negotiation (James, 2026-12-04). A passenger picks where
-- they board and where they alight, sees the fare and the seats left, and books. Booking is the
-- link-up: the operator agreed to the fare by listing it, the passenger agrees by booking, so the
-- 'matatu' connection fee (KSh 10 each side) is charged then, both sides or neither, with the option
-- for the passenger to pay both if the operator's wallet is short. The fare itself is paid to the
-- crew as usual (cash or the SACCO's M-Pesa till); Sojona never holds it.
--
-- Seats are counted per section of the route, so a seat freed at a stage can be sold again for the
-- rest of the trip. Seats can never be oversold: every booking locks the departure first.
--
-- After booking, the passenger sees the plate, the operator's number and the crew's number, and a
-- short reference to show when boarding. If the passenger cancels, the operator's fee comes back;
-- if the operator cancels the departure, every passenger's fee comes back.

-- ---------------------------------------------------------------------------
-- Vehicles: matatus and buses
-- ---------------------------------------------------------------------------

alter table public.vehicles drop constraint vehicles_category_check;
alter table public.vehicles add constraint vehicles_category_check check (category in (
  'saloon', 'hatchback', 'station_wagon', 'suv', 'van', 'pickup', 'motorbike', 'tuktuk',
  'light_truck', 'lorry', 'trailer', 'matatu', 'bus'));
-- Cars keep up to 7 passenger seats. A matatu (14-seater up to a 33-seat minibus) and a bus carry more.
alter table public.vehicles drop constraint vehicles_seats_check;
alter table public.vehicles add constraint vehicles_seats_check check (
  seats between 1 and 70
  and (category in ('matatu', 'bus') or seats <= 7)
  and (category <> 'matatu' or seats <= 33));

create or replace function public.is_psv(p_category text) returns boolean
language sql immutable as $$ select p_category in ('matatu', 'bus') $$;

-- Matatus and buses run on their operator's routes. They are not private cars, so they can't be used
-- for shared rides or go online for taxi-style rides; trucks stay barred as before.
create or replace function public.driver_status_no_trucks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.online and exists (select 1 from public.vehicles where id = new.vehicle_id and public.is_goods_vehicle(category)) then
    raise exception 'Lorries and trucks can''t take passenger rides. Use Cargo instead';
  end if;
  if new.online and exists (select 1 from public.vehicles where id = new.vehicle_id and public.is_psv(category)) then
    raise exception 'Matatus and buses run on their routes. Post a departure under Matatu & bus instead';
  end if;
  return new;
end $$;

create or replace function public.journeys_no_trucks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.vehicles where id = new.vehicle_id and public.is_goods_vehicle(category)) then
    raise exception 'Lorries and trucks can''t be used for shared rides';
  end if;
  if exists (select 1 from public.vehicles where id = new.vehicle_id and public.is_psv(category)) then
    raise exception 'Matatus and buses can''t be used for private shared rides. Post a departure under Matatu & bus instead';
  end if;
  return new;
end $$;

create or replace function public.can_operate_transit(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'operate_public_transport')
$$;

-- ---------------------------------------------------------------------------
-- Routes and stages
-- ---------------------------------------------------------------------------

create table public.transit_routes (
  id             uuid primary key default gen_random_uuid(),
  operator_id    uuid not null references public.profiles (id),
  country_code   char(2) not null default 'KE' references public.countries (code),
  kind           text not null check (kind in ('matatu', 'bus', 'shuttle')),
  number         text check (number is null or char_length(btrim(number)) between 1 and 10),   -- e.g. "111"
  name           text not null check (char_length(btrim(name)) between 3 and 80),               -- e.g. "Ngong – CBD"
  min_fare_minor bigint not null check (min_fare_minor between 1000 and 1000000),               -- shortest hop
  currency       char(3) not null default 'KES',
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index transit_routes_operator_idx on public.transit_routes (operator_id);
create trigger transit_routes_touch before update on public.transit_routes
  for each row execute function public.touch_updated_at();

-- The stages in order. fare_minor is the fare from the first stage; the fare between two stages is the
-- difference, but never below the route's shortest-hop fare.
create table public.transit_stops (
  route_id    uuid not null references public.transit_routes (id) on delete cascade,
  seq         smallint not null check (seq between 0 and 39),
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  location    extensions.geography(Point, 4326) not null,
  minutes     int not null check (minutes between 0 and 2880),          -- from the first stage
  fare_minor  bigint not null check (fare_minor between 0 and 2000000),  -- from the first stage
  primary key (route_id, seq)
);
create index transit_stops_location_idx on public.transit_stops using gist (location);

-- The fare a passenger pays per seat between two stages of a route.
create or replace function public.transit_fare(p_route uuid, p_from int, p_to int) returns bigint
language sql stable security definer set search_path = public as $$
  select greatest(r.min_fare_minor, b.fare_minor - a.fare_minor)
  from public.transit_routes r
  join public.transit_stops a on a.route_id = r.id and a.seq = p_from
  join public.transit_stops b on b.route_id = r.id and b.seq = p_to
  where r.id = p_route and p_to > p_from
$$;

-- Checks a list of stages: [{name, lat, lng, minutes, fare_minor}, ...] from first to last.
create or replace function public.check_transit_stops(p_stops jsonb, p_min_fare bigint) returns void
language plpgsql immutable as $$
declare
  n int := coalesce(jsonb_array_length(p_stops), 0);
  i int;
  s jsonb;
  prev_min int := -1;
  prev_fare bigint := -1;
begin
  if jsonb_typeof(p_stops) is distinct from 'array' or n < 2 then raise exception 'A route needs at least two stages'; end if;
  if n > 40 then raise exception 'A route can have up to 40 stages'; end if;
  for i in 0 .. n - 1 loop
    s := p_stops -> i;
    if coalesce(char_length(btrim(s ->> 'name')), 0) = 0 or s ->> 'lat' is null or s ->> 'lng' is null then
      raise exception 'Each stage needs a place';
    end if;
    if (s ->> 'minutes')::int < prev_min or (s ->> 'fare_minor')::bigint < prev_fare then
      raise exception 'Times and fares must not go down along the route';
    end if;
    if i = 0 and ((s ->> 'minutes')::int <> 0 or (s ->> 'fare_minor')::bigint <> 0) then
      raise exception 'The first stage starts at 0 minutes and KSh 0';
    end if;
    if i > 0 and lower(btrim(s ->> 'name')) = lower(btrim(p_stops -> (i - 1) ->> 'name')) then
      raise exception 'The same stage is listed twice in a row';
    end if;
    prev_min := (s ->> 'minutes')::int;
    prev_fare := (s ->> 'fare_minor')::bigint;
  end loop;
  if prev_min < 1 then raise exception 'Give the minutes from the first stage to the last'; end if;
  if prev_fare < p_min_fare then raise exception 'The full-route fare can''t be below the shortest-hop fare'; end if;
end $$;

create or replace function public.create_transit_route(p_kind text, p_number text, p_name text, p_min_fare_minor bigint, p_stops jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  i int;
begin
  if not public.can_operate_transit(auth.uid()) then
    raise exception 'Complete the public transport operator checks first' using hint = 'needs_checks';
  end if;
  if (select count(*) from public.transit_routes where operator_id = auth.uid() and active) >= 50 then
    raise exception 'You can have up to 50 active routes';
  end if;
  perform public.check_transit_stops(p_stops, p_min_fare_minor);
  insert into public.transit_routes (operator_id, kind, number, name, min_fare_minor)
  values (auth.uid(), p_kind, nullif(btrim(p_number), ''), btrim(p_name), p_min_fare_minor)
  returning id into v_id;
  for i in 0 .. jsonb_array_length(p_stops) - 1 loop
    insert into public.transit_stops (route_id, seq, name, location, minutes, fare_minor)
    values (v_id, i, btrim(p_stops -> i ->> 'name'),
      extensions.st_setsrid(extensions.st_makepoint((p_stops -> i ->> 'lng')::float8, (p_stops -> i ->> 'lat')::float8), 4326)::extensions.geography,
      (p_stops -> i ->> 'minutes')::int, (p_stops -> i ->> 'fare_minor')::bigint);
  end loop;
  return v_id;
end $$;

-- The same route the other way: stages reversed, with the same times and fares between them.
create or replace function public.create_return_route(p_route uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  r public.transit_routes;
  v_stops jsonb;
  v_name text;
begin
  select * into r from public.transit_routes where id = p_route and operator_id = auth.uid();
  if r.id is null then raise exception 'Route not found'; end if;
  select jsonb_agg(jsonb_build_object('name', s.name,
           'lat', extensions.st_y(s.location::extensions.geometry), 'lng', extensions.st_x(s.location::extensions.geometry),
           'minutes', l.minutes - s.minutes, 'fare_minor', l.fare_minor - s.fare_minor) order by s.seq desc)
    into v_stops
  from public.transit_stops s
  cross join (select minutes, fare_minor from public.transit_stops where route_id = r.id order by seq desc limit 1) l
  where s.route_id = r.id;
  select string_agg(name, ' – ' order by o) into v_name
  from (select name, row_number() over (order by seq desc) o from public.transit_stops where route_id = r.id) x where o in (1, (select count(*) from public.transit_stops where route_id = r.id));
  return public.create_transit_route(r.kind, r.number, left(coalesce(v_name, r.name || ' (return)'), 80), r.min_fare_minor, v_stops);
end $$;

-- Changes fares. Seats already booked keep the fare they were booked at.
create or replace function public.set_transit_fares(p_route uuid, p_min_fare_minor bigint, p_fares bigint[])
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.transit_routes;
  v_stops jsonb;
begin
  select * into r from public.transit_routes where id = p_route and operator_id = auth.uid() for update;
  if r.id is null then raise exception 'Route not found'; end if;
  if coalesce(array_length(p_fares, 1), 0) <> (select count(*) from public.transit_stops where route_id = r.id) then
    raise exception 'Give a fare for every stage';
  end if;
  select jsonb_agg(jsonb_build_object('name', s.name, 'lat', 0, 'lng', 0, 'minutes', s.minutes, 'fare_minor', p_fares[s.seq + 1]) order by s.seq)
    into v_stops from public.transit_stops s where s.route_id = r.id;
  perform public.check_transit_stops(v_stops, p_min_fare_minor);
  update public.transit_routes set min_fare_minor = p_min_fare_minor where id = r.id;
  update public.transit_stops set fare_minor = p_fares[seq + 1] where route_id = r.id;
end $$;

create or replace function public.set_transit_route_active(p_route uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.transit_routes set active = p_active where id = p_route and operator_id = auth.uid();
  if not found then raise exception 'Route not found'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- Departures
-- ---------------------------------------------------------------------------

create type public.transit_departure_status as enum ('scheduled', 'departed', 'completed', 'cancelled');

create table public.transit_departures (
  id             uuid primary key default gen_random_uuid(),
  route_id       uuid not null references public.transit_routes (id),
  operator_id    uuid not null references public.profiles (id),
  vehicle_id     uuid not null references public.vehicles (id),
  departs_at     timestamptz not null,                 -- from the first stage
  arrives_at     timestamptz not null,                 -- at the last stage
  busy_until     timestamptz not null,                 -- arrival plus 10 minutes to turn round
  seats_offered  int not null check (seats_offered between 1 and 70),
  crew_phone     text check (crew_phone is null or crew_phone ~ '^254[17][0-9]{8}$'),
  note           text check (note is null or char_length(note) <= 200),
  status         public.transit_departure_status not null default 'scheduled',
  cancel_reason  text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (arrives_at > departs_at and busy_until >= arrives_at),
  -- One vehicle can't be on two live departures at once (10 minutes to turn round).
  constraint transit_departures_vehicle_no_overlap exclude using gist
    (vehicle_id with =, tstzrange(departs_at, busy_until, '[)') with &&)
    where (status in ('scheduled', 'departed'))
);
create index transit_departures_route_idx on public.transit_departures (route_id, departs_at);
create index transit_departures_operator_idx on public.transit_departures (operator_id, departs_at desc);
create trigger transit_departures_touch before update on public.transit_departures
  for each row execute function public.touch_updated_at();

-- Posts a departure, or the same departure each day for up to 7 days. Returns how many were posted.
create or replace function public.post_transit_departures(
  p_route uuid, p_vehicle uuid, p_departs_at timestamptz, p_days int, p_seats int, p_crew_phone text, p_note text)
returns int language plpgsql security definer set search_path = public as $$
declare
  r public.transit_routes;
  v public.vehicles;
  v_minutes int;
  i int;
begin
  if not public.can_operate_transit(auth.uid()) then
    raise exception 'Complete the public transport operator checks first' using hint = 'needs_checks';
  end if;
  select * into r from public.transit_routes where id = p_route and operator_id = auth.uid() and active;
  if r.id is null then raise exception 'Choose one of your active routes'; end if;
  select * into v from public.vehicles where id = p_vehicle and owner_id = auth.uid() and active;
  if v.id is null or not public.is_psv(v.category) then raise exception 'Choose one of your matatus or buses'; end if;
  if p_seats is null or p_seats < 1 or p_seats > v.seats then
    raise exception 'Seats on Sojona must be between 1 and the vehicle''s % seats', v.seats;
  end if;
  if p_days is null or p_days not between 1 and 7 then raise exception 'Repeat for 1 to 7 days'; end if;
  if p_departs_at < now() + interval '10 minutes' or p_departs_at > now() + interval '14 days' then
    raise exception 'Departures can be posted from 10 minutes to 14 days ahead';
  end if;
  select max(minutes) into v_minutes from public.transit_stops where route_id = r.id;
  for i in 0 .. p_days - 1 loop
    begin
      insert into public.transit_departures (route_id, operator_id, vehicle_id, departs_at, arrives_at, busy_until,
                                             seats_offered, crew_phone, note)
      values (r.id, auth.uid(), v.id, p_departs_at + make_interval(days => i),
              p_departs_at + make_interval(days => i, mins => v_minutes),
              p_departs_at + make_interval(days => i, mins => v_minutes + 10), p_seats,
              nullif(btrim(p_crew_phone), ''), nullif(btrim(p_note), ''));
    exception when exclusion_violation then
      raise exception 'This vehicle is already on another departure at that time';
    end;
  end loop;
  return p_days;
end $$;

-- ---------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------

create type public.transit_booking_status as enum ('confirmed', 'boarded', 'no_show', 'cancelled_by_passenger', 'cancelled_by_operator');

create table public.transit_bookings (
  id               uuid primary key default gen_random_uuid(),
  departure_id     uuid not null references public.transit_departures (id),
  passenger_id     uuid not null references public.profiles (id),
  from_seq         smallint not null,
  to_seq           smallint not null,
  from_name        text not null,
  to_name          text not null,
  board_at         timestamptz not null,
  seats            int not null check (seats between 1 and 4),
  fare_minor       bigint not null check (fare_minor > 0),      -- per seat, as booked
  total_minor      bigint not null check (total_minor > 0),
  currency         char(3) not null default 'KES',
  reference        text not null,                               -- shown at boarding
  status           public.transit_booking_status not null default 'confirmed',
  idempotency_key  text not null check (char_length(idempotency_key) between 8 and 80),
  boarded_at       timestamptz,
  cancelled_at     timestamptz,
  cancel_reason    text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  created_at       timestamptz not null default now(),
  check (to_seq > from_seq),
  unique (passenger_id, idempotency_key)
);
create index transit_bookings_departure_idx on public.transit_bookings (departure_id);
create index transit_bookings_passenger_idx on public.transit_bookings (passenger_id, board_at desc);

-- Seats left between two stages: the seats offered less the busiest section in between.
create or replace function public.transit_seats_left(p_departure uuid, p_from int, p_to int) returns int
language sql stable security definer set search_path = public as $$
  select d.seats_offered - coalesce((
    select max(used) from (
      select sum(b.seats) used
      from generate_series(p_from, p_to - 1) s
      join public.transit_bookings b on b.departure_id = d.id and b.status in ('confirmed', 'boarded', 'no_show')
                                    and b.from_seq <= s and b.to_seq > s
      group by s) x), 0)::int
  from public.transit_departures d where d.id = p_departure
$$;

-- Finds departures that stop near both places, boarding on the given Nairobi day. The nearest stage
-- within 3 km of each place is used.
create or replace function public.search_transit(
  p_from_lat double precision, p_from_lng double precision, p_to_lat double precision, p_to_lng double precision, p_day date)
returns table (departure_id uuid, route_id uuid, kind text, number text, route_name text, operator_name text,
               operator_rating numeric, operator_ratings int,
               from_seq int, to_seq int, from_name text, to_name text, board_at timestamptz, alight_at timestamptz,
               fare_minor bigint, currency char(3), seats_left int, vehicle text, vehicle_category text,
               walk_from_m int, walk_to_m int, note text, fee_minor bigint, operator_fee_ready boolean)
language sql stable security definer set search_path = public as $$
  with here as (
    select extensions.st_setsrid(extensions.st_makepoint(p_from_lng, p_from_lat), 4326)::extensions.geography f,
           extensions.st_setsrid(extensions.st_makepoint(p_to_lng, p_to_lat), 4326)::extensions.geography t
  ), pairs as (
    select r.id route_id, a.seq a_seq, b.seq b_seq, a.name a_name, b.name b_name, a.minutes a_min, b.minutes b_min,
      round(extensions.st_distance(a.location, h.f))::int wf, round(extensions.st_distance(b.location, h.t))::int wt,
      row_number() over (partition by r.id order by extensions.st_distance(a.location, h.f) + extensions.st_distance(b.location, h.t)) rn
    from public.transit_routes r
    cross join here h
    join public.transit_stops a on a.route_id = r.id and extensions.st_dwithin(a.location, h.f, 3000)
    join public.transit_stops b on b.route_id = r.id and b.seq > a.seq and extensions.st_dwithin(b.location, h.t, 3000)
    where r.active
  )
  select d.id, r.id, r.kind, r.number, r.name, o.display_name, ur.average, ur.ratings,
    p.a_seq, p.b_seq, p.a_name, p.b_name,
    d.departs_at + make_interval(mins => p.a_min), d.departs_at + make_interval(mins => p.b_min),
    public.transit_fare(r.id, p.a_seq, p.b_seq), r.currency,
    public.transit_seats_left(d.id, p.a_seq, p.b_seq),
    concat_ws(' ', v.colour, v.make, v.model), v.category, p.wf, p.wt, d.note,
    public.connection_fee('matatu', r.country_code), public.fee_ready(d.operator_id, 'matatu')
  from pairs p
  join public.transit_routes r on r.id = p.route_id
  join public.transit_departures d on d.route_id = r.id
  join public.profiles o on o.id = d.operator_id
  join public.vehicles v on v.id = d.vehicle_id
  cross join lateral public.user_rating(d.operator_id) ur
  where p.rn = 1 and d.status = 'scheduled'
    and d.departs_at + make_interval(mins => p.a_min) > now()
    and ((d.departs_at + make_interval(mins => p.a_min)) at time zone 'Africa/Nairobi')::date = p_day
    and d.operator_id <> coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid)
    and (auth.uid() is null or not public.is_blocked_between(auth.uid(), d.operator_id))
    and public.transit_seats_left(d.id, p.a_seq, p.b_seq) > 0
  order by d.departs_at + make_interval(mins => p.a_min)
  limit 50
$$;

-- Books seats at the listed fare. This is the link-up: the fee is charged to both sides here.
-- Safe to retry with the same key: a retry returns the first booking and charges nothing more.
create or replace function public.book_transit(
  p_departure uuid, p_from int, p_to int, p_seats int, p_pay_both boolean, p_idempotency_key text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  d public.transit_departures;
  r public.transit_routes;
  a public.transit_stops;
  b public.transit_stops;
  v_existing uuid;
  v_fare bigint;
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in to book'; end if;
  select id into v_existing from public.transit_bookings where passenger_id = auth.uid() and idempotency_key = p_idempotency_key;
  if v_existing is not null then return v_existing; end if;

  -- Lock the departure so two bookings can't take the same seat.
  select * into d from public.transit_departures where id = p_departure for update;
  if d.id is null then raise exception 'Departure not found'; end if;
  if d.operator_id = auth.uid() then raise exception 'You can''t book your own departure'; end if;
  if public.is_blocked_between(auth.uid(), d.operator_id) then raise exception 'This departure isn''t available'; end if;
  select * into r from public.transit_routes where id = d.route_id;
  select * into a from public.transit_stops where route_id = r.id and seq = p_from;
  select * into b from public.transit_stops where route_id = r.id and seq = p_to;
  if a.route_id is null or b.route_id is null or p_to <= p_from then raise exception 'Choose where you board and where you get off'; end if;
  if d.status <> 'scheduled' or d.departs_at + make_interval(mins => a.minutes) <= now() then
    raise exception 'This departure has left or is no longer taking bookings';
  end if;
  if p_seats is null or p_seats not between 1 and 4 then raise exception 'Book 1 to 4 seats at a time'; end if;
  if public.transit_seats_left(d.id, p_from, p_to) < p_seats then
    raise exception 'Only % seats are left on this part of the route', greatest(public.transit_seats_left(d.id, p_from, p_to), 0)
      using hint = 'seats_gone';
  end if;

  v_fare := public.transit_fare(r.id, p_from, p_to);
  insert into public.transit_bookings (departure_id, passenger_id, from_seq, to_seq, from_name, to_name, board_at, seats,
                                       fare_minor, total_minor, currency, reference, idempotency_key)
  values (d.id, auth.uid(), p_from, p_to, a.name, b.name, d.departs_at + make_interval(mins => a.minutes), p_seats,
          v_fare, v_fare * p_seats, r.currency, upper(substr(md5(gen_random_uuid()::text), 1, 6)), p_idempotency_key)
  returning id into v_id;

  perform public.establish_connection('matatu', v_id, 'matatu', auth.uid(), d.operator_id, auth.uid(),
    case when p_pay_both then 'customer_pays_both' else 'each' end::public.connection_payer, r.country_code);

  insert into public.notifications (user_id, kind, data)
  values (d.operator_id, 'transit_booked', jsonb_build_object('to', 'operator', 'departure_id', d.id, 'transit_booking_id', v_id,
          'route', r.name, 'pickup', a.name, 'dropoff', b.name, 'seats', p_seats,
          'when', d.departs_at + make_interval(mins => a.minutes),
          'passenger_name', (select display_name from public.profiles where id = auth.uid())));
  return v_id;
end $$;

-- The passenger cancels before boarding time. Their fee is kept; the operator's comes back.
create or replace function public.cancel_transit_booking(p_booking uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  k public.transit_bookings;
  d public.transit_departures;
begin
  select * into k from public.transit_bookings where id = p_booking and passenger_id = auth.uid() for update;
  if k.id is null then raise exception 'Booking not found'; end if;
  if k.status = 'cancelled_by_passenger' then return; end if;
  if k.status <> 'confirmed' or k.board_at <= now() then raise exception 'This booking can no longer be cancelled'; end if;
  select * into d from public.transit_departures where id = k.departure_id;
  update public.transit_bookings set status = 'cancelled_by_passenger', cancelled_at = now(),
    cancel_reason = nullif(btrim(p_reason), '') where id = k.id;
  perform public.end_connection('matatu', k.id, 'customer', p_reason);
  insert into public.notifications (user_id, kind, data)
  values (d.operator_id, 'transit_booking_cancelled', jsonb_build_object('to', 'operator', 'departure_id', d.id,
          'transit_booking_id', k.id, 'pickup', k.from_name, 'dropoff', k.to_name, 'seats', k.seats, 'when', k.board_at,
          'passenger_name', (select display_name from public.profiles where id = auth.uid())));
end $$;

-- The operator cancels a departure. Every passenger is told and gets their fee back.
create or replace function public.cancel_transit_departure(p_departure uuid, p_reason text) returns int
language plpgsql security definer set search_path = public as $$
declare
  d public.transit_departures;
  k public.transit_bookings;
  r public.transit_routes;
  n int := 0;
begin
  select * into d from public.transit_departures where id = p_departure and operator_id = auth.uid() for update;
  if d.id is null then raise exception 'Departure not found'; end if;
  if d.status = 'cancelled' then return 0; end if;
  if d.status <> 'scheduled' then raise exception 'This departure has already left'; end if;
  if coalesce(char_length(btrim(p_reason)), 0) < 3 then raise exception 'Tell passengers why it is cancelled'; end if;
  select * into r from public.transit_routes where id = d.route_id;
  update public.transit_departures set status = 'cancelled', cancel_reason = btrim(p_reason) where id = d.id;
  for k in select * from public.transit_bookings where departure_id = d.id and status = 'confirmed' for update loop
    update public.transit_bookings set status = 'cancelled_by_operator', cancelled_at = now(), cancel_reason = btrim(p_reason)
     where id = k.id;
    perform public.end_connection('matatu', k.id, 'provider', p_reason);
    insert into public.notifications (user_id, kind, data)
    values (k.passenger_id, 'transit_cancelled', jsonb_build_object('to', 'passenger', 'transit_booking_id', k.id,
            'route', r.name, 'pickup', k.from_name, 'dropoff', k.to_name, 'when', k.board_at, 'reason', btrim(p_reason)));
    n := n + 1;
  end loop;
  return n;
end $$;

-- The crew marks the departure as left, then done.
create or replace function public.advance_transit_departure(p_departure uuid, p_to public.transit_departure_status) returns void
language plpgsql security definer set search_path = public as $$
declare d public.transit_departures;
begin
  select * into d from public.transit_departures where id = p_departure and operator_id = auth.uid() for update;
  if d.id is null then raise exception 'Departure not found'; end if;
  if d.status = p_to then return; end if;
  if p_to = 'departed' and d.status = 'scheduled' then
    if d.departs_at > now() + interval '30 minutes' then raise exception 'You can mark it as left from 30 minutes before departure'; end if;
    update public.transit_departures set status = 'departed' where id = d.id;
  elsif p_to = 'completed' and d.status in ('scheduled', 'departed') then
    if d.departs_at > now() then raise exception 'This departure hasn''t left yet'; end if;
    update public.transit_departures set status = 'completed' where id = d.id;
  else
    raise exception 'That step isn''t possible now';
  end if;
end $$;

-- The crew checks a passenger in, or records that they didn't come. A no-show keeps both fees: the
-- seat was held for them.
create or replace function public.mark_transit_booking(p_booking uuid, p_to public.transit_booking_status) returns void
language plpgsql security definer set search_path = public as $$
declare
  k public.transit_bookings;
  d public.transit_departures;
begin
  select * into k from public.transit_bookings where id = p_booking for update;
  select * into d from public.transit_departures where id = k.departure_id;
  if k.id is null or d.operator_id is distinct from auth.uid() then raise exception 'Booking not found'; end if;
  if p_to not in ('boarded', 'no_show') then raise exception 'Mark a passenger as boarded or not shown'; end if;
  if k.status = p_to then return; end if;
  if k.status not in ('confirmed', 'boarded', 'no_show') then raise exception 'This booking was cancelled'; end if;
  if now() < k.board_at - interval '60 minutes' then raise exception 'Check passengers in from an hour before they board'; end if;
  if p_to = 'no_show' and now() < k.board_at then raise exception 'Wait until boarding time before marking a no-show'; end if;
  update public.transit_bookings set status = p_to, boarded_at = case when p_to = 'boarded' then now() end where id = k.id;
end $$;

-- ---------------------------------------------------------------------------
-- What each side sees
-- ---------------------------------------------------------------------------

-- A ticket. Phone numbers and the plate are shown only to the booked passenger and the operator.
create or replace function public.transit_ticket(p_booking uuid)
returns table (booking_id uuid, status public.transit_booking_status, my_role text, reference text, seats int,
               fare_minor bigint, total_minor bigint, currency char(3), from_name text, to_name text, board_at timestamptz,
               route_name text, route_number text, kind text, operator_name text, operator_phone text, crew_phone text,
               passenger_name text, passenger_phone text, vehicle text, vehicle_category text, plate text,
               departure_id uuid, departure_status public.transit_departure_status, departs_at timestamptz,
               cancel_reason text, can_cancel boolean, fee_minor bigint, note text)
language sql stable security definer set search_path = public as $$
  select k.id, k.status, case auth.uid() when k.passenger_id then 'passenger' else 'operator' end, k.reference, k.seats,
    k.fare_minor, k.total_minor, k.currency, k.from_name, k.to_name, k.board_at,
    r.name, r.number, r.kind, o.display_name,
    case when k.status in ('confirmed', 'boarded') then o.phone end,
    case when k.status in ('confirmed', 'boarded') then d.crew_phone end,
    p.display_name, case when auth.uid() = d.operator_id and k.status in ('confirmed', 'boarded') then p.phone end,
    concat_ws(' ', v.colour, v.make, v.model), v.category, v.plate,
    d.id, d.status, d.departs_at, k.cancel_reason,
    auth.uid() = k.passenger_id and k.status = 'confirmed' and k.board_at > now(),
    coalesce((select c.customer_paid_minor from public.connections c where c.kind = 'matatu' and c.subject_id = k.id), 0),
    d.note
  from public.transit_bookings k
  join public.transit_departures d on d.id = k.departure_id
  join public.transit_routes r on r.id = d.route_id
  join public.profiles o on o.id = d.operator_id
  join public.profiles p on p.id = k.passenger_id
  join public.vehicles v on v.id = d.vehicle_id
  where k.id = p_booking and auth.uid() in (k.passenger_id, d.operator_id)
$$;

create or replace function public.my_transit_tickets()
returns table (booking_id uuid, status public.transit_booking_status, reference text, seats int, total_minor bigint,
               currency char(3), from_name text, to_name text, board_at timestamptz, route_name text, route_number text,
               kind text, operator_name text, departure_status public.transit_departure_status)
language sql stable security definer set search_path = public as $$
  select k.id, k.status, k.reference, k.seats, k.total_minor, k.currency, k.from_name, k.to_name, k.board_at,
    r.name, r.number, r.kind, o.display_name, d.status
  from public.transit_bookings k
  join public.transit_departures d on d.id = k.departure_id
  join public.transit_routes r on r.id = d.route_id
  join public.profiles o on o.id = d.operator_id
  where k.passenger_id = auth.uid()
  order by (k.status = 'confirmed' and k.board_at > now() - interval '2 hours') desc,
           case when k.board_at > now() then k.board_at end asc, k.board_at desc
  limit 100
$$;

-- The operator's routes with their stages.
create or replace function public.my_transit_routes()
returns table (route_id uuid, kind text, number text, name text, min_fare_minor bigint, currency char(3), active boolean,
               stops jsonb, upcoming int)
language sql stable security definer set search_path = public as $$
  select r.id, r.kind, r.number, r.name, r.min_fare_minor, r.currency, r.active,
    (select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'minutes', s.minutes, 'fare_minor', s.fare_minor,
              'lat', extensions.st_y(s.location::extensions.geometry), 'lng', extensions.st_x(s.location::extensions.geometry))
              order by s.seq) from public.transit_stops s where s.route_id = r.id),
    (select count(*)::int from public.transit_departures d where d.route_id = r.id and d.status = 'scheduled' and d.departs_at > now())
  from public.transit_routes r
  where r.operator_id = auth.uid()
  order by r.active desc, r.created_at desc
$$;

-- The operator's departures, current and upcoming first.
create or replace function public.my_transit_departures()
returns table (departure_id uuid, route_id uuid, route_name text, route_number text, kind text, departs_at timestamptz,
               arrives_at timestamptz, status public.transit_departure_status, seats_offered int, passengers int,
               bookings int, vehicle text, plate text)
language sql stable security definer set search_path = public as $$
  select d.id, r.id, r.name, r.number, r.kind, d.departs_at, d.arrives_at, d.status, d.seats_offered,
    coalesce((select sum(k.seats) from public.transit_bookings k where k.departure_id = d.id and k.status in ('confirmed', 'boarded', 'no_show')), 0)::int,
    (select count(*)::int from public.transit_bookings k where k.departure_id = d.id and k.status in ('confirmed', 'boarded', 'no_show')),
    concat_ws(' ', v.colour, v.make, v.model), v.plate
  from public.transit_departures d
  join public.transit_routes r on r.id = d.route_id
  join public.vehicles v on v.id = d.vehicle_id
  where d.operator_id = auth.uid() and d.arrives_at > now() - interval '7 days'
  order by (d.status in ('scheduled', 'departed') and d.arrives_at > now() - interval '2 hours') desc,
           case when d.arrives_at > now() - interval '2 hours' then d.departs_at end asc, d.departs_at desc
  limit 100
$$;

-- Who is booked on a departure, in boarding order, for the crew.
create or replace function public.transit_manifest(p_departure uuid)
returns table (booking_id uuid, status public.transit_booking_status, reference text, passenger_name text, passenger_phone text,
               seats int, from_name text, to_name text, board_at timestamptz, total_minor bigint)
language sql stable security definer set search_path = public as $$
  select k.id, k.status, k.reference, p.display_name, case when k.status in ('confirmed', 'boarded') then p.phone end,
    k.seats, k.from_name, k.to_name, k.board_at, k.total_minor
  from public.transit_bookings k
  join public.transit_departures d on d.id = k.departure_id
  join public.profiles p on p.id = k.passenger_id
  where k.departure_id = p_departure and d.operator_id = auth.uid()
  order by k.board_at, k.created_at
$$;

-- ---------------------------------------------------------------------------
-- Notifications, abuse checks and restrictions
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
  'cargo_collected', 'cargo_delivered', 'cargo_cancelled',
  'transit_booked', 'transit_booking_cancelled', 'transit_cancelled'));

-- An operator cancelling a whole departure counts once, not once per passenger.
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
    elsif new.kind = 'matatu' and new.status = 'cancelled_by_provider' then
      v_context := 'departure';
      v_other := null;
      select departure_id into v_context_id from public.transit_bookings where id = new.subject_id;
    end if;
    perform public.record_abuse_signal(v_who, 'cancel_after_reveal', v_other, v_context, coalesce(v_context_id, new.subject_id));
  end if;
  return new;
end $$;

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
    when 'transit_routes' then 'operator_id'
    when 'transit_departures' then 'operator_id'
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
create trigger transit_routes_refuse_if_restricted before insert on public.transit_routes
  for each row execute function public.refuse_if_restricted();
create trigger transit_departures_refuse_if_restricted before insert on public.transit_departures
  for each row execute function public.refuse_if_restricted();
create trigger transit_bookings_refuse_if_restricted before insert on public.transit_bookings
  for each row execute function public.refuse_if_restricted();

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.transit_routes enable row level security;
alter table public.transit_stops enable row level security;
alter table public.transit_departures enable row level security;
alter table public.transit_bookings enable row level security;

-- Routes, stages and timetables are public information, like a stage's fare board.
create policy "Anyone signed in reads active routes" on public.transit_routes for select to authenticated
  using (active or operator_id = auth.uid());
create policy "Anyone signed in reads stages" on public.transit_stops for select to authenticated using (true);
create policy "Operators read their departures" on public.transit_departures for select to authenticated
  using (operator_id = auth.uid());
create policy "Passengers and operators read a booking" on public.transit_bookings for select to authenticated
  using (passenger_id = auth.uid()
         or exists (select 1 from public.transit_departures d where d.id = departure_id and d.operator_id = auth.uid()));

grant select on public.transit_routes, public.transit_stops, public.transit_departures, public.transit_bookings to authenticated;

revoke execute on function
  public.is_psv(text), public.can_operate_transit(uuid), public.transit_fare(uuid, int, int),
  public.check_transit_stops(jsonb, bigint), public.create_transit_route(text, text, text, bigint, jsonb),
  public.create_return_route(uuid), public.set_transit_fares(uuid, bigint, bigint[]), public.set_transit_route_active(uuid, boolean),
  public.post_transit_departures(uuid, uuid, timestamptz, int, int, text, text), public.transit_seats_left(uuid, int, int),
  public.search_transit(double precision, double precision, double precision, double precision, date),
  public.book_transit(uuid, int, int, int, boolean, text), public.cancel_transit_booking(uuid, text),
  public.cancel_transit_departure(uuid, text), public.advance_transit_departure(uuid, public.transit_departure_status),
  public.mark_transit_booking(uuid, public.transit_booking_status), public.transit_ticket(uuid), public.my_transit_tickets(),
  public.my_transit_routes(), public.my_transit_departures(), public.transit_manifest(uuid)
  from public, anon;

grant execute on function
  public.is_psv(text), public.can_operate_transit(uuid), public.transit_fare(uuid, int, int),
  public.create_transit_route(text, text, text, bigint, jsonb),
  public.create_return_route(uuid), public.set_transit_fares(uuid, bigint, bigint[]), public.set_transit_route_active(uuid, boolean),
  public.post_transit_departures(uuid, uuid, timestamptz, int, int, text, text), public.transit_seats_left(uuid, int, int),
  public.search_transit(double precision, double precision, double precision, double precision, date),
  public.book_transit(uuid, int, int, int, boolean, text), public.cancel_transit_booking(uuid, text),
  public.cancel_transit_departure(uuid, text), public.advance_transit_departure(uuid, public.transit_departure_status),
  public.mark_transit_booking(uuid, public.transit_booking_status), public.transit_ticket(uuid), public.my_transit_tickets(),
  public.my_transit_routes(), public.my_transit_departures(), public.transit_manifest(uuid)
  to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.transit_bookings, public.transit_departures;
  end if;
end $$;
