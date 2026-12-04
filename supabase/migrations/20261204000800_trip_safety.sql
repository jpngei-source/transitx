-- Trip safety: starting and ending a journey, sharing a trip, SOS, emergency contacts and ratings.
--
--   * The driver starts the journey (from one hour before it leaves) and ends it. Starting lapses any
--     request the driver never answered; ending completes every confirmed booking.
--   * Anyone on a live trip can share it: a long random link that shows the route, times, driver,
--     car and plate to whoever holds it, without phone numbers. It stops working 12 hours after the
--     planned arrival (or when revoked), unless the trip is still under way.
--   * SOS: the app calls 999 or 112 straight away and opens a text to the person's emergency
--     contacts from their own phone. The server records the alert, with location when the phone
--     gives one, and tells the TransitX safety team (platform admins). The other side of the trip is
--     not told. Pressing again within 10 minutes updates the same alert.
--   * Ratings: after a completed trip, each side rates the other once, within 14 days. Ratings are
--     shown only as an average, and only after three, so a single rating cannot be traced back.

alter table public.journeys add column started_at timestamptz, add column completed_at timestamptz;
alter table public.bookings add column completed_at timestamptz;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_requested', 'booking_confirmed', 'booking_declined', 'booking_expired',
  'booking_cancelled_by_passenger', 'booking_cancelled_by_driver', 'new_message',
  'trip_started', 'trip_completed', 'sos_raised'));

-- What a notice about a booking says about the trip.
create or replace function public.trip_notice_data(p_booking uuid, p_to text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'to', p_to, 'origin', j.origin_name, 'destination', j.destination_name, 'departs_at', j.departs_at,
    'pickup', b.pickup_name, 'dropoff', b.dropoff_name, 'seats', b.seats,
    'passenger_name', p.display_name, 'driver_name', d.display_name)
  from public.bookings b
  join public.journeys j on j.id = b.journey_id
  join public.profiles p on p.id = b.passenger_id
  join public.profiles d on d.id = j.driver_id
  where b.id = p_booking
$$;

-- ---------------------------------------------------------------------------
-- Starting and ending a journey
-- ---------------------------------------------------------------------------

create or replace function public.start_journey(p_journey uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  j public.journeys;
  n int;
begin
  select * into j from public.journeys where id = p_journey for update;
  if j.id is null or j.driver_id is distinct from auth.uid() then raise exception 'Journey not found'; end if;
  if j.status <> 'scheduled' then raise exception 'This journey has already started or ended'; end if;
  if now() < j.departs_at - interval '1 hour' then
    raise exception 'A journey can be started from one hour before it leaves';
  end if;

  -- Nobody travels on a request the driver never answered.
  update public.bookings set status = 'expired' where journey_id = j.id and status = 'requested';
  update public.journeys set status = 'in_progress', started_at = now(), seats_held = 0 where id = j.id;

  insert into public.notifications (user_id, kind, booking_id, journey_id, data)
  select b.passenger_id, 'trip_started', b.id, j.id, public.trip_notice_data(b.id, 'passenger')
    from public.bookings b where b.journey_id = j.id and b.status = 'confirmed';
  get diagnostics n = row_count;
  return n;  -- passengers on board
end $$;

create or replace function public.complete_journey(p_journey uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  j public.journeys;
  n int;
begin
  select * into j from public.journeys where id = p_journey for update;
  if j.id is null or j.driver_id is distinct from auth.uid() then raise exception 'Journey not found'; end if;
  if j.status <> 'in_progress' then raise exception 'Only a journey under way can be ended'; end if;

  update public.bookings set status = 'completed', completed_at = now()
   where journey_id = j.id and status = 'confirmed';
  get diagnostics n = row_count;
  update public.journeys set status = 'completed', completed_at = now() where id = j.id;

  -- Each side is asked to rate the other.
  insert into public.notifications (user_id, kind, booking_id, journey_id, data)
  select b.passenger_id, 'trip_completed', b.id, j.id, public.trip_notice_data(b.id, 'passenger')
    from public.bookings b where b.journey_id = j.id and b.status = 'completed';
  if n > 0 then
    insert into public.notifications (user_id, kind, journey_id, data)
    values (j.driver_id, 'trip_completed', j.id, jsonb_build_object(
      'to', 'driver', 'origin', j.origin_name, 'destination', j.destination_name, 'departs_at', j.departs_at,
      'passengers', n));
  end if;
  return n;  -- bookings completed
end $$;

-- ---------------------------------------------------------------------------
-- Sharing a trip
-- ---------------------------------------------------------------------------

create table public.trip_shares (
  -- 256 random bits from two v4 UUIDs.
  token       text primary key
                default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  journey_id  uuid not null references public.journeys (id) on delete cascade,
  booking_id  uuid references public.bookings (id) on delete cascade,
  created_by  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz
);
create index trip_shares_owner_idx on public.trip_shares (created_by, journey_id);

-- Returns the caller's link for this trip, making one if needed.
create or replace function public.share_trip(p_journey uuid)
returns table (token text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  j public.journeys;
  v_booking uuid;
begin
  select * into j from public.journeys where id = p_journey;
  if j.id is null then raise exception 'Trip not found'; end if;
  if j.driver_id is distinct from uid then
    select b.id into v_booking from public.bookings b
     where b.journey_id = j.id and b.passenger_id = uid and b.status in ('requested', 'confirmed', 'completed');
    if v_booking is null then raise exception 'Trip not found'; end if;
  end if;
  if j.status not in ('scheduled', 'in_progress') then raise exception 'This trip has ended'; end if;

  return query
    select s.token, s.expires_at from public.trip_shares s
     where s.created_by = uid and s.journey_id = j.id and s.revoked_at is null and s.expires_at > now()
     order by s.created_at desc limit 1;
  if found then return; end if;

  return query
    insert into public.trip_shares (journey_id, booking_id, created_by, expires_at)
    values (j.id, v_booking, uid, j.arrives_at + interval '12 hours')
    returning trip_shares.token, trip_shares.expires_at;
end $$;

create or replace function public.stop_sharing_trip(p_journey uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.trip_shares set revoked_at = now()
   where created_by = auth.uid() and journey_id = p_journey and revoked_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

-- What a shared link shows. Open to anyone holding the token, signed in or not.
create or replace function public.shared_trip(p_token text)
returns table (status public.journey_status, origin_name text, destination_name text, departs_at timestamptz,
               arrives_at timestamptz, started_at timestamptz, completed_at timestamptz,
               sharer_name text, sharer_role text, driver_name text, vehicle text, plate text,
               pickup_name text, pickup_eta timestamptz, dropoff_name text, dropoff_eta timestamptz,
               booking_status public.booking_status)
language sql stable security definer set search_path = public as $$
  select j.status, j.origin_name, j.destination_name, j.departs_at, j.arrives_at, j.started_at, j.completed_at,
    sp.display_name, case when s.booking_id is null then 'driver' else 'passenger' end,
    d.display_name, concat_ws(' ', v.colour, v.make, v.model),
    case when s.booking_id is null or b.status in ('confirmed', 'completed') then v.plate end,
    b.pickup_name, b.pickup_eta, b.dropoff_name, b.dropoff_eta, b.status
  from public.trip_shares s
  join public.journeys j on j.id = s.journey_id
  join public.vehicles v on v.id = j.vehicle_id
  join public.profiles d on d.id = j.driver_id
  join public.profiles sp on sp.id = s.created_by
  left join public.bookings b on b.id = s.booking_id
  where s.token = p_token and char_length(p_token) = 64
    and s.revoked_at is null
    and (s.expires_at > now() or j.status = 'in_progress')
$$;

-- ---------------------------------------------------------------------------
-- Emergency contacts and SOS
-- ---------------------------------------------------------------------------

-- The table was created with identity (20261202000200) and is not used yet. Tighten it for SOS texts:
-- Kenyan mobile numbers in international form without the plus (as phone sign-in stores them), each
-- saved once, at most three per person.
alter table public.emergency_contacts alter column user_id set default auth.uid();
alter table public.emergency_contacts
  add constraint emergency_contacts_phone_check check (phone ~ '^254[17][0-9]{8}$') not valid,
  add constraint emergency_contacts_name_length check (char_length(btrim(name)) <= 60) not valid,
  add constraint emergency_contacts_user_phone_key unique (user_id, phone);

create or replace function public.emergency_contacts_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Someone else's list is refused by row-level security; say nothing here about its size.
  if new.user_id is distinct from auth.uid() and auth.uid() is not null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('emergency_contacts:' || new.user_id::text));
  if (select count(*) from public.emergency_contacts where user_id = new.user_id) >= 3 then
    raise exception 'You can save up to three emergency contacts';
  end if;
  return new;
end $$;
create trigger emergency_contacts_limit before insert on public.emergency_contacts
  for each row execute function public.emergency_contacts_limit();

create table public.sos_alerts (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles (id) on delete cascade,
  journey_id       uuid references public.journeys (id) on delete set null,
  lat              double precision check (lat between -90 and 90),
  lng              double precision check (lng between -180 and 180),
  located_at       timestamptz,
  created_at       timestamptz not null default now(),
  resolved_at      timestamptz,
  resolved_by      uuid references public.profiles (id),
  resolution_note  text check (resolution_note is null or char_length(resolution_note) <= 500),
  check ((lat is null) = (lng is null))
);
create index sos_alerts_open_idx on public.sos_alerts (created_at desc) where resolved_at is null;
create index sos_alerts_user_idx on public.sos_alerts (user_id, created_at desc);

create or replace function public.raise_sos(p_journey uuid default null, p_lat double precision default null,
                                            p_lng double precision default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  j public.journeys;
  v_id uuid;
  who public.profiles;
begin
  if uid is null then raise exception 'Sign in to send an alert'; end if;
  if (p_lat is null) <> (p_lng is null) or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Location is not valid';
  end if;
  if p_journey is not null then
    select * into j from public.journeys where id = p_journey;
    if j.id is null or not (j.driver_id = uid or exists (
         select 1 from public.bookings b where b.journey_id = j.id and b.passenger_id = uid)) then
      raise exception 'Trip not found';
    end if;
  end if;

  -- A second press within 10 minutes refreshes the same alert rather than raising another.
  select id into v_id from public.sos_alerts
   where user_id = uid and journey_id is not distinct from p_journey and resolved_at is null
     and created_at > now() - interval '10 minutes'
   order by created_at desc limit 1;
  if v_id is not null then
    if p_lat is not null then
      update public.sos_alerts set lat = p_lat, lng = p_lng, located_at = now() where id = v_id;
    end if;
    return v_id;
  end if;

  insert into public.sos_alerts (user_id, journey_id, lat, lng, located_at)
  values (uid, p_journey, p_lat, p_lng, case when p_lat is not null then now() end)
  returning id into v_id;

  perform public.write_audit('sos.raised', 'sos_alerts', v_id::text,
    jsonb_build_object('journey_id', p_journey, 'located', p_lat is not null));

  select * into who from public.profiles where id = uid;
  insert into public.notifications (user_id, kind, journey_id, data)
  select a.user_id, 'sos_raised', p_journey, jsonb_build_object(
      'to', 'admin', 'alert_id', v_id, 'name', who.display_name, 'phone', who.phone,
      'role', case when j.id is null then null when j.driver_id = uid then 'driver' else 'passenger' end,
      'origin', j.origin_name, 'destination', j.destination_name, 'lat', p_lat, 'lng', p_lng)
    from public.platform_admins a;
  return v_id;
end $$;

create or replace function public.resolve_sos(p_alert uuid, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Only the safety team can close an alert'; end if;
  update public.sos_alerts set resolved_at = now(), resolved_by = auth.uid(), resolution_note = nullif(btrim(p_note), '')
   where id = p_alert and resolved_at is null;
  if not found then raise exception 'Alert not found or already closed'; end if;
  perform public.write_audit('sos.resolved', 'sos_alerts', p_alert::text, jsonb_build_object('note', nullif(btrim(p_note), '')));
end $$;

-- Open alerts for the safety team, newest first, with who raised them and on which trip.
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
      case when j.id is null then null when j.driver_id = s.user_id then 'driver' else 'passenger' end,
      j.id, j.origin_name, j.destination_name, j.departs_at, d.display_name, d.phone, v.plate,
      s.lat, s.lng, s.located_at
    from public.sos_alerts s
    join public.profiles p on p.id = s.user_id
    left join public.journeys j on j.id = s.journey_id
    left join public.profiles d on d.id = j.driver_id
    left join public.vehicles v on v.id = j.vehicle_id
    where s.resolved_at is null
    order by s.created_at desc;
end $$;

-- ---------------------------------------------------------------------------
-- Ratings
-- ---------------------------------------------------------------------------

create table public.ratings (
  id          uuid primary key default gen_random_uuid(),
  booking_id  uuid not null references public.bookings (id) on delete cascade,
  rater_id    uuid not null references public.profiles (id) on delete cascade,
  ratee_id    uuid not null references public.profiles (id) on delete cascade,
  rater_role  text not null check (rater_role in ('passenger', 'driver')),
  stars       smallint not null check (stars between 1 and 5),
  comment     text check (comment is null or char_length(comment) <= 300),
  created_at  timestamptz not null default now(),
  unique (booking_id, rater_id),
  check (rater_id <> ratee_id)
);
create index ratings_ratee_idx on public.ratings (ratee_id);

create or replace function public.rate_trip(p_booking uuid, p_stars int, p_comment text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  b public.bookings;
  j public.journeys;
  v_id uuid;
begin
  select * into b from public.bookings where id = p_booking;
  select * into j from public.journeys where id = b.journey_id;
  if b.id is null or uid not in (b.passenger_id, j.driver_id) then raise exception 'Trip not found'; end if;
  if b.status <> 'completed' then raise exception 'A trip can be rated once it is completed'; end if;
  if now() > b.completed_at + interval '14 days' then raise exception 'Trips can be rated for 14 days'; end if;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Choose from one to five stars'; end if;

  begin
    insert into public.ratings (booking_id, rater_id, ratee_id, rater_role, stars, comment)
    values (b.id, uid, case when uid = b.passenger_id then j.driver_id else b.passenger_id end,
            case when uid = b.passenger_id then 'passenger' else 'driver' end,
            p_stars, nullif(btrim(p_comment), ''))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'You have already rated this trip';
  end;
  return v_id;
end $$;

-- A person's average, shown only once three people have rated them.
create or replace function public.user_rating(p_user uuid)
returns table (average numeric, ratings int)
language sql stable security definer set search_path = public as $$
  select case when count(*) >= 3 then round(avg(stars)::numeric, 1) end, count(*)::int
  from public.ratings where ratee_id = p_user
$$;

-- Completed trips the caller can still rate.
create or replace function public.trips_to_rate()
returns table (booking_id uuid, my_role text, other_name text, origin_name text, destination_name text,
               completed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.id, case when b.passenger_id = auth.uid() then 'passenger' else 'driver' end,
    case when b.passenger_id = auth.uid() then d.display_name else p.display_name end,
    b.pickup_name, b.dropoff_name, b.completed_at
  from public.bookings b
  join public.journeys j on j.id = b.journey_id
  join public.profiles p on p.id = b.passenger_id
  join public.profiles d on d.id = j.driver_id
  where b.status = 'completed' and b.completed_at > now() - interval '14 days'
    and auth.uid() in (b.passenger_id, j.driver_id)
    and not exists (select 1 from public.ratings r where r.booking_id = b.id and r.rater_id = auth.uid())
  order by b.completed_at desc
$$;

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------

alter table public.trip_shares enable row level security;
alter table public.sos_alerts enable row level security;
alter table public.ratings enable row level security;

create policy "Users see the links they made" on public.trip_shares for select to authenticated
  using (created_by = auth.uid());
create policy "Users and the safety team read alerts" on public.sos_alerts for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "Raters and admins read ratings" on public.ratings for select to authenticated
  using (rater_id = auth.uid() or public.is_admin());

grant select on public.trip_shares, public.sos_alerts, public.ratings to authenticated;

revoke execute on function public.trip_notice_data(uuid, text), public.emergency_contacts_limit()
  from public, anon, authenticated;
revoke execute on function public.start_journey(uuid), public.complete_journey(uuid), public.share_trip(uuid),
  public.stop_sharing_trip(uuid), public.raise_sos(uuid, double precision, double precision),
  public.resolve_sos(uuid, text), public.open_sos_alerts(), public.rate_trip(uuid, int, text),
  public.user_rating(uuid), public.trips_to_rate()
  from public, anon;
grant execute on function public.start_journey(uuid), public.complete_journey(uuid), public.share_trip(uuid),
  public.stop_sharing_trip(uuid), public.raise_sos(uuid, double precision, double precision),
  public.resolve_sos(uuid, text), public.open_sos_alerts(), public.rate_trip(uuid, int, text),
  public.user_rating(uuid), public.trips_to_rate()
  to authenticated;
-- A shared link opens without signing in.
revoke execute on function public.shared_trip(text) from public;
grant execute on function public.shared_trip(text) to anon, authenticated;

-- The safety team's open alerts update live in the admin site.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.sos_alerts;
  end if;
end $$;
