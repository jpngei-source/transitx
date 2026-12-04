-- Wallet top-ups by M-Pesa Send Money to the owner's own number, approved by hand.
--
-- The PIN prompt (STK Push) can only collect into a till or paybill, and the till's Daraja Go Live
-- isn't done yet. Until it is, a person can top up by sending money from their own M-Pesa to the
-- number the owner sets, then typing the M-Pesa code into the app. An administrator checks the code
-- and amount against the M-Pesa messages on that phone and approves or rejects it on the admin site.
--
-- A request is an ordinary top-up payment intent (provider 'mpesa-manual'), so the existing rules
-- apply unchanged: the KSh 10 to 1,000 limits, crediting exactly once when it becomes 'succeeded',
-- a final status that can't be reopened, and the wallet_credited notice. The M-Pesa code is stored
-- as the receipt, which is unique, so one payment can't be claimed twice.
--
-- It is off until the owner sets the number and switches it on (set_send_money_topups).

alter table public.fee_settings
  add column send_money_enabled boolean not null default false,
  add column send_money_number  text check (send_money_number ~ '^254(7|1)[0-9]{8}$'),
  add column send_money_name    text check (char_length(btrim(send_money_name)) between 2 and 60),
  add constraint fee_settings_send_money_ready check (not send_money_enabled or (send_money_number is not null and send_money_name is not null));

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
  'topup_rejected'));

create index payment_intents_manual_pending_idx on public.payment_intents (created_at)
  where provider = 'mpesa-manual' and status = 'pending';

-- What the app shows: whether Send Money is on, where to send, and the limits.
create or replace function public.send_money_details()
returns table (enabled boolean, number text, name text, min_minor bigint, max_minor bigint)
language sql stable security definer set search_path = public as $$
  select s.send_money_enabled, case when s.send_money_enabled then s.send_money_number end,
         case when s.send_money_enabled then s.send_money_name end, s.topup_min_minor, s.topup_max_minor
  from public.fee_settings s where s.id = 1 and auth.uid() is not null
$$;

-- The person says they've sent p_amount shillings and gives the M-Pesa code from their message.
create or replace function public.claim_send_money_topup(p_amount bigint, p_code text, p_phone text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  s public.fee_settings;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_id uuid;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  select * into s from public.fee_settings where id = 1;
  if not s.send_money_enabled then raise exception 'Send Money top-ups are not open'; end if;
  if v_code !~ '^[A-Z0-9]{10}$' then
    raise exception 'Enter the 10-character M-Pesa code from your message, for example SLK4H7XYZ2';
  end if;
  if v_phone ~ '^0(7|1)[0-9]{8}$' then v_phone := '254' || substr(v_phone, 2); end if;
  if v_phone !~ '^254(7|1)[0-9]{8}$' then raise exception 'Enter the M-Pesa number you sent from'; end if;
  if exists (select 1 from public.payment_intents where provider_receipt = v_code) then
    raise exception 'That M-Pesa code has already been used';
  end if;
  if (select count(*) from public.payment_intents
       where user_id = uid and provider = 'mpesa-manual' and status = 'pending') >= 3 then
    raise exception 'You already have 3 top-ups waiting to be checked. Please wait for those first';
  end if;
  insert into public.payment_intents (user_id, provider, environment, amount, currency, payer_phone, reference,
                                      description, purpose, provider_receipt, status_detail)
  values (uid, 'mpesa-manual', 'production', p_amount, s.currency, v_phone, public.wallet_reference('SM'),
          'Sojona wallet top-up (Send Money)', 'wallet_topup', v_code, 'Waiting to be checked')
  returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'That M-Pesa code has already been used';
end $$;

-- The person's own Send Money requests, newest first.
create or replace function public.my_send_money_topups()
returns table (id uuid, amount_minor bigint, code text, status public.payment_status, detail text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.amount * 100, p.provider_receipt, p.status, p.status_detail, p.created_at
  from public.payment_intents p
  where p.user_id = auth.uid() and p.provider = 'mpesa-manual'
  order by p.created_at desc limit 20
$$;

-- Admin queue: requests waiting to be checked, oldest first.
create or replace function public.pending_send_money_topups()
returns table (id uuid, created_at timestamptz, user_id uuid, name text, account_phone text, payer_phone text,
               amount_minor bigint, code text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Not allowed'; end if;
  return query
    select p.id, p.created_at, p.user_id, pr.display_name, pr.phone, p.payer_phone, p.amount * 100, p.provider_receipt
    from public.payment_intents p
    left join public.profiles pr on pr.id = p.user_id
    where p.provider = 'mpesa-manual' and p.status = 'pending'
    order by p.created_at;
end $$;

-- Approve (the wallet is credited at once, by the existing top-up trigger) or reject with a reason
-- the person sees. Audited either way.
create or replace function public.decide_send_money_topup(p_intent uuid, p_approve boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare p public.payment_intents;
begin
  if not public.is_admin() then raise exception 'Not allowed'; end if;
  select * into p from public.payment_intents where id = p_intent for update;
  if p.id is null or p.provider <> 'mpesa-manual' then raise exception 'Top-up not found'; end if;
  if p.status <> 'pending' then raise exception 'This top-up was already %', p.status; end if;
  if p_approve then
    update public.payment_intents
       set status = 'succeeded', confirmed_at = now(), status_detail = 'Checked and approved'
     where id = p.id;
  else
    if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say why it is rejected'; end if;
    update public.payment_intents set status = 'failed', status_detail = btrim(p_note) where id = p.id;
    insert into public.notifications (user_id, kind, data)
    values (p.user_id, 'topup_rejected', jsonb_build_object(
      'amount_minor', p.amount * 100, 'currency', p.currency, 'receipt', p.provider_receipt, 'reason', btrim(p_note)));
  end if;
  perform public.write_audit(case when p_approve then 'wallet.send_money_approved' else 'wallet.send_money_rejected' end,
    'payment_intents', p.id::text, jsonb_build_object(
      'user_id', p.user_id, 'amount_minor', p.amount * 100, 'code', p.provider_receipt, 'payer_phone', p.payer_phone,
      'note', nullif(btrim(coalesce(p_note, '')), '')));
end $$;

-- Owner only: the number and name people send to, and the on/off switch. Audited.
create or replace function public.set_send_money_topups(p_enabled boolean, p_number text, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare
  before jsonb;
  v_number text := nullif(regexp_replace(coalesce(p_number, ''), '[^0-9]', '', 'g'), '');
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change where top-ups are sent';
  end if;
  if v_number ~ '^0(7|1)[0-9]{8}$' then v_number := '254' || substr(v_number, 2); end if;
  if v_number is not null and v_number !~ '^254(7|1)[0-9]{8}$' then raise exception 'Enter a Kenyan mobile number'; end if;
  if p_enabled and (v_number is null or char_length(btrim(coalesce(p_name, ''))) < 2) then
    raise exception 'Set the number and the name M-Pesa shows before switching Send Money on';
  end if;
  select jsonb_build_object('enabled', send_money_enabled, 'number', send_money_number, 'name', send_money_name)
    into before from public.fee_settings where id = 1;
  update public.fee_settings
     set send_money_enabled = coalesce(p_enabled, false), send_money_number = v_number,
         send_money_name = nullif(btrim(coalesce(p_name, '')), ''), updated_at = now(), updated_by = auth.uid()
   where id = 1;
  perform public.write_audit('fees.send_money_changed', 'fee_settings', '1', jsonb_build_object(
    'before', before, 'after', jsonb_build_object('enabled', coalesce(p_enabled, false), 'number', v_number,
      'name', nullif(btrim(coalesce(p_name, '')), ''))));
end $$;

revoke all on function public.send_money_details(), public.claim_send_money_topup(bigint, text, text),
  public.my_send_money_topups(), public.pending_send_money_topups(),
  public.decide_send_money_topup(uuid, boolean, text), public.set_send_money_topups(boolean, text, text)
  from public, anon;
grant execute on function public.send_money_details(), public.claim_send_money_topup(bigint, text, text),
  public.my_send_money_topups(), public.pending_send_money_topups(),
  public.decide_send_money_topup(uuid, boolean, text), public.set_send_money_topups(boolean, text, text)
  to authenticated;
