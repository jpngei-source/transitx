-- Road help (ADR 0017): when something goes wrong on the road, find the nearest mechanic, spare parts
-- shop, towing, tyre repair, fuel station, hospital or ambulance.
--
-- James's rules (2026-12-05):
--   * Businesses list themselves for KSh 100 a month from their Sojona wallet. They pin their usual
--     location and add contacts. While the month is paid they are listed, even when offline.
--   * When a business is online, people see where it is right now before contacting it.
--   * The person who needs help pays KSh 20 to see contacts, charged at most once a day: one payment
--     opens every listing's contacts for 24 hours.
--   * Public emergency numbers (999, 112, Kenya Red Cross 1199) are shown free in the app, always.
--
-- Both prices are their own lines in the fee table, so the owner can change them on Fees & wallets.
-- Like every Sojona fee they are waived while fees are switched off.

alter table public.connection_fees drop constraint connection_fees_service_check;
alter table public.connection_fees add constraint connection_fees_service_check
  check (service in ('car', 'motorbike', 'tuktuk', 'ride_share', 'cargo', 'matatu', 'booking_link',
                     'road_help_listing', 'road_help_contacts'));
insert into public.connection_fees (country_code, service, fee_minor) values
  ('KE', 'road_help_listing', 10000),
  ('KE', 'road_help_contacts', 2000)
  on conflict (country_code, service) do nothing;

create table public.road_help_listings (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles (id) on delete cascade,
  country_code   char(2) not null references public.countries (code) default 'KE',
  category       text not null check (category in ('mechanic', 'spare_parts', 'towing', 'tyre_repair', 'fuel', 'hospital', 'ambulance')),
  name           text not null check (char_length(btrim(name)) between 2 and 80),
  phone          text not null check (phone ~ '^254[17][0-9]{8}$'),
  phone2         text check (phone2 is null or phone2 ~ '^254[17][0-9]{8}$'),
  location_name  text not null check (char_length(btrim(location_name)) between 1 and 120),
  location       extensions.geography(Point, 4326) not null,
  notes          text check (notes is null or char_length(notes) <= 200),
  hours          text check (hours is null or char_length(hours) <= 60),
  paid_until     timestamptz,
  online         boolean not null default false,
  live_point     extensions.geography(Point, 4326),
  live_at        timestamptz,
  active         boolean not null default true,
  hidden_by_admin boolean not null default false,
  created_at     timestamptz not null default now()
);
create index road_help_listings_location_idx on public.road_help_listings using gist (location);
create index road_help_listings_owner_idx on public.road_help_listings (owner_id);

-- Every road help charge, for the person's records and the owner's fee income report.
create table public.road_help_charges (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('listing', 'contacts')),
  listing_id  uuid references public.road_help_listings (id) on delete set null,
  fee_minor   bigint not null check (fee_minor >= 0),
  -- Contacts: open until this time. Listing: the listing's new paid-until time.
  valid_until timestamptz not null,
  created_at  timestamptz not null default now()
);
create index road_help_charges_user_idx on public.road_help_charges (user_id, kind, valid_until desc);

alter table public.road_help_listings enable row level security;
alter table public.road_help_charges enable row level security;
create policy "Businesses read their own listings" on public.road_help_listings for select to authenticated
  using (owner_id = auth.uid() or public.is_admin());
create policy "People read their own road help charges" on public.road_help_charges for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
grant select on public.road_help_listings, public.road_help_charges to authenticated;

-- A Kenyan mobile number typed any usual way (07.., 01.., +2547.., 2547..) as 2547XXXXXXXX, or null.
create or replace function public.road_help_phone(p text) returns text
language plpgsql immutable set search_path = public as $$
declare d text := regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g');
begin
  if d = '' then return null; end if;
  if d ~ '^0[17][0-9]{8}$' then return '254' || substr(d, 2); end if;
  if d ~ '^[17][0-9]{8}$' then return '254' || d; end if;
  if d ~ '^254[17][0-9]{8}$' then return d; end if;
  raise exception 'Enter a Kenyan mobile number, such as 0712 345 678';
end $$;

-- Add or change a listing. A new listing shows once its first month is paid.
create or replace function public.save_road_help_listing(
  p_id uuid, p_category text, p_name text, p_phone text, p_phone2 text,
  p_location_name text, p_lat double precision, p_lng double precision, p_notes text, p_hours text)
returns uuid language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); v_id uuid;
begin
  if uid is null then raise exception 'Sign in to list your business'; end if;
  if public.is_restricted(uid) then raise exception 'Your account is restricted for now' using hint = 'restricted'; end if;
  if p_category is null or p_category not in ('mechanic', 'spare_parts', 'towing', 'tyre_repair', 'fuel', 'hospital', 'ambulance') then
    raise exception 'Choose what kind of help you offer';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the business name'; end if;
  if public.road_help_phone(p_phone) is null then raise exception 'Enter a phone number people can call'; end if;
  if char_length(btrim(coalesce(p_location_name, ''))) = 0 then raise exception 'Pin where you usually are'; end if;
  if p_id is null then
    if (select count(*) from public.road_help_listings where owner_id = uid and active) >= 5 then
      raise exception 'You can list up to 5 businesses';
    end if;
    insert into public.road_help_listings (owner_id, category, name, phone, phone2, location_name, location, notes, hours)
    values (uid, p_category, btrim(p_name), public.road_help_phone(p_phone), public.road_help_phone(p_phone2),
            btrim(p_location_name), public.geo_point(p_lat, p_lng), nullif(btrim(p_notes), ''), nullif(btrim(p_hours), ''))
    returning id into v_id;
  else
    update public.road_help_listings set category = p_category, name = btrim(p_name), phone = public.road_help_phone(p_phone),
      phone2 = public.road_help_phone(p_phone2), location_name = btrim(p_location_name), location = public.geo_point(p_lat, p_lng),
      notes = nullif(btrim(p_notes), ''), hours = nullif(btrim(p_hours), ''), active = true
    where id = p_id and owner_id = uid
    returning id into v_id;
    if v_id is null then raise exception 'Listing not found'; end if;
  end if;
  return v_id;
end $$;

-- Take a listing down. Paid time is not refunded; listing it again uses what is left.
create or replace function public.remove_road_help_listing(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.road_help_listings set active = false, online = false where id = p_id and owner_id = auth.uid();
  if not found then raise exception 'Listing not found'; end if;
end $$;

-- Pay for 30 more days from the wallet. Up to about two months ahead.
create or replace function public.pay_road_help_listing(p_id uuid) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); l public.road_help_listings; v_fee bigint; v_until timestamptz;
begin
  select * into l from public.road_help_listings where id = p_id and owner_id = uid and active for update;
  if l.id is null then raise exception 'Listing not found'; end if;
  if public.is_restricted(uid) then raise exception 'Your account is restricted for now' using hint = 'restricted'; end if;
  if l.paid_until > now() + interval '35 days' then raise exception 'This listing is already paid well ahead'; end if;
  v_fee := public.connection_fee('road_help_listing', l.country_code);
  v_until := greatest(coalesce(l.paid_until, now()), now()) + interval '30 days';
  if v_fee > 0 then
    perform 1 from public.wallets where user_id = uid for update;
    if public.wallet_balance(uid) < v_fee then
      raise exception 'Top up your wallet to pay for the listing' using hint = 'fee_short';
    end if;
    perform public.wallet_post(uid, 'connection_fee', -v_fee, 'RHL', 'Road help listing, 30 days: ' || l.name);
  end if;
  update public.road_help_listings set paid_until = v_until where id = l.id;
  insert into public.road_help_charges (user_id, kind, listing_id, fee_minor, valid_until) values (uid, 'listing', l.id, v_fee, v_until);
  return v_until;
end $$;

-- Go online or offline, and send the current position while online. Applies to all the business's listings.
create or replace function public.road_help_presence(p_online boolean, p_lat double precision default null, p_lng double precision default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_online and (p_lat is null or p_lng is null) then raise exception 'Turn on location to show where you are'; end if;
  update public.road_help_listings
     set online = p_online,
         live_point = case when p_online then public.geo_point(p_lat, p_lng) else null end,
         live_at = case when p_online then now() else null end
   where owner_id = auth.uid() and active;
  get diagnostics n = row_count;
  return n;
end $$;

-- Contacts are open to someone who paid in the last 24 hours (or to everyone while fees are off).
create or replace function public.road_help_unlocked_until(p_user uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select max(valid_until) from public.road_help_charges where user_id = p_user and kind = 'contacts' and valid_until > now()
$$;

-- Pay KSh 20 to see contacts for 24 hours. Paying again while already open charges nothing.
create or replace function public.unlock_road_help() returns timestamptz
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); v_fee bigint; v_until timestamptz;
begin
  if uid is null then raise exception 'Sign in to see contacts'; end if;
  perform pg_advisory_xact_lock(hashtext('road_help_unlock:' || uid::text));
  v_until := public.road_help_unlocked_until(uid);
  if v_until is not null then return v_until; end if;
  v_fee := public.connection_fee('road_help_contacts');
  v_until := now() + interval '24 hours';
  if v_fee > 0 then
    perform 1 from public.wallets where user_id = uid for update;
    if public.wallet_balance(uid) < v_fee then
      raise exception 'Top up your wallet to see contacts' using hint = 'fee_short';
    end if;
    perform public.wallet_post(uid, 'connection_fee', -v_fee, 'RHC', 'Road help contacts for 24 hours');
  end if;
  insert into public.road_help_charges (user_id, kind, fee_minor, valid_until) values (uid, 'contacts', v_fee, v_until);
  return v_until;
end $$;

-- What the person pays and whether contacts are open now.
create or replace function public.road_help_access()
returns table (unlocked_until timestamptz, contacts_fee_minor bigint, listing_fee_minor bigint, fee_ready boolean)
language sql stable security definer set search_path = public as $$
  select public.road_help_unlocked_until(auth.uid()), public.connection_fee('road_help_contacts'),
         public.connection_fee('road_help_listing'), public.fee_ready(auth.uid(), 'road_help_contacts')
$$;

-- Paid listings near a spot, nearest first. Businesses online in the last 15 minutes show where they
-- are now and are measured from there. Phone numbers only once contacts are open (or for your own).
create or replace function public.road_help_near(
  p_lat double precision, p_lng double precision, p_category text default null, p_radius_km int default 50)
returns table (listing_id uuid, category text, name text, location_name text, lat double precision, lng double precision,
               distance_m int, notes text, hours text, online boolean, live_lat double precision, live_lng double precision,
               seen_seconds int, phone text, phone2 text, mine boolean)
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  here extensions.geography := public.geo_point(p_lat, p_lng);
  open_ boolean := public.road_help_unlocked_until(auth.uid()) is not null;
begin
  if uid is null then raise exception 'Sign in to find road help'; end if;
  return query
    with l as (
      select x.*, (x.online and x.live_at > now() - interval '15 minutes') as live
      from public.road_help_listings x
      where x.active and not x.hidden_by_admin and x.paid_until > now()
        and (p_category is null or x.category = p_category)
        and st_dwithin(x.location, here, least(greatest(coalesce(p_radius_km, 50), 1), 300) * 1000)
        and not public.is_blocked_between(uid, x.owner_id)
    )
    select l.id, l.category, l.name, l.location_name,
      st_y(l.location::geometry), st_x(l.location::geometry),
      round(st_distance(case when l.live then l.live_point else l.location end, here))::int,
      l.notes, l.hours, l.live,
      case when l.live then st_y(l.live_point::geometry) end, case when l.live then st_x(l.live_point::geometry) end,
      case when l.live then extract(epoch from now() - l.live_at)::int end,
      case when open_ or l.owner_id = uid then l.phone end,
      case when open_ or l.owner_id = uid then l.phone2 end,
      l.owner_id = uid
    from l
    order by st_distance(case when l.live then l.live_point else l.location end, here)
    limit 60;
end $$;

-- A business's own listings with their paid-until dates.
create or replace function public.my_road_help_listings()
returns table (listing_id uuid, category text, name text, phone text, phone2 text, location_name text,
               lat double precision, lng double precision, notes text, hours text, paid_until timestamptz,
               online boolean, hidden_by_admin boolean)
language sql stable security definer set search_path = public, extensions as $$
  select id, category, name, phone, phone2, location_name, st_y(location::geometry), st_x(location::geometry),
         notes, hours, paid_until, online, hidden_by_admin
  from public.road_help_listings where owner_id = auth.uid() and active
  order by created_at
$$;

-- Administrators can hide a listing that is fake or abusive (and show it again).
create or replace function public.admin_hide_road_help(p_id uuid, p_hidden boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  update public.road_help_listings set hidden_by_admin = p_hidden, online = online and not p_hidden where id = p_id;
  if not found then raise exception 'Listing not found'; end if;
  perform public.write_audit(case when p_hidden then 'road_help.hidden' else 'road_help.shown' end, 'road_help_listings', p_id::text,
                             jsonb_build_object('reason', p_reason));
end $$;

-- Fee income reports include road help as two lines of their own.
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
      union all
      select 'road_help_' || h.kind, count(*)::bigint, sum(h.fee_minor)::bigint, 0::bigint, sum(h.fee_minor)::bigint
      from public.road_help_charges h
      where h.created_at >= p_from and h.created_at < p_to and h.fee_minor > 0
      group by h.kind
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
      union all
      select (h.created_at at time zone 'Africa/Nairobi')::date, h.fee_minor from public.road_help_charges h where h.fee_minor > 0
    )
    select days.d, count(m.d)::bigint, coalesce(sum(m.amount), 0)::bigint
    from days
    left join money m on m.d = days.d
    group by days.d
    order by days.d;
end $$;

revoke execute on function
  public.save_road_help_listing(uuid, text, text, text, text, text, double precision, double precision, text, text),
  public.remove_road_help_listing(uuid), public.pay_road_help_listing(uuid),
  public.road_help_presence(boolean, double precision, double precision),
  public.road_help_unlocked_until(uuid), public.unlock_road_help(), public.road_help_access(),
  public.road_help_near(double precision, double precision, text, int), public.my_road_help_listings(),
  public.admin_hide_road_help(uuid, boolean, text)
  from public, anon;
grant execute on function
  public.save_road_help_listing(uuid, text, text, text, text, text, double precision, double precision, text, text),
  public.remove_road_help_listing(uuid), public.pay_road_help_listing(uuid),
  public.road_help_presence(boolean, double precision, double precision),
  public.unlock_road_help(), public.road_help_access(),
  public.road_help_near(double precision, double precision, text, int), public.my_road_help_listings(),
  public.admin_hide_road_help(uuid, boolean, text)
  to authenticated;
