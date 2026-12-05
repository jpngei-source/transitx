-- Bus company booking links (James, 2026-12-05): some bus companies will use Sojona to find
-- passengers but book them on their own official booking systems. An operator can add one https
-- link per route; passengers then see "Book on the operator's site" next to booking in Sojona.
--
-- Fee (James, 2026-12-05): the company pays KSh 5 for every passenger click on its link, whether or
-- not the passenger then buys a ticket. The passenger is never charged. A second tap by the same
-- passenger on the same route within 10 minutes counts as the same click (double taps, going back
-- and forth). Companies see who keeps clicking without buying and can block them. While the
-- company's wallet can't cover the fee, searches leave the link out. Buses that keep all bookings
-- inside Sojona pay the usual matatu & bus fee, KSh 10 each side.

-- The link fee is its own line in the fee table, so the owner can change it on Fees & wallets.
alter table public.connection_fees drop constraint connection_fees_service_check;
alter table public.connection_fees add constraint connection_fees_service_check
  check (service in ('car', 'motorbike', 'tuktuk', 'ride_share', 'cargo', 'matatu', 'booking_link'));
insert into public.connection_fees (country_code, service, fee_minor) values ('KE', 'booking_link', 500)
  on conflict (country_code, service) do nothing;

alter table public.transit_routes
  add column booking_url text
    check (booking_url is null or (char_length(booking_url) <= 300 and booking_url ~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[^[:space:]]*)?$'));

-- The route's operator sets or clears the link. Only secure (https) web addresses are accepted.
create or replace function public.set_transit_booking_link(p_route uuid, p_url text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_url text := nullif(btrim(p_url), '');
begin
  if v_url is not null and v_url !~* '^https://' then
    raise exception 'Use a secure web address that starts with https://';
  end if;
  if v_url is not null and (char_length(v_url) > 300 or v_url !~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[^[:space:]]*)?$') then
    raise exception 'That web address does not look right';
  end if;
  update public.transit_routes set booking_url = v_url where id = p_route and operator_id = auth.uid();
  if not found then raise exception 'Route not found'; end if;
  return v_url;
end $$;

revoke execute on function public.set_transit_booking_link(uuid, text) from public, anon;
grant execute on function public.set_transit_booking_link(uuid, text) to authenticated;

-- Searches and the operator's own route list now carry the link (a new column means a new function).
drop function public.search_transit(double precision, double precision, double precision, double precision, date);
create or replace function public.search_transit(
  p_from_lat double precision, p_from_lng double precision, p_to_lat double precision, p_to_lng double precision, p_day date)
returns table (departure_id uuid, route_id uuid, kind text, number text, route_name text, operator_name text,
               operator_rating numeric, operator_ratings int,
               from_seq int, to_seq int, from_name text, to_name text, board_at timestamptz, alight_at timestamptz,
               fare_minor bigint, currency char(3), seats_left int, vehicle text, vehicle_category text,
               walk_from_m int, walk_to_m int, note text, fee_minor bigint, operator_fee_ready boolean, booking_url text)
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
    public.connection_fee('matatu', r.country_code), public.fee_ready(d.operator_id, 'matatu'),
    case when public.fee_ready(d.operator_id, 'booking_link') then r.booking_url end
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

drop function public.my_transit_routes();
create or replace function public.my_transit_routes()
returns table (route_id uuid, kind text, number text, name text, min_fare_minor bigint, currency char(3), active boolean,
               stops jsonb, upcoming int, booking_url text)
language sql stable security definer set search_path = public as $$
  select r.id, r.kind, r.number, r.name, r.min_fare_minor, r.currency, r.active,
    (select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'minutes', s.minutes, 'fare_minor', s.fare_minor,
              'lat', extensions.st_y(s.location::extensions.geometry), 'lng', extensions.st_x(s.location::extensions.geometry))
              order by s.seq) from public.transit_stops s where s.route_id = r.id),
    (select count(*)::int from public.transit_departures d where d.route_id = r.id and d.status = 'scheduled' and d.departs_at > now()),
    r.booking_url
  from public.transit_routes r
  where r.operator_id = auth.uid()
  order by r.active desc, r.created_at desc
$$;

revoke execute on function public.search_transit(double precision, double precision, double precision, double precision, date),
  public.my_transit_routes() from public, anon;
grant execute on function public.search_transit(double precision, double precision, double precision, double precision, date),
  public.my_transit_routes() to authenticated;

-- Every charged click on a company's booking link.
create table public.transit_link_opens (
  id            uuid primary key default gen_random_uuid(),
  route_id      uuid not null references public.transit_routes (id),
  operator_id   uuid not null references public.profiles (id),
  passenger_id  uuid not null references public.profiles (id),
  fee_minor     bigint not null check (fee_minor >= 0),
  opened_at     timestamptz not null default now()
);
create index transit_link_opens_recent_idx on public.transit_link_opens (route_id, passenger_id, opened_at desc);
create index transit_link_opens_operator_idx on public.transit_link_opens (operator_id, opened_at desc);
alter table public.transit_link_opens enable row level security;
create policy transit_link_opens_own on public.transit_link_opens for select
  using (passenger_id = auth.uid() or operator_id = auth.uid());

-- A passenger opens a route's booking link: charges the company KSh 5 (the 'booking_link' fee) and returns the link.
create or replace function public.open_transit_booking_link(p_route uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.transit_routes;
  v_fee bigint;
begin
  if uid is null then raise exception 'Sign in to book'; end if;
  select * into r from public.transit_routes where id = p_route;
  if r.id is null or not r.active or r.booking_url is null then raise exception 'This route has no booking link'; end if;
  if r.operator_id = uid then return r.booking_url; end if;
  if public.is_blocked_between(uid, r.operator_id) then raise exception 'This route isn''t available'; end if;
  -- A repeat tap within 10 minutes is the same visit.
  if exists (select 1 from public.transit_link_opens
              where route_id = r.id and passenger_id = uid and opened_at > now() - interval '10 minutes') then
    return r.booking_url;
  end if;
  v_fee := public.connection_fee('booking_link', r.country_code);
  if v_fee > 0 then
    perform 1 from public.wallets where user_id = r.operator_id for update;
    if public.wallet_balance(r.operator_id) < v_fee then
      raise exception 'This operator can''t take bookings on its own site right now. Book in Sojona instead.' using hint = 'operator_short';
    end if;
    perform public.wallet_post(r.operator_id, 'connection_fee', -v_fee, 'LNK',
      'Passenger sent to your booking site: ' || r.name);
  end if;
  insert into public.transit_link_opens (route_id, operator_id, passenger_id, fee_minor) values (r.id, r.operator_id, uid, v_fee);
  return r.booking_url;
end $$;

-- For the company: who opened its links lately, how often, what it cost, and whether they bought a
-- ticket in Sojona, so it can block people who keep clicking without buying. Contacts are masked.
create or replace function public.my_transit_link_clicks(p_days int default 30)
returns table (passenger_id uuid, name text, contact text, clicks int, cost_minor bigint, tickets int,
               last_opened_at timestamptz, blocked boolean)
language sql stable security definer set search_path = public as $$
  with mine as (
    select o.passenger_id, count(*)::int clicks, sum(o.fee_minor)::bigint cost, max(o.opened_at) last_at
    from public.transit_link_opens o
    where o.operator_id = auth.uid() and o.opened_at > now() - make_interval(days => least(greatest(p_days, 1), 365))
    group by o.passenger_id
  )
  select m.passenger_id, p.display_name,
    case when p.phone is not null then '0' || substr(p.phone, 4, 3) || ' *** ' || right(p.phone, 3)
         when p.email is not null then left(p.email, 2) || '***@' || split_part(p.email, '@', 2) end,
    m.clicks, m.cost,
    (select count(*)::int from public.transit_bookings k join public.transit_departures d on d.id = k.departure_id
      where k.passenger_id = m.passenger_id and d.operator_id = auth.uid()),
    m.last_at,
    exists (select 1 from public.user_blocks b where b.blocker_id = auth.uid() and b.blocked_id = m.passenger_id)
  from mine m
  join public.profiles p on p.id = m.passenger_id
  order by m.clicks desc, m.last_at desc
  limit 100
$$;

revoke execute on function public.open_transit_booking_link(uuid), public.my_transit_link_clicks(int) from public, anon;
grant execute on function public.open_transit_booking_link(uuid), public.my_transit_link_clicks(int) to authenticated;

-- Fee income reports include booking-link fees as their own line ('booking_link'), so they never
-- look like missing money: they have no connection row because the trip is booked elsewhere.
create or replace function public.fee_revenue(p_from timestamptz, p_to timestamptz)
returns table (service text, connections bigint, charged_minor bigint, refunded_minor bigint, net_minor bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    select x.service, x.n, x.charged, x.refunded, x.net from (
      select c.service, count(*)::bigint n,
        sum(c.customer_paid_minor + c.provider_paid_minor)::bigint charged,
        sum(c.refunded_minor)::bigint refunded,
        sum(c.customer_paid_minor + c.provider_paid_minor - c.refunded_minor)::bigint net
      from public.connections c
      where c.established_at >= p_from and c.established_at < p_to
      group by c.service
      union all
      select 'booking_link', count(*)::bigint, sum(o.fee_minor)::bigint, 0::bigint, sum(o.fee_minor)::bigint
      from public.transit_link_opens o
      where o.opened_at >= p_from and o.opened_at < p_to and o.fee_minor > 0
      having count(*) > 0
    ) x
    order by x.service;
end $$;

create or replace function public.fee_revenue_daily(p_days int default 30)
returns table (day date, connections bigint, net_minor bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    with days as (
      select generate_series(((now() at time zone 'Africa/Nairobi')::date - (least(greatest(p_days, 1), 366) - 1)),
                             (now() at time zone 'Africa/Nairobi')::date, interval '1 day')::date as d
    ), money as (
      select (c.established_at at time zone 'Africa/Nairobi')::date d, c.customer_paid_minor + c.provider_paid_minor - c.refunded_minor amount
        from public.connections c
      union all
      select (o.opened_at at time zone 'Africa/Nairobi')::date, o.fee_minor from public.transit_link_opens o where o.fee_minor > 0
    )
    select days.d, count(m.d)::bigint, coalesce(sum(m.amount), 0)::bigint
    from days
    left join money m on m.d = days.d
    group by days.d
    order by days.d;
end $$;
