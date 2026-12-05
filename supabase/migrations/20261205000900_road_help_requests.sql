-- Road help requests (ADR 0017 update). James, 2026-12-05 11:43 EAT:
--
--   * Besides searching the directory, a person in trouble can post "I need help": what kind, where
--     they are, a short note. Businesses that offer that kind of help nearby can find the request
--     (and get an inbox message) and offer to help.
--   * The person picks an offer. On that match both sides pay, both or neither:
--       - the person in trouble pays the Road help contacts fee (KSh 20). If they already paid it in
--         the last 24 hours they pay nothing more, and paying here also opens the directory's
--         contacts for 24 hours, so they still pay at most once a day;
--       - a business whose listing is paid for the month pays nothing; a business that hasn't paid
--         the month pays KSh 20 for that match.
--   * After the match each side sees the other's phone number. Before it, numbers stay hidden.
--
-- A request lasts 3 hours, and a person has one open request at a time. Like every Sojona fee,
-- charges are waived while fees are switched off.

alter table public.road_help_charges drop constraint road_help_charges_kind_check;
alter table public.road_help_charges add constraint road_help_charges_kind_check
  check (kind in ('listing', 'contacts', 'match'));

create table public.road_help_requests (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles (id) on delete cascade,
  category       text not null check (category in ('mechanic', 'spare_parts', 'towing', 'tyre_repair', 'fuel', 'hospital', 'ambulance')),
  note           text check (note is null or char_length(note) <= 200),
  location_name  text check (location_name is null or char_length(location_name) <= 120),
  location       extensions.geography(Point, 4326) not null,
  status         text not null default 'open' check (status in ('open', 'matched', 'cancelled')),
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '3 hours',
  matched_at     timestamptz
);
create index road_help_requests_location_idx on public.road_help_requests using gist (location) where status = 'open';
create index road_help_requests_user_idx on public.road_help_requests (user_id, created_at desc);

create table public.road_help_offers (
  id                  uuid primary key default gen_random_uuid(),
  request_id          uuid not null references public.road_help_requests (id) on delete cascade,
  listing_id          uuid not null references public.road_help_listings (id) on delete cascade,
  provider_id         uuid not null references public.profiles (id) on delete cascade,
  status              text not null default 'offered' check (status in ('offered', 'accepted', 'not_chosen', 'withdrawn')),
  seeker_fee_minor    bigint,
  provider_fee_minor  bigint,
  created_at          timestamptz not null default now(),
  accepted_at         timestamptz,
  unique (request_id, provider_id)
);
create index road_help_offers_provider_idx on public.road_help_offers (provider_id, created_at desc);

alter table public.road_help_requests enable row level security;
alter table public.road_help_offers enable row level security;
create policy "People read their own help requests" on public.road_help_requests for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "Each side reads its offers" on public.road_help_offers for select to authenticated
  using (provider_id = auth.uid() or public.is_admin()
         or exists (select 1 from public.road_help_requests r where r.id = request_id and r.user_id = auth.uid()));
grant select on public.road_help_requests, public.road_help_offers to authenticated;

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
  'transit_booked', 'transit_booking_cancelled', 'transit_cancelled',
  'topup_rejected',
  'road_help_requested', 'road_help_offered', 'road_help_matched'));

-- What a business pays for one match: nothing while one of its listings of that kind is paid up.
create or replace function public.road_help_provider_fee(p_listing uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select case when l.paid_until > now() then 0::bigint else public.connection_fee('road_help_contacts', l.country_code) end
  from public.road_help_listings l where l.id = p_listing
$$;

-- Post "I need help". Replaces the person's earlier open request, and tells up to 20 businesses of
-- that kind within 30 km (paid or not; unpaid ones pay per match).
create or replace function public.request_road_help(p_category text, p_lat double precision, p_lng double precision,
                                                    p_location_name text default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  here extensions.geography := public.geo_point(p_lat, p_lng);
  v_id uuid;
  v_name text := (select display_name from public.profiles where id = auth.uid());
begin
  if uid is null then raise exception 'Sign in to ask for help'; end if;
  if public.is_restricted(uid) then raise exception 'Your account is restricted for now' using hint = 'restricted'; end if;
  if p_category is null or p_category not in ('mechanic', 'spare_parts', 'towing', 'tyre_repair', 'fuel', 'hospital', 'ambulance') then
    raise exception 'Choose what kind of help you need';
  end if;
  if (select count(*) from public.road_help_requests where user_id = uid and created_at > now() - interval '1 hour') >= 6 then
    raise exception 'You have asked for help many times in the last hour. Please call a business directly or an emergency number.';
  end if;
  update public.road_help_requests set status = 'cancelled' where user_id = uid and status = 'open';
  update public.road_help_offers o set status = 'withdrawn'
    from public.road_help_requests r where r.id = o.request_id and r.user_id = uid and r.status = 'cancelled' and o.status = 'offered';
  insert into public.road_help_requests (user_id, category, note, location_name, location)
  values (uid, p_category, nullif(btrim(p_note), ''), nullif(btrim(p_location_name), ''), here)
  returning id into v_id;

  insert into public.notifications (user_id, kind, data)
  select n.owner_id, 'road_help_requested', jsonb_build_object('to', 'provider', 'road_help_request_id', v_id, 'category', p_category,
           'name', v_name, 'place', nullif(btrim(p_location_name), ''), 'distance_m', n.d, 'note', nullif(btrim(p_note), ''))
  from (
    select distinct on (l.owner_id) l.owner_id, round(st_distance(l.location, here))::int d
    from public.road_help_listings l
    where l.active and not l.hidden_by_admin and l.category = p_category and l.owner_id <> uid
      and st_dwithin(l.location, here, 30000)
      and not public.is_blocked_between(uid, l.owner_id) and not public.is_restricted(l.owner_id)
    order by l.owner_id, st_distance(l.location, here)
  ) n
  order by n.d
  limit 20;
  return v_id;
end $$;

create or replace function public.cancel_road_help_request(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.road_help_requests set status = 'cancelled' where id = p_id and user_id = auth.uid() and status = 'open';
  if not found then raise exception 'There is no open request to cancel'; end if;
  update public.road_help_offers set status = 'withdrawn' where request_id = p_id and status = 'offered';
end $$;

-- For a business: open requests near its listings that match the kinds of help it offers, nearest first.
create or replace function public.road_help_requests_near(p_radius_km int default 50)
returns table (request_id uuid, category text, note text, location_name text, lat double precision, lng double precision,
               distance_m int, created_at timestamptz, expires_at timestamptz, requester_name text,
               listing_id uuid, listing_name text, match_fee_minor bigint, my_offer text, requester_phone text)
language plpgsql stable security definer set search_path = public, extensions as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in to see requests'; end if;
  return query
    select distinct on (r.id) r.id, r.category, r.note, r.location_name,
      st_y(r.location::geometry), st_x(r.location::geometry),
      round(st_distance(case when l.online and l.live_at > now() - interval '15 minutes' then l.live_point else l.location end, r.location))::int,
      r.created_at, r.expires_at, p.display_name,
      l.id, l.name, public.road_help_provider_fee(l.id), o.status,
      case when o.status = 'accepted' then p.phone end
    from public.road_help_requests r
    join public.profiles p on p.id = r.user_id
    join public.road_help_listings l on l.owner_id = uid and l.active and not l.hidden_by_admin and l.category = r.category
    left join public.road_help_offers o on o.request_id = r.id and o.provider_id = uid
    where r.user_id <> uid
      and ((r.status = 'open' and r.expires_at > now()) or o.status = 'accepted' and r.matched_at > now() - interval '24 hours')
      and st_dwithin(l.location, r.location, least(greatest(coalesce(p_radius_km, 50), 1), 300) * 1000)
      and not public.is_blocked_between(uid, r.user_id)
    order by r.id, st_distance(l.location, r.location);
end $$;

-- A business offers to help. Checked early so a business that would have to pay but can't learns now.
create or replace function public.offer_road_help(p_request uuid, p_listing uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r public.road_help_requests;
  l public.road_help_listings;
  v_id uuid;
begin
  if public.is_restricted(uid) then raise exception 'Your account is restricted for now' using hint = 'restricted'; end if;
  select * into l from public.road_help_listings where id = p_listing and owner_id = uid and active and not hidden_by_admin;
  if l.id is null then raise exception 'Listing not found'; end if;
  select * into r from public.road_help_requests where id = p_request for update;
  if r.id is null or r.status <> 'open' or r.expires_at <= now() then raise exception 'This request is no longer open'; end if;
  if r.user_id = uid then raise exception 'You can''t offer help on your own request'; end if;
  if r.category <> l.category then raise exception 'This request is for a different kind of help'; end if;
  if public.is_blocked_between(uid, r.user_id) then raise exception 'This request is no longer open'; end if;
  if public.wallet_balance(uid) < public.road_help_provider_fee(l.id) then
    raise exception 'Top up your wallet: you pay the fee if they choose you, because your listing isn''t paid this month'
      using hint = 'fee_short';
  end if;
  insert into public.road_help_offers (request_id, listing_id, provider_id) values (r.id, l.id, uid)
  on conflict (request_id, provider_id) do update set status = 'offered', listing_id = excluded.listing_id
    where road_help_offers.status = 'withdrawn'
  returning id into v_id;
  if v_id is null then raise exception 'You have already offered to help'; end if;
  insert into public.notifications (user_id, kind, data)
  values (r.user_id, 'road_help_offered', jsonb_build_object('to', 'requester', 'road_help_request_id', r.id,
          'provider_name', l.name, 'category', l.category));
  return v_id;
end $$;

-- A business takes back an offer the person hasn't chosen yet.
create or replace function public.withdraw_road_help_offer(p_request uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.road_help_offers set status = 'withdrawn' where request_id = p_request and provider_id = auth.uid() and status = 'offered';
  if not found then raise exception 'There is no offer to take back'; end if;
end $$;

-- The person picks an offer: both fees are charged together (or neither), the request closes and each
-- side gets the other's number.
create or replace function public.accept_road_help_offer(p_offer uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  o public.road_help_offers;
  r public.road_help_requests;
  l public.road_help_listings;
  v_seeker_fee bigint := 0;
  v_provider_fee bigint;
  v_open_until timestamptz;
  v_label text;
begin
  select * into o from public.road_help_offers where id = p_offer for update;
  if o.id is null then raise exception 'Offer not found'; end if;
  select * into r from public.road_help_requests where id = o.request_id for update;
  if r.user_id is distinct from uid then raise exception 'Offer not found'; end if;
  if r.status <> 'open' or r.expires_at <= now() then raise exception 'This request is no longer open'; end if;
  if o.status <> 'offered' then raise exception 'This business has taken back its offer'; end if;
  if public.is_restricted(uid) then raise exception 'Your account is restricted for now' using hint = 'restricted'; end if;
  select * into l from public.road_help_listings where id = o.listing_id;
  if l.id is null or not l.active or l.hidden_by_admin or public.is_restricted(o.provider_id) then
    raise exception 'This business can''t take requests right now';
  end if;

  perform pg_advisory_xact_lock(hashtext('road_help_unlock:' || uid::text));
  v_open_until := public.road_help_unlocked_until(uid);
  if v_open_until is null then v_seeker_fee := public.connection_fee('road_help_contacts', l.country_code); end if;
  v_provider_fee := public.road_help_provider_fee(l.id);

  -- Lock both wallets in a fixed order, then check both before charging either.
  perform 1 from public.wallets where user_id in (uid, o.provider_id) order by user_id for update;
  if v_seeker_fee > 0 and public.wallet_balance(uid) < v_seeker_fee then
    raise exception 'Top up your wallet to connect with this business' using hint = 'fee_short';
  end if;
  if v_provider_fee > 0 and public.wallet_balance(o.provider_id) < v_provider_fee then
    raise exception 'This business can''t pay its fee right now. Choose another offer or call a business from the list.'
      using hint = 'provider_short';
  end if;

  v_label := (select display_name from public.profiles where id = uid);
  if v_seeker_fee > 0 then
    perform public.wallet_post(uid, 'connection_fee', -v_seeker_fee, 'RHC', 'Road help: connected with ' || l.name);
  end if;
  if v_open_until is null then
    insert into public.road_help_charges (user_id, kind, listing_id, fee_minor, valid_until)
    values (uid, 'contacts', l.id, v_seeker_fee, now() + interval '24 hours');
  end if;
  if v_provider_fee > 0 then
    perform public.wallet_post(o.provider_id, 'connection_fee', -v_provider_fee, 'RHM', 'Road help: connected with ' || coalesce(v_label, 'a customer'));
  end if;
  insert into public.road_help_charges (user_id, kind, listing_id, fee_minor, valid_until)
  values (o.provider_id, 'match', l.id, v_provider_fee, now());

  update public.road_help_offers set status = 'accepted', accepted_at = now(),
         seeker_fee_minor = v_seeker_fee, provider_fee_minor = v_provider_fee where id = o.id;
  update public.road_help_offers set status = 'not_chosen' where request_id = r.id and id <> o.id and status = 'offered';
  update public.road_help_requests set status = 'matched', matched_at = now() where id = r.id;

  insert into public.notifications (user_id, kind, data)
  values (o.provider_id, 'road_help_matched', jsonb_build_object('to', 'provider', 'road_help_request_id', r.id,
          'name', v_label, 'phone', (select phone from public.profiles where id = uid), 'place', r.location_name,
          'category', r.category, 'amount_minor', v_provider_fee));
end $$;

-- For the person in trouble: their latest request (open, or matched in the last 24 hours) and its offers.
-- Phone numbers only for the chosen business.
create or replace function public.my_road_help_request()
returns table (request_id uuid, category text, note text, location_name text, status text, created_at timestamptz,
               expires_at timestamptz, offer_id uuid, offer_status text, listing_name text, listing_category text,
               distance_m int, online boolean, paid_listing boolean, phone text, phone2 text,
               lat double precision, lng double precision)
language sql stable security definer set search_path = public, extensions as $$
  with r as (
    select * from public.road_help_requests x
    where x.user_id = auth.uid()
      and ((x.status = 'open' and x.expires_at > now()) or (x.status = 'matched' and x.matched_at > now() - interval '24 hours'))
    order by x.created_at desc limit 1
  )
  select r.id, r.category, r.note, r.location_name, r.status, r.created_at, r.expires_at,
    o.id, o.status, l.name, l.category,
    round(st_distance(case when l.online and l.live_at > now() - interval '15 minutes' then l.live_point else l.location end, r.location))::int,
    (l.online and l.live_at > now() - interval '15 minutes'),
    l.paid_until > now(),
    case when o.status = 'accepted' then l.phone end,
    case when o.status = 'accepted' then l.phone2 end,
    case when o.status = 'accepted' then st_y(coalesce(case when l.online and l.live_at > now() - interval '15 minutes' then l.live_point end, l.location)::geometry) end,
    case when o.status = 'accepted' then st_x(coalesce(case when l.online and l.live_at > now() - interval '15 minutes' then l.live_point end, l.location)::geometry) end
  from r
  left join public.road_help_offers o on o.request_id = r.id and o.status in ('offered', 'accepted')
  left join public.road_help_listings l on l.id = o.listing_id
  order by (o.status = 'accepted') desc nulls last, 12 nulls last
$$;

revoke execute on function
  public.road_help_provider_fee(uuid),
  public.request_road_help(text, double precision, double precision, text, text),
  public.cancel_road_help_request(uuid), public.road_help_requests_near(int),
  public.offer_road_help(uuid, uuid), public.withdraw_road_help_offer(uuid),
  public.accept_road_help_offer(uuid), public.my_road_help_request()
  from public, anon;
grant execute on function
  public.request_road_help(text, double precision, double precision, text, text),
  public.cancel_road_help_request(uuid), public.road_help_requests_near(int),
  public.offer_road_help(uuid, uuid), public.withdraw_road_help_offer(uuid),
  public.accept_road_help_offer(uuid), public.my_road_help_request()
  to authenticated;
