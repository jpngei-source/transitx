-- Inbox: notifications about bookings, and chat between a passenger and their driver.
--
--   * Notifications are written by the database itself whenever a booking changes, so a driver
--     always hears about a request and a passenger always hears the answer, whichever screen or
--     device made the change. The app renders them in the reader's language from their kind and
--     data ("to" says whether the reader is the driver or the passenger).
--   * Chat belongs to one booking. Only that booking's passenger and driver can read or write it,
--     and only while the request or booking is live.
--   * Users can mark notifications and messages read, and change nothing else about them.
--   * Phone push notifications are a later step (they need device tokens and a push service);
--     the app shows an unread count on the Inbox tab meanwhile.

create table public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in (
                'booking_requested', 'booking_confirmed', 'booking_declined', 'booking_expired',
                'booking_cancelled_by_passenger', 'booking_cancelled_by_driver', 'new_message')),
  booking_id  uuid references public.bookings (id) on delete cascade,
  journey_id  uuid references public.journeys (id) on delete cascade,
  data        jsonb not null default '{}'::jsonb,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

create table public.messages (
  id          uuid primary key default gen_random_uuid(),
  booking_id  uuid not null references public.bookings (id) on delete cascade,
  sender_id   uuid not null references public.profiles (id),
  body        text not null check (char_length(btrim(body)) between 1 and 1000),
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index messages_booking_idx on public.messages (booking_id, created_at);

-- ---------------------------------------------------------------------------
-- Who is on each side of a booking
-- ---------------------------------------------------------------------------

create or replace function public.booking_driver(p_booking uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select j.driver_id from public.bookings b join public.journeys j on j.id = b.journey_id where b.id = p_booking
$$;

create or replace function public.is_booking_party(p_booking uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.bookings b join public.journeys j on j.id = b.journey_id
     where b.id = p_booking and auth.uid() in (b.passenger_id, j.driver_id))
$$;

-- What the chat screen needs to show at the top.
create or replace function public.booking_chat_header(p_booking uuid)
returns table (booking_id uuid, journey_id uuid, my_role text, other_name text, origin_name text,
               destination_name text, departs_at timestamptz, status public.booking_status, can_send boolean)
language sql stable security definer set search_path = public as $$
  select b.id, j.id,
    case when auth.uid() = b.passenger_id then 'passenger' else 'driver' end,
    case when auth.uid() = b.passenger_id then d.display_name else p.display_name end,
    j.origin_name, j.destination_name, j.departs_at, b.status,
    b.status in ('requested', 'confirmed') and j.status in ('scheduled', 'in_progress')
  from public.bookings b
  join public.journeys j on j.id = b.journey_id
  join public.profiles p on p.id = b.passenger_id
  join public.profiles d on d.id = j.driver_id
  where b.id = p_booking and auth.uid() in (b.passenger_id, j.driver_id)
$$;

-- ---------------------------------------------------------------------------
-- Notifications written by the database
-- ---------------------------------------------------------------------------

create or replace function public.bookings_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  j public.journeys;
  passenger_name text;
  base jsonb;
begin
  select * into j from public.journeys where id = new.journey_id;
  select display_name into passenger_name from public.profiles where id = new.passenger_id;
  base := jsonb_build_object(
    'origin', j.origin_name, 'destination', j.destination_name, 'departs_at', j.departs_at,
    'pickup', new.pickup_name, 'dropoff', new.dropoff_name, 'seats', new.seats,
    'passenger_name', passenger_name,
    'driver_name', (select display_name from public.profiles where id = j.driver_id));

  if tg_op = 'INSERT' then
    insert into public.notifications (user_id, kind, booking_id, journey_id, data)
    values (j.driver_id, 'booking_requested', new.id, j.id, base || jsonb_build_object('to', 'driver', 'respond_by', new.respond_by));
    return new;
  end if;

  if new.status is not distinct from old.status then return new; end if;

  if new.status in ('confirmed', 'declined', 'expired', 'cancelled_by_driver') then
    insert into public.notifications (user_id, kind, booking_id, journey_id, data)
    values (new.passenger_id, 'booking_' || new.status::text, new.id, j.id,
            base || jsonb_build_object('to', 'passenger', 'reason', new.cancel_reason));
  end if;
  if new.status = 'expired' then
    insert into public.notifications (user_id, kind, booking_id, journey_id, data)
    values (j.driver_id, 'booking_expired', new.id, j.id, base || jsonb_build_object('to', 'driver'));
  end if;
  if new.status = 'cancelled_by_passenger' then
    insert into public.notifications (user_id, kind, booking_id, journey_id, data)
    values (j.driver_id, 'booking_cancelled_by_passenger', new.id, j.id,
            base || jsonb_build_object('to', 'driver', 'reason', new.cancel_reason));
  end if;
  return new;
end $$;

create trigger bookings_notify after insert or update of status on public.bookings
  for each row execute function public.bookings_notify();

-- One unread "new message" notice per conversation at a time, so a chat does not flood the Inbox.
create or replace function public.messages_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  j public.journeys;
  recipient uuid;
begin
  select * into b from public.bookings where id = new.booking_id;
  select * into j from public.journeys where id = b.journey_id;
  recipient := case when new.sender_id = b.passenger_id then j.driver_id else b.passenger_id end;
  if not exists (select 1 from public.notifications
                  where user_id = recipient and booking_id = b.id and kind = 'new_message' and read_at is null) then
    insert into public.notifications (user_id, kind, booking_id, journey_id, data)
    values (recipient, 'new_message', b.id, j.id, jsonb_build_object(
      'to', case when recipient = j.driver_id then 'driver' else 'passenger' end,
      'origin', j.origin_name, 'destination', j.destination_name, 'departs_at', j.departs_at,
      'sender_name', (select display_name from public.profiles where id = new.sender_id),
      'preview', left(new.body, 80)));
  end if;
  return new;
end $$;

create trigger messages_notify after insert on public.messages
  for each row execute function public.messages_notify();

-- Messages and notifications are history: users may mark them read, nothing more.
create or replace function public.only_read_at_changes() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and (to_jsonb(new) - 'read_at') is distinct from (to_jsonb(old) - 'read_at') then
    raise exception 'Only the read time can be changed';
  end if;
  return new;
end $$;

create trigger notifications_read_only before update on public.notifications
  for each row execute function public.only_read_at_changes();
create trigger messages_read_only before update on public.messages
  for each row execute function public.only_read_at_changes();

-- Marks the reader's notifications read: the given ones, or all of them.
create or replace function public.mark_notifications_read(p_ids uuid[] default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

-- Opening a chat marks the other person's messages, and its Inbox notice, read.
create or replace function public.mark_chat_read(p_booking uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_booking_party(p_booking) then raise exception 'Conversation not found'; end if;
  update public.messages set read_at = now()
   where booking_id = p_booking and sender_id <> auth.uid() and read_at is null;
  update public.notifications set read_at = now()
   where booking_id = p_booking and user_id = auth.uid() and kind = 'new_message' and read_at is null;
end $$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.notifications enable row level security;
alter table public.messages enable row level security;

create policy "Users read their notifications" on public.notifications for select to authenticated
  using (user_id = auth.uid());
create policy "Users mark their notifications read" on public.notifications for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "Both sides read the chat" on public.messages for select to authenticated
  using (public.is_booking_party(booking_id) or public.is_admin());
create policy "Both sides write while the booking is live" on public.messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_booking_party(booking_id)
    and exists (select 1 from public.booking_chat_header(booking_id) h where h.can_send));
create policy "The reader marks messages read" on public.messages for update to authenticated
  using (public.is_booking_party(booking_id) and sender_id <> auth.uid())
  with check (public.is_booking_party(booking_id) and sender_id <> auth.uid());

grant select, update (read_at) on public.notifications to authenticated;
grant select, insert, update (read_at) on public.messages to authenticated;

revoke execute on function public.bookings_notify(), public.messages_notify(), public.only_read_at_changes(),
  public.booking_driver(uuid) from public, anon, authenticated;
grant execute on function public.is_booking_party(uuid), public.booking_chat_header(uuid),
  public.mark_notifications_read(uuid[]), public.mark_chat_read(uuid) to authenticated;
revoke execute on function public.booking_chat_header(uuid), public.mark_notifications_read(uuid[]),
  public.mark_chat_read(uuid) from public, anon;

-- New messages and notifications reach open screens straight away through Supabase Realtime
-- (which applies the policies above). Skipped where Realtime is not installed, such as in tests.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.messages, public.notifications;
  end if;
end $$;
