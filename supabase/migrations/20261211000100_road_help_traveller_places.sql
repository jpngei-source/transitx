-- Road help covers what a traveller needs, not only breakdowns (James, 2026-12-11: "you forgot
-- lodgings, hotels, petrol stations and anything a traveller may need"). Businesses can now list as
-- places to sleep, eat, buy medicine, get cash or M-Pesa, wash the car, park safely, rest, or report
-- to the police. Same rules as before: KSh 100 a month to be listed, contacts open for KSh 20 a day.
--
-- "Ask for help" (businesses offer, both pay on a match) stays for urgent vehicle and medical help,
-- plus auto electricians (flat batteries are among the commonest breakdowns). A hotel doesn't need
-- a bidding round: people just call it.

create or replace function public.road_help_listing_kind(p text) returns boolean
language sql immutable set search_path = public as $$
  select p in (
    -- Vehicle help
    'mechanic', 'towing', 'tyre_repair', 'auto_electrician', 'spare_parts', 'fuel', 'car_wash', 'parking',
    -- Health and safety
    'hospital', 'ambulance', 'pharmacy', 'police',
    -- Stay and eat
    'lodging', 'hotel', 'restaurant', 'rest_stop',
    -- Money and shopping
    'money', 'shop')
$$;

create or replace function public.road_help_request_kind(p text) returns boolean
language sql immutable set search_path = public as $$
  select p in ('mechanic', 'towing', 'tyre_repair', 'auto_electrician', 'spare_parts', 'fuel', 'hospital', 'ambulance')
$$;

grant execute on function public.road_help_listing_kind(text), public.road_help_request_kind(text) to anon, authenticated;

alter table public.road_help_listings drop constraint road_help_listings_category_check;
alter table public.road_help_listings add constraint road_help_listings_category_check
  check (public.road_help_listing_kind(category));
alter table public.road_help_requests drop constraint road_help_requests_category_check;
alter table public.road_help_requests add constraint road_help_requests_category_check
  check (public.road_help_request_kind(category));

create or replace function public.save_road_help_listing(
  p_id uuid, p_category text, p_name text, p_phone text, p_phone2 text,
  p_location_name text, p_lat double precision, p_lng double precision, p_notes text, p_hours text)
returns uuid language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); v_id uuid;
begin
  if uid is null then raise exception 'Sign in to list your business'; end if;
  if public.is_restricted(uid) then raise exception 'Your account is restricted for now' using hint = 'restricted'; end if;
  if p_category is null or not public.road_help_listing_kind(p_category) then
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
  if p_category is null or not public.road_help_request_kind(p_category) then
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
