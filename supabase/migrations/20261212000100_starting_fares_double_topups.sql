-- Starting fares and the top-up bonus (James, 12 Dec 2026, 08:47 EAT).
--
-- 1. Starting fares (the "from" price on Home, and the least a quick ride can cost):
--      boda boda KSh 50 (was 100), tuk-tuk KSh 50 (was 150), taxi KSh 100 (was 250).
--    For those prices to be real, the starting charge (base) also comes down, otherwise even the
--    shortest trip cost more than the minimum (boda KSh 60, tuk-tuk KSh 80, taxi KSh 110):
--      boda boda base KSh 30 (was 50), tuk-tuk KSh 30 (was 70), taxi KSh 60 (was 100).
--    Per-km, per-minute and night prices are unchanged. The owner can change all of them on the admin
--    Fares page.
--
-- 2. Top-up bonus: a person's FIRST TWO top-ups are each doubled, with no limit other than the
--    largest top-up allowed (KSh 250,000). It replaces "first top-up doubled, up to KSh 100 extra".
--      Top up KSh 500 -> KSh 500 extra. Top up KSh 20,000 -> KSh 20,000 extra. The third top-up gets nothing.
--    Bonus money is fee credit like all wallet money: no withdrawals or transfers.
--
--    Settings (owner only, audited):
--      launch_settings.signup_bonus_minor   = the most one top-up's bonus can add. Now KSh 250,000.
--      launch_settings.bonus_topups         = how many top-ups are doubled. Now 2. (New.)
--      launch_settings.bonus_unlock_topup_minor = the smallest top-up that counts (KSh 10, unchanged).
--    Each person's promise is fixed when they join (signup_bonuses.amount_minor and .topups_to_match),
--    so later changes don't alter what someone has already been offered.
--
--    People who already have an account: their top-ups so far count towards the two. Someone who has
--    topped up once already (and had it matched up to KSh 100) gets their next top-up doubled; someone who
--    has topped up twice or more gets nothing more. Nobody's past bonus is changed or taken back.

-- ---------------------------------------------------------------------------
-- 1. Starting fares
-- ---------------------------------------------------------------------------

update public.fare_rules set minimum_minor = 5000,  base_minor = 3000 where country_code = 'KE' and vehicle_class = 'motorbike';
update public.fare_rules set minimum_minor = 5000,  base_minor = 3000 where country_code = 'KE' and vehicle_class = 'tuktuk';
update public.fare_rules set minimum_minor = 10000, base_minor = 6000 where country_code = 'KE' and vehicle_class = 'car';

-- ---------------------------------------------------------------------------
-- 2. Settings
-- ---------------------------------------------------------------------------

alter table public.launch_settings drop constraint launch_settings_signup_bonus_minor_check;
alter table public.launch_settings
  add constraint launch_settings_signup_bonus_minor_check
  check (signup_bonus_minor between 0 and 25000000 and signup_bonus_minor % 100 = 0);   -- up to KSh 250,000
alter table public.launch_settings
  add column bonus_topups smallint not null default 2 check (bonus_topups between 1 and 10);
alter table public.launch_settings alter column signup_bonus_minor set default 25000000;

update public.launch_settings set signup_bonus_minor = 25000000, bonus_topups = 2, updated_at = now() where id = 1;

-- ---------------------------------------------------------------------------
-- Per person
-- ---------------------------------------------------------------------------

alter table public.signup_bonuses
  add column topups_to_match smallint not null default 1 check (topups_to_match between 1 and 10),
  add column topups_matched  smallint not null default 0 check (topups_matched >= 0);

-- One row per matched top-up, so a top-up can never be matched twice.
create table public.signup_bonus_matches (
  payment_intent_id  uuid primary key references public.payment_intents (id),
  user_id            uuid not null references auth.users (id) on delete cascade,
  amount_minor       bigint not null check (amount_minor > 0),
  created_at         timestamptz not null default now()
);
create index signup_bonus_matches_user on public.signup_bonus_matches (user_id);
alter table public.signup_bonus_matches enable row level security;
create policy "Users read their own bonus matches" on public.signup_bonus_matches for select to authenticated
  using (user_id = auth.uid());
grant select on public.signup_bonus_matches to authenticated;

-- Earlier matches (one top-up at most each) recorded in the new table.
insert into public.signup_bonus_matches (payment_intent_id, user_id, amount_minor, created_at)
select b.payment_intent_id, b.user_id, e.amount_minor, b.unlocked_at
  from public.signup_bonuses b
  join lateral (select amount_minor from public.wallet_entries w
                 where w.user_id = b.user_id and w.kind = 'bonus' order by w.created_at limit 1) e on true
 where b.unlocked_at is not null and b.payment_intent_id is not null
on conflict do nothing;

-- Everyone gets a row, including people who joined while the bonus was off.
insert into public.signup_bonuses (user_id, amount_minor)
select p.id, 25000000 from public.profiles p
on conflict do nothing;

-- Count the qualifying top-ups each person has already made (at most 2) and apply the new offer.
with done as (
  select b.user_id,
         least(2, (select count(*) from public.payment_intents pi
                    where pi.user_id = b.user_id and pi.purpose = 'wallet_topup' and pi.status = 'succeeded'
                      and pi.amount * 100 >= (select bonus_unlock_topup_minor from public.launch_settings where id = 1)))::smallint n
    from public.signup_bonuses b
)
update public.signup_bonuses b
   set topups_to_match = 2,
       topups_matched  = done.n,
       amount_minor    = 25000000,
       unlocked_at     = case when done.n >= 2 then coalesce(b.unlocked_at, now()) else null end
  from done
 where done.user_id = b.user_id;

-- New sign-ups get the offer that is current when they join.
create or replace function public.grant_signup_bonus() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.launch_settings;
begin
  select * into s from public.launch_settings where id = 1;
  if coalesce(s.signup_bonus_minor, 0) > 0 then
    insert into public.signup_bonuses (user_id, amount_minor, topups_to_match)
    values (new.id, s.signup_bonus_minor, s.bonus_topups) on conflict do nothing;
  end if;
  return new;
end $$;

-- Doubles a qualifying top-up while the person still has matched top-ups left: adds the top-up amount,
-- up to their per-top-up limit. Idempotent per top-up.
create or replace function public.unlock_signup_bonus(p_user uuid, p_intent uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  b public.signup_bonuses;
  v_topup bigint;
  v_amount bigint;
  v_n smallint;
begin
  select * into b from public.signup_bonuses where user_id = p_user and unlocked_at is null for update;
  if b.user_id is null or b.topups_matched >= b.topups_to_match then return 0; end if;
  if exists (select 1 from public.signup_bonus_matches where payment_intent_id = p_intent) then return 0; end if;
  select amount * 100 into v_topup from public.payment_intents
   where id = p_intent and user_id = p_user and purpose = 'wallet_topup' and status = 'succeeded';
  if coalesce(v_topup, 0) <= 0 then return 0; end if;
  v_amount := least(v_topup, b.amount_minor);
  v_n := b.topups_matched + 1;
  perform 1 from public.wallets where user_id = p_user for update;
  perform public.wallet_post(p_user, 'bonus', v_amount, 'BON',
    case when b.topups_to_match = 1 then 'First top-up bonus'
         else 'Top-up bonus (' || v_n || ' of ' || b.topups_to_match || ')' end);
  insert into public.signup_bonus_matches (payment_intent_id, user_id, amount_minor) values (p_intent, p_user, v_amount);
  update public.signup_bonuses
     set topups_matched = v_n,
         payment_intent_id = p_intent,
         unlocked_at = case when v_n >= b.topups_to_match then now() else null end
   where user_id = p_user;
  return v_amount;
end $$;

-- The signed-in person's offer, for the wallet screen. "unlocked" now means "all matched top-ups used".
drop function public.my_signup_bonus();
create function public.my_signup_bonus()
returns table (amount_minor bigint, unlocked boolean, unlock_topup_minor bigint, topups_left int, topups_total int)
language sql stable security definer set search_path = public as $$
  select b.amount_minor, b.unlocked_at is not null, s.bonus_unlock_topup_minor,
         greatest(0, b.topups_to_match - b.topups_matched)::int, b.topups_to_match::int
  from public.signup_bonuses b cross join public.launch_settings s
  where b.user_id = auth.uid() and s.id = 1
$$;

-- Owner setting, now with the number of top-ups that are doubled.
drop function public.set_launch_settings(boolean, bigint, bigint);
create function public.set_launch_settings(p_pilot_quick_start boolean, p_signup_bonus_minor bigint,
                                           p_bonus_unlock_topup_minor bigint, p_bonus_topups int default null)
returns void language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change pilot settings';
  end if;
  if p_signup_bonus_minor is not null and (p_signup_bonus_minor < 0 or p_signup_bonus_minor > 25000000 or p_signup_bonus_minor % 100 <> 0) then
    raise exception 'The most one top-up bonus can add must be whole shillings from KSh 0 to KSh 250,000';
  end if;
  if p_bonus_unlock_topup_minor is not null and (p_bonus_unlock_topup_minor < 100 or p_bonus_unlock_topup_minor > 100000
                                                 or p_bonus_unlock_topup_minor % 100 <> 0) then
    raise exception 'The smallest top-up that is matched must be whole shillings from KSh 1 to KSh 1,000';
  end if;
  if p_bonus_topups is not null and (p_bonus_topups < 1 or p_bonus_topups > 10) then
    raise exception 'The number of doubled top-ups must be from 1 to 10';
  end if;
  select to_jsonb(s) - 'updated_at' - 'updated_by' into before from public.launch_settings s where id = 1;
  update public.launch_settings
     set pilot_quick_start = coalesce(p_pilot_quick_start, pilot_quick_start),
         signup_bonus_minor = coalesce(p_signup_bonus_minor, signup_bonus_minor),
         bonus_unlock_topup_minor = coalesce(p_bonus_unlock_topup_minor, bonus_unlock_topup_minor),
         bonus_topups = coalesce(p_bonus_topups, bonus_topups),
         updated_at = now(), updated_by = auth.uid()
   where id = 1;
  perform public.write_audit('pilot.settings_changed', 'launch_settings', '1', jsonb_build_object(
    'before', before,
    'after', (select to_jsonb(s) - 'updated_at' - 'updated_by' from public.launch_settings s where id = 1)));
end $$;

revoke execute on function public.my_signup_bonus(), public.set_launch_settings(boolean, bigint, bigint, int) from public, anon;
grant execute on function public.my_signup_bonus(), public.set_launch_settings(boolean, bigint, bigint, int) to authenticated;
