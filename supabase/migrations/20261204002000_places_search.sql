-- Every town, centre and village in Kenya, searched on the server and sorted by how near they are.
--
-- The first place list was 74 hand-picked towns and Nairobi areas, loaded whole onto the phone.
-- Smaller towns such as Eldama Ravine were missing. The full list (GeoNames populated places,
-- several thousand rows, CC BY 4.0) is loaded by the next migration. It is too big to send to
-- every phone, so pickers now ask the server: search_places() matches the typed name and puts
-- places near the person first, and with nothing typed it lists the places nearest them.
--
-- The hand-picked places stay as they are (popularity 10 to 100) and keep appearing first.
-- Imported places have popularity 5 (towns) or 1 (villages and neighbourhoods).

alter table public.places drop constraint if exists places_kind_check;
alter table public.places add constraint places_kind_check check (kind in ('town', 'area', 'landmark', 'village'));

-- Which outside list a place came from, so the import can be run again without duplicates.
alter table public.places add column geonames_id bigint unique;

-- Two villages in one county can share a name, so names only have to be unique among the
-- hand-picked places (which the app shows without a county) and are told apart by county otherwise.
alter table public.places drop constraint if exists places_country_code_name_region_key;
create unique index places_curated_name_key on public.places (country_code, name, region) where geonames_id is null;

create index places_name_prefix_idx on public.places (country_code, lower(name) text_pattern_ops) where active;
create index places_location_idx on public.places using gist (location) where active;

-- Up to p_limit places whose name (or any word of it) starts with the query, or which contain it.
-- With a position, nearer places come first among equally good matches; with an empty query, the
-- nearest places within 60 km are returned. Readable without signing in, like the place list.
create or replace function public.search_places(
  p_query text, p_lat double precision default null, p_lng double precision default null, p_limit int default 8
) returns table (id uuid, name text, region text, kind text, lat double precision, lng double precision, distance_km double precision)
language sql stable set search_path = public, extensions as $$
  with q as (
    select lower(btrim(coalesce(p_query, ''))) as text,
           case when p_lat between -90 and 90 and p_lng between -180 and 180 then public.geo_point(p_lat, p_lng) end as here,
           least(greatest(coalesce(p_limit, 8), 1), 30) as lim
  ), scored as (
    select p.id, p.name, p.region, p.kind, p.lat, p.lng, p.popularity,
           case when q.here is null then null else extensions.st_distance(p.location, q.here) / 1000 end as km,
           case
             when q.text = '' then 3
             when lower(p.name) = q.text then 0
             when lower(p.name) like q.text || '%' then 1
             when lower(p.name) like '% ' || q.text || '%' or lower(p.name) like '%(' || q.text || '%' then 2
             else 3
           end as rank
    from public.places p, q
    where p.active and p.country_code = 'KE'
      and (
        (q.text = '' and q.here is not null and extensions.st_dwithin(p.location, q.here, 60000))
        or (q.text <> '' and (lower(p.name) like '%' || q.text || '%' or lower(p.region) like q.text || '%'))
      )
  )
  select s.id, s.name, s.region, s.kind, s.lat, s.lng, round(s.km::numeric, 1)::double precision
  from scored s, q
  order by s.rank,
           -- a big town a little further away beats a hamlet next door, but only just
           case when s.km is null then 0 else s.km / (1 + ln(1 + s.popularity)) end,
           s.popularity desc, s.name
  limit (select lim from q);
$$;

revoke all on function public.search_places(text, double precision, double precision, int) from public;
grant execute on function public.search_places(text, double precision, double precision, int) to anon, authenticated;
