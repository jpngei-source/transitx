-- Payment intents: one row per attempt to collect money through a payment provider.
-- Rows are written only by server functions (service role). Users can read their own.
-- A row becomes 'succeeded' only after the server has confirmed the payment with the provider.

create type public.payment_status as enum ('pending', 'succeeded', 'failed', 'cancelled');

create table public.payment_intents (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users (id) on delete restrict,
  provider         text not null,                       -- e.g. 'mpesa-daraja'
  environment      text not null check (environment in ('sandbox', 'production')),
  amount           bigint not null check (amount > 0),  -- smallest unit the provider accepts (KES: whole shillings)
  currency         char(3) not null,
  payer_phone      text not null,                       -- normalised, e.g. 2547XXXXXXXX
  reference        text not null,
  description      text not null,
  status           public.payment_status not null default 'pending',
  provider_ref     text unique,                         -- Daraja CheckoutRequestID
  provider_receipt text unique,                         -- M-Pesa receipt number once paid
  status_detail    text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  confirmed_at     timestamptz
);

create index payment_intents_user_idx on public.payment_intents (user_id, created_at desc);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger payment_intents_touch
  before update on public.payment_intents
  for each row execute function public.touch_updated_at();

-- A final status can never be changed back (protects against replayed callbacks).
create or replace function public.payment_intents_guard_final() returns trigger
language plpgsql as $$
begin
  if old.status <> 'pending' and new.status is distinct from old.status then
    raise exception 'payment intent % is already %', old.id, old.status;
  end if;
  return new;
end $$;

create trigger payment_intents_final
  before update on public.payment_intents
  for each row execute function public.payment_intents_guard_final();

alter table public.payment_intents enable row level security;

create policy "Users read their own payment intents"
  on public.payment_intents for select
  to authenticated
  using (user_id = auth.uid());

-- No insert, update or delete policies: only the service role (server functions) writes.
