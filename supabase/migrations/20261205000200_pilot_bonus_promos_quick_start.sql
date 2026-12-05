-- Pilot launch (testing in a small town with boda boda riders). James's rules, 2026-12-05:
--
--   * Welcome bonus: every wallet gets KSh 20 on sign-up. It stays locked until the person's first
--     top-up of KSh 10 or more is confirmed, then it is added to the balance once.
--   * Promo codes: the owner creates codes in the admin site; a person types one in the wallet and
--     the amount is added to their wallet straight away. Each person can use a code once.
--   * Quick start for drivers: while pilot quick start is on, a driver who has sent the front and back
--     of their national ID can go live straight away. Every other document still waits for an
--     administrator. If an administrator rejects the ID, quick start ends for that driver.
--   * Fully compliant: drivers whose ID and work documents are all approved show a "Fully compliant"
--     badge; drivers on quick start show "ID added".
--
-- Bonus and promo credit is fee credit like any other wallet money: no withdrawals or transfers.
-- The settings, every promo code and every change are owner-only and audited.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

create table public.launch_settings (
  id                        int primary key default 1 check (id = 1),
  pilot_quick_start         boolean not null default true,
  signup_bonus_minor        bigint not null default 2000 check (signup_bonus_minor between 0 and 100000 and signup_bonus_minor % 100 = 0),
  bonus_unlock_topup_minor  bigint not null default 1000 check (bonus_unlock_topup_minor between 100 and 100000 and bonus_unlock_topup_minor % 100 = 0),
  updated_at                timestamptz not null default now(),
  updated_by                uuid references auth.users (id)
);
insert into public.launch_settings (id) values (1);

create or replace function public.pilot_quick_start_on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select pilot_quick_start from public.launch_settings where id = 1), false)
$$;

create or replace function public.set_launch_settings(p_pilot_quick_start boolean, p_signup_bonus_minor bigint,
                                                      p_bonus_unlock_topup_minor bigint)
returns void language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change pilot settings';
  end if;
  if p_signup_bonus_minor is not null and (p_signup_bonus_minor < 0 or p_signup_bonus_minor > 100000 or p_signup_bonus_minor % 100 <> 0) then
    raise exception 'The welcome bonus must be whole shillings from KSh 0 to KSh 1,000';
  end if;
  if p_bonus_unlock_topup_minor is not null and (p_bonus_unlock_topup_minor < 100 or p_bonus_unlock_topup_minor > 100000
                                                 or p_bonus_unlock_topup_minor % 100 <> 0) then
    raise exception 'The top-up that unlocks the bonus must be whole shillings from KSh 1 to KSh 1,000';
  end if;
  select to_jsonb(s) - 'updated_at' - 'updated_by' into before from public.launch_settings s where id = 1;
  update public.launch_settings
     set pilot_quick_start = coalesce(p_pilot_quick_start, pilot_quick_start),
         signup_bonus_minor = coalesce(p_signup_bonus_minor, signup_bonus_minor),
         bonus_unlock_topup_minor = coalesce(p_bonus_unlock_topup_minor, bonus_unlock_topup_minor),
         updated_at = now(), updated_by = auth.uid()
   where id = 1;
  perform public.write_audit('pilot.settings_changed', 'launch_settings', '1', jsonb_build_object(
    'before', before,
    'after', (select to_jsonb(s) - 'updated_at' - 'updated_by' from public.launch_settings s where id = 1)));
end $$;

-- ---------------------------------------------------------------------------
-- Welcome bonus
-- ---------------------------------------------------------------------------

-- One row per person. The amount is fixed when they sign up, so later changes to the setting don't
-- alter a bonus someone has already been promised.
create table public.signup_bonuses (
  user_id            uuid primary key references auth.users (id) on delete cascade,
  amount_minor       bigint not null check (amount_minor > 0),
  granted_at         timestamptz not null default now(),
  unlocked_at        timestamptz,
  payment_intent_id  uuid references public.payment_intents (id)   -- the top-up that unlocked it
);

create or replace function public.grant_signup_bonus() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_amount bigint := (select signup_bonus_minor from public.launch_settings where id = 1);
begin
  if coalesce(v_amount, 0) > 0 then
    insert into public.signup_bonuses (user_id, amount_minor) values (new.id, v_amount) on conflict do nothing;
  end if;
  return new;
end $$;
create trigger profiles_grant_signup_bonus after insert on public.profiles
  for each row execute function public.grant_signup_bonus();

-- Adds a locked bonus to the wallet. Idempotent: an unlocked bonus is never paid twice.
create or replace function public.unlock_signup_bonus(p_user uuid, p_intent uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare b public.signup_bonuses;
begin
  select * into b from public.signup_bonuses where user_id = p_user and unlocked_at is null for update;
  if b.user_id is null then return 0; end if;
  perform 1 from public.wallets where user_id = p_user for update;
  perform public.wallet_post(p_user, 'bonus', b.amount_minor, 'BON', 'Welcome bonus');
  update public.signup_bonuses set unlocked_at = now(), payment_intent_id = p_intent where user_id = p_user;
  return b.amount_minor;
end $$;

-- Runs after the top-up itself is credited (triggers fire in name order: credit_wallet, then this).
create or replace function public.payment_intents_unlock_bonus() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.purpose = 'wallet_topup' and new.status = 'succeeded' and old.status is distinct from 'succeeded'
     and new.amount * 100 >= (select bonus_unlock_topup_minor from public.launch_settings where id = 1) then
    perform public.unlock_signup_bonus(new.user_id, new.id);
  end if;
  return new;
end $$;
create trigger payment_intents_unlock_bonus after update of status on public.payment_intents
  for each row execute function public.payment_intents_unlock_bonus();

-- Everyone who already has an account gets the bonus too. Anyone who has already made a qualifying
-- top-up gets it straight away.
insert into public.signup_bonuses (user_id, amount_minor)
select p.id, s.signup_bonus_minor from public.profiles p cross join public.launch_settings s
 where s.signup_bonus_minor > 0
on conflict do nothing;

do $$
declare r record;
begin
  for r in
    select distinct on (pi.user_id) pi.user_id, pi.id
      from public.payment_intents pi
      join public.signup_bonuses b on b.user_id = pi.user_id and b.unlocked_at is null
     where pi.purpose = 'wallet_topup' and pi.status = 'succeeded'
       and pi.amount * 100 >= (select bonus_unlock_topup_minor from public.launch_settings where id = 1)
     order by pi.user_id, pi.created_at
  loop
    perform public.unlock_signup_bonus(r.user_id, r.id);
  end loop;
end $$;

-- The signed-in person's bonus, for the wallet screen.
create or replace function public.my_signup_bonus()
returns table (amount_minor bigint, unlocked boolean, unlock_topup_minor bigint)
language sql stable security definer set search_path = public as $$
  select b.amount_minor, b.unlocked_at is not null, s.bonus_unlock_topup_minor
  from public.signup_bonuses b cross join public.launch_settings s
  where b.user_id = auth.uid() and s.id = 1
$$;

-- ---------------------------------------------------------------------------
-- Promo codes
-- ---------------------------------------------------------------------------

create table public.promo_codes (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique check (code ~ '^[A-Z0-9]{4,20}$'),
  amount_minor     bigint not null check (amount_minor between 100 and 100000 and amount_minor % 100 = 0),
  max_redemptions  int check (max_redemptions is null or max_redemptions between 1 and 100000),
  redemptions      int not null default 0 check (redemptions >= 0),
  expires_at       timestamptz,
  active           boolean not null default true,
  note             text check (note is null or char_length(note) <= 200),
  created_by       uuid references auth.users (id),
  created_at       timestamptz not null default now(),
  check (max_redemptions is null or redemptions <= max_redemptions)
);

create table public.promo_redemptions (
  id             uuid primary key default gen_random_uuid(),
  promo_code_id  uuid not null references public.promo_codes (id),
  user_id        uuid not null references auth.users (id) on delete cascade,
  amount_minor   bigint not null check (amount_minor > 0),
  created_at     timestamptz not null default now(),
  unique (promo_code_id, user_id)
);
create index promo_redemptions_user_idx on public.promo_redemptions (user_id, created_at desc);

-- Wrong codes, so nobody can guess codes by trying thousands of them.
create table public.promo_attempts (
  user_id       uuid not null references auth.users (id) on delete cascade,
  attempted_at  timestamptz not null default now()
);
create index promo_attempts_user_idx on public.promo_attempts (user_id, attempted_at desc);

-- Typed codes are forgiving: spaces and dashes are ignored and case doesn't matter.
create or replace function public.normalise_promo_code(p_code text) returns text
language sql immutable as $$
  select upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'))
$$;

-- Redeems a code for the signed-in person. Returns ok = false with a message (rather than raising)
-- so that wrong attempts are kept and counted.
create or replace function public.redeem_promo_code(p_code text)
returns table (ok boolean, message text, amount_minor bigint, balance_minor bigint)
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  v_code text := public.normalise_promo_code(p_code);
  pc public.promo_codes;
  v_after bigint;
begin
  if uid is null then raise exception 'Sign in to use a promo code'; end if;
  if (select count(*) from public.promo_attempts where user_id = uid and attempted_at > now() - interval '1 hour') >= 10 then
    return query select false, 'Too many wrong codes. Please try again in an hour.'::text, 0::bigint, public.wallet_balance(uid);
    return;
  end if;

  select * into pc from public.promo_codes where code = v_code for update;
  if pc.id is null or not pc.active then
    insert into public.promo_attempts (user_id) values (uid);
    return query select false, 'That promo code isn''t valid. Check it and try again.'::text, 0::bigint, public.wallet_balance(uid);
    return;
  end if;
  if pc.expires_at is not null and pc.expires_at <= now() then
    insert into public.promo_attempts (user_id) values (uid);
    return query select false, 'That promo code has expired.'::text, 0::bigint, public.wallet_balance(uid);
    return;
  end if;
  if exists (select 1 from public.promo_redemptions where promo_code_id = pc.id and user_id = uid) then
    return query select false, 'You have already used this promo code.'::text, 0::bigint, public.wallet_balance(uid);
    return;
  end if;
  if pc.max_redemptions is not null and pc.redemptions >= pc.max_redemptions then
    return query select false, 'This promo code has been used up.'::text, 0::bigint, public.wallet_balance(uid);
    return;
  end if;

  update public.promo_codes set redemptions = redemptions + 1 where id = pc.id;
  insert into public.promo_redemptions (promo_code_id, user_id, amount_minor) values (pc.id, uid, pc.amount_minor);
  perform 1 from public.wallets where user_id = uid for update;
  v_after := public.wallet_post(uid, 'promo', pc.amount_minor, 'PRO', 'Promo code ' || pc.code);
  return query select true, null::text, pc.amount_minor, v_after;
end $$;

-- Creates a code. Leave the code empty to get a random one that is easy to read out (no 0/O, 1/I).
create or replace function public.create_promo_code(p_code text, p_amount_minor bigint, p_max_redemptions int default null,
                                                    p_expires_at timestamptz default null, p_note text default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_code text := public.normalise_promo_code(p_code);
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can create promo codes';
  end if;
  if p_amount_minor is null or p_amount_minor < 100 or p_amount_minor > 100000 or p_amount_minor % 100 <> 0 then
    raise exception 'The amount must be whole shillings from KSh 1 to KSh 1,000';
  end if;
  if p_max_redemptions is not null and (p_max_redemptions < 1 or p_max_redemptions > 100000) then
    raise exception 'The number of uses must be from 1 to 100,000, or left empty for no limit';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then raise exception 'The expiry must be in the future'; end if;
  if v_code = '' then
    loop
      v_code := '';
      for i in 1..8 loop
        v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
      end loop;
      exit when not exists (select 1 from public.promo_codes where code = v_code);
    end loop;
  elsif v_code !~ '^[A-Z0-9]{4,20}$' then
    raise exception 'A code is 4 to 20 letters and numbers';
  elsif exists (select 1 from public.promo_codes where code = v_code) then
    raise exception 'That code already exists';
  end if;
  insert into public.promo_codes (code, amount_minor, max_redemptions, expires_at, note, created_by)
  values (v_code, p_amount_minor, p_max_redemptions, p_expires_at, nullif(btrim(p_note), ''), auth.uid());
  perform public.write_audit('promo.created', 'promo_codes', v_code, jsonb_build_object(
    'amount_minor', p_amount_minor, 'max_redemptions', p_max_redemptions, 'expires_at', p_expires_at,
    'note', nullif(btrim(p_note), '')));
  return v_code;
end $$;

create or replace function public.set_promo_code_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change promo codes';
  end if;
  update public.promo_codes set active = coalesce(p_active, active) where id = p_id returning code into v_code;
  if v_code is null then raise exception 'Promo code not found'; end if;
  perform public.write_audit(case when p_active then 'promo.activated' else 'promo.deactivated' end,
    'promo_codes', v_code, '{}'::jsonb);
end $$;

-- Every code with how much it has given out, for the admin site.
create or replace function public.promo_code_list()
returns table (id uuid, code text, amount_minor bigint, max_redemptions int, redemptions int, credited_minor bigint,
               expires_at timestamptz, active boolean, note text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    select p.id, p.code, p.amount_minor, p.max_redemptions, p.redemptions,
      coalesce((select sum(r.amount_minor) from public.promo_redemptions r where r.promo_code_id = p.id), 0)::bigint,
      p.expires_at, p.active, p.note, p.created_at
    from public.promo_codes p
    order by p.created_at desc;
end $$;

-- ---------------------------------------------------------------------------
-- Quick start for drivers and the Fully compliant badge
-- ---------------------------------------------------------------------------

-- National ID front and back are the identity documents now. Passport and selfie stay available
-- but are optional, so a boda rider can finish with two photos.
insert into public.verification_requirements
  (country_code, capability, document_type, label, why, mandatory, has_expiry, sort_order) values
  ('KE', 'identity', 'national_id_front', 'National ID, front', 'Confirms who you are', true, false, 1),
  ('KE', 'identity', 'national_id_back', 'National ID, back', 'Confirms who you are', true, false, 2)
on conflict (country_code, capability, document_type) do nothing;
update public.verification_requirements
   set mandatory = false, sort_order = 3, label = 'Passport (only if you have no national ID)'
 where country_code = 'KE' and capability = 'identity' and document_type = 'national_id_or_passport';
update public.verification_requirements
   set mandatory = false, sort_order = 4, why = 'Matches your face to your ID, and speeds up full approval'
 where country_code = 'KE' and capability = 'identity' and document_type = 'selfie';

-- Has this person sent their ID for checking (front and back), or had it approved?
create or replace function public.id_submitted(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_capability(p_user, 'identity') or exists (
    select 1 from public.verification_submissions s
     where s.user_id = p_user and s.capability = 'identity' and s.status = 'pending'
       and exists (select 1 from public.verification_documents d where d.submission_id = s.id and d.document_type = 'national_id_front')
       and exists (select 1 from public.verification_documents d where d.submission_id = s.id and d.document_type = 'national_id_back'))
$$;

-- Quick start: during the pilot, an ID sent for checking is enough to drive.
create or replace function public.pilot_quick_start_ok(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.pilot_quick_start_on() and public.id_submitted(p_user)
$$;

create or replace function public.can_drive_on_demand(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'drive_commercial_passengers'))
      or public.pilot_quick_start_ok(p_user)
$$;

create or replace function public.can_share_journeys(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'share_private_journeys'))
      or public.pilot_quick_start_ok(p_user)
$$;

create or replace function public.can_carry_cargo(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (public.has_capability(p_user, 'identity') and public.has_capability(p_user, 'carry_cargo_for_hire'))
      or public.pilot_quick_start_ok(p_user)
$$;

-- Badges other people see. 'provider_verified' now needs the ID approved as well, and the app shows
-- it as "Fully compliant". 'id_submitted' is a driver on quick start whose papers are still with us.
create or replace function public.trust_badge(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when p.identity_verified_at is not null and exists (
           select 1 from public.verification_submissions s
            where s.user_id = p_user and s.capability not in ('identity', 'verified_business')
              and s.status = 'approved' and (s.expires_at is null or s.expires_at > now()))
      then 'provider_verified'
    when exists (select 1 from public.verification_submissions s
                  where s.user_id = p_user and s.capability not in ('identity', 'verified_business')
                    and s.status = 'pending')
      then 'provider_pending'
    when p.identity_verified_at is not null then 'identity_verified'
    when public.id_submitted(p_user) then 'id_submitted'
    when p.contact_verified_at is not null then 'contact_verified'
    else 'basic'
  end
  from public.profiles p where p.id = p_user
$$;

-- The driver's own standing, for the Drive screen.
create or replace function public.my_pilot_status()
returns table (pilot_quick_start boolean, id_submitted boolean, id_approved boolean, fully_compliant boolean)
language sql stable security definer set search_path = public as $$
  select public.pilot_quick_start_on(), public.id_submitted(auth.uid()), public.has_capability(auth.uid(), 'identity'),
    public.trust_badge(auth.uid()) = 'provider_verified'
  where auth.uid() is not null
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.launch_settings enable row level security;
alter table public.signup_bonuses enable row level security;
alter table public.promo_codes enable row level security;
alter table public.promo_redemptions enable row level security;
alter table public.promo_attempts enable row level security;

create policy "Anyone signed in reads pilot settings" on public.launch_settings for select to authenticated using (true);
create policy "Users read their own bonus" on public.signup_bonuses for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy "Users read their own promo redemptions" on public.promo_redemptions for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
-- promo_codes and promo_attempts have no policies: codes are read through promo_code_list() only.

grant select on public.launch_settings, public.signup_bonuses, public.promo_redemptions to authenticated;

revoke execute on function
  public.pilot_quick_start_on(), public.set_launch_settings(boolean, bigint, bigint),
  public.grant_signup_bonus(), public.unlock_signup_bonus(uuid, uuid), public.payment_intents_unlock_bonus(),
  public.my_signup_bonus(), public.normalise_promo_code(text), public.redeem_promo_code(text),
  public.create_promo_code(text, bigint, int, timestamptz, text), public.set_promo_code_active(uuid, boolean),
  public.promo_code_list(), public.id_submitted(uuid), public.pilot_quick_start_ok(uuid), public.my_pilot_status()
  from public, anon;

grant execute on function
  public.pilot_quick_start_on(), public.set_launch_settings(boolean, bigint, bigint), public.my_signup_bonus(),
  public.redeem_promo_code(text), public.create_promo_code(text, bigint, int, timestamptz, text),
  public.set_promo_code_active(uuid, boolean), public.promo_code_list(), public.my_pilot_status()
  to authenticated;
