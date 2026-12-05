-- Navigation on every kind of trip (James, 2026-12-05): the exact pickup and drop-off points of a
-- shared-ride booking or a cargo job, for the people on that trip only, so the app can open
-- turn-by-turn directions in Google Maps. On-demand rides already return their points.

create or replace function public.trip_points(p_kind text, p_id uuid)
returns table (pickup_name text, pickup_lat double precision, pickup_lng double precision,
               dropoff_name text, dropoff_lat double precision, dropoff_lng double precision)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if p_kind = 'booking' then
    return query
      select b.pickup_name, st_y(b.pickup::geometry), st_x(b.pickup::geometry),
             b.dropoff_name, st_y(b.dropoff::geometry), st_x(b.dropoff::geometry)
      from public.bookings b join public.journeys j on j.id = b.journey_id
      where b.id = p_id and auth.uid() in (b.passenger_id, j.driver_id);
  elsif p_kind = 'cargo_job' then
    return query
      select r.pickup_name, st_y(r.pickup::geometry), st_x(r.pickup::geometry),
             r.dropoff_name, st_y(r.dropoff::geometry), st_x(r.dropoff::geometry)
      from public.cargo_jobs x join public.cargo_requests r on r.id = x.request_id
      where x.id = p_id and auth.uid() in (x.owner_id, x.provider_id);
  else
    raise exception 'Unknown kind of trip';
  end if;
end $$;

revoke execute on function public.trip_points(text, uuid) from public, anon;
grant execute on function public.trip_points(text, uuid) to authenticated;
