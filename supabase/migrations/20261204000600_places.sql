-- Named places drivers and passengers pick from: towns, and well-known areas of Nairobi.
--
-- Until a map search service is connected, journeys start, pass through and end at these places.
-- Coordinates are approximate centres (to about 1 km), good enough for the 2 km and 5 km search
-- corridors. Administrators can correct them and add more without an app update.

create table public.places (
  id            uuid primary key default gen_random_uuid(),
  country_code  char(2) not null references public.countries (code),
  name          text not null check (char_length(btrim(name)) between 1 and 80),
  region        text not null,                  -- county, to tell places with similar names apart
  kind          text not null check (kind in ('town', 'area', 'landmark')),
  location      extensions.geography(Point, 4326) not null,
  lat           double precision generated always as (extensions.st_y(location::extensions.geometry)) stored,
  lng           double precision generated always as (extensions.st_x(location::extensions.geometry)) stored,
  popularity    int not null default 0,         -- higher appears first in pickers
  active        boolean not null default true,
  unique (country_code, name, region)
);

create index places_country_idx on public.places (country_code, popularity desc) where active;

alter table public.places enable row level security;
create policy "Anyone reads places" on public.places for select to anon, authenticated using (active or public.is_admin());
create policy "Admins manage places" on public.places for all to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'))
  with check (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));
grant select on public.places to anon, authenticated;
grant insert, update, delete on public.places to authenticated;

insert into public.places (country_code, name, region, kind, location, popularity)
select 'KE', p.name, p.region, p.kind, public.geo_point(p.lat, p.lng), p.pop
from (values
  -- Nairobi and its commuter towns
  ('Nairobi CBD', 'Nairobi', 'area', -1.2864, 36.8172, 100),
  ('Westlands', 'Nairobi', 'area', -1.2676, 36.8108, 80),
  ('Upper Hill', 'Nairobi', 'area', -1.2990, 36.8150, 60),
  ('Kilimani', 'Nairobi', 'area', -1.2920, 36.7860, 60),
  ('Karen', 'Nairobi', 'area', -1.3197, 36.7073, 60),
  ('Gigiri', 'Nairobi', 'area', -1.2350, 36.8130, 40),
  ('Kangemi', 'Nairobi', 'area', -1.2650, 36.7450, 40),
  ('Kawangware', 'Nairobi', 'area', -1.2850, 36.7500, 40),
  ('Eastleigh', 'Nairobi', 'area', -1.2750, 36.8480, 50),
  ('Buruburu', 'Nairobi', 'area', -1.2850, 36.8800, 50),
  ('Donholm', 'Nairobi', 'area', -1.2960, 36.8900, 40),
  ('Roysambu', 'Nairobi', 'area', -1.2180, 36.8880, 50),
  ('Kasarani', 'Nairobi', 'area', -1.2210, 36.8970, 40),
  ('Githurai', 'Nairobi', 'area', -1.2000, 36.9150, 40),
  ('JKIA (airport)', 'Nairobi', 'landmark', -1.3192, 36.9278, 70),
  ('Ruaka', 'Kiambu', 'area', -1.2050, 36.7790, 50),
  ('Kiambu', 'Kiambu', 'town', -1.1714, 36.8356, 50),
  ('Ruiru', 'Kiambu', 'town', -1.1460, 36.9600, 60),
  ('Juja', 'Kiambu', 'town', -1.1000, 37.0130, 50),
  ('Thika', 'Kiambu', 'town', -1.0333, 37.0693, 70),
  ('Kikuyu', 'Kiambu', 'town', -1.2460, 36.6630, 50),
  ('Limuru', 'Kiambu', 'town', -1.1100, 36.6420, 40),
  ('Ngong', 'Kajiado', 'town', -1.3600, 36.6560, 50),
  ('Ongata Rongai', 'Kajiado', 'town', -1.3960, 36.7600, 60),
  ('Kitengela', 'Kajiado', 'town', -1.4760, 36.9600, 60),
  ('Athi River', 'Machakos', 'town', -1.4560, 36.9780, 50),
  ('Machakos', 'Machakos', 'town', -1.5177, 37.2634, 60),
  ('Kajiado', 'Kajiado', 'town', -1.8520, 36.7820, 30),
  -- Rift Valley and western Kenya
  ('Mai Mahiu', 'Nakuru', 'town', -1.0120, 36.5870, 20),
  ('Naivasha', 'Nakuru', 'town', -0.7167, 36.4333, 60),
  ('Gilgil', 'Nakuru', 'town', -0.4930, 36.3170, 30),
  ('Nakuru', 'Nakuru', 'town', -0.3031, 36.0800, 80),
  ('Molo', 'Nakuru', 'town', -0.2490, 35.7320, 20),
  ('Narok', 'Narok', 'town', -1.0833, 35.8667, 40),
  ('Nyahururu', 'Laikipia', 'town', 0.0380, 36.3630, 30),
  ('Eldoret', 'Uasin Gishu', 'town', 0.5143, 35.2698, 70),
  ('Iten', 'Elgeyo Marakwet', 'town', 0.6703, 35.5081, 20),
  ('Kapsabet', 'Nandi', 'town', 0.2039, 35.1050, 20),
  ('Kericho', 'Kericho', 'town', -0.3677, 35.2831, 40),
  ('Bomet', 'Bomet', 'town', -0.7813, 35.3416, 20),
  ('Kitale', 'Trans Nzoia', 'town', 1.0157, 35.0062, 40),
  ('Kisumu', 'Kisumu', 'town', -0.0917, 34.7680, 70),
  ('Kisii', 'Kisii', 'town', -0.6817, 34.7667, 50),
  ('Kakamega', 'Kakamega', 'town', 0.2827, 34.7519, 40),
  ('Webuye', 'Bungoma', 'town', 0.6167, 34.7667, 20),
  ('Bungoma', 'Bungoma', 'town', 0.5635, 34.5606, 30),
  ('Busia', 'Busia', 'town', 0.4608, 34.1115, 30),
  ('Siaya', 'Siaya', 'town', 0.0612, 34.2881, 20),
  ('Homa Bay', 'Homa Bay', 'town', -0.5273, 34.4571, 20),
  ('Migori', 'Migori', 'town', -1.0634, 34.4731, 20),
  -- Central and eastern Kenya
  ('Sagana', 'Kirinyaga', 'town', -0.6667, 37.2000, 20),
  ('Murang''a', 'Murang''a', 'town', -0.7210, 37.1526, 30),
  ('Kerugoya', 'Kirinyaga', 'town', -0.4980, 37.2800, 20),
  ('Karatina', 'Nyeri', 'town', -0.4830, 37.1280, 20),
  ('Nyeri', 'Nyeri', 'town', -0.4201, 36.9476, 50),
  ('Nanyuki', 'Laikipia', 'town', 0.0167, 37.0667, 40),
  ('Meru', 'Meru', 'town', 0.0463, 37.6559, 50),
  ('Isiolo', 'Isiolo', 'town', 0.3546, 37.5822, 20),
  ('Embu', 'Embu', 'town', -0.5389, 37.4596, 40),
  ('Matuu', 'Machakos', 'town', -1.1500, 37.5300, 20),
  ('Mwingi', 'Kitui', 'town', -0.9340, 38.0600, 20),
  ('Kitui', 'Kitui', 'town', -1.3667, 38.0167, 30),
  ('Wote', 'Makueni', 'town', -1.7833, 37.6333, 20),
  ('Garissa', 'Garissa', 'town', -0.4532, 39.6461, 20),
  ('Marsabit', 'Marsabit', 'town', 2.3346, 37.9899, 10),
  -- Nairobi to Mombasa road and the coast
  ('Emali', 'Makueni', 'town', -2.0800, 37.4700, 20),
  ('Mtito Andei', 'Makueni', 'town', -2.6900, 38.1670, 20),
  ('Voi', 'Taita Taveta', 'town', -3.3961, 38.5561, 30),
  ('Mombasa', 'Mombasa', 'town', -4.0435, 39.6682, 80),
  ('Mtwapa', 'Kilifi', 'town', -3.9500, 39.7400, 30),
  ('Kilifi', 'Kilifi', 'town', -3.6305, 39.8499, 30),
  ('Malindi', 'Kilifi', 'town', -3.2192, 40.1169, 40),
  ('Ukunda (Diani)', 'Kwale', 'town', -4.2870, 39.5660, 40),
  ('Lamu', 'Lamu', 'town', -2.2717, 40.9020, 10)
) as p(name, region, kind, lat, lng, pop);
