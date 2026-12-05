-- First top-up bonus (James, 2026-12-05 11:21 EAT), replacing the flat KSh 20 welcome bonus:
--
--   * A person's first top-up is matched shilling for shilling, up to KSh 100.
--     Top up KSh 10 -> KSh 10 extra. Top up KSh 50 -> KSh 50 extra. Top up KSh 200 -> KSh 100 extra.
--   * Only the first top-up counts (the first one of at least the qualifying amount, KSh 10 today,
--     which is also the smallest top-up allowed). Later top-ups get nothing extra.
--   * It is fee credit like all wallet money: no withdrawals or transfers.
--
-- The existing settings keep their columns with new meanings, so nothing else has to change:
--   launch_settings.signup_bonus_minor        = the most the match can add (KSh 100). 0 switches it off.
--   launch_settings.bonus_unlock_topup_minor  = the smallest first top-up that is matched (KSh 10).
--   signup_bonuses.amount_minor               = the most this person's match can add, fixed when they
--                                               join so later changes don't alter their promise.
-- People who joined earlier and haven't topped up yet move from KSh 20 to the new match. People who
-- already received the KSh 20 have had their first top-up, so nothing changes for them.

alter table public.launch_settings alter column signup_bonus_minor set default 10000;
update public.launch_settings set signup_bonus_minor = 10000, updated_at = now() where id = 1;

update public.signup_bonuses set amount_minor = 10000 where unlocked_at is null;

-- Anyone without a bonus row who has never topped up (for example, joined while it was switched off).
insert into public.signup_bonuses (user_id, amount_minor)
select p.id, 10000 from public.profiles p
 where not exists (select 1 from public.payment_intents pi
                    where pi.user_id = p.id and pi.purpose = 'wallet_topup' and pi.status = 'succeeded')
on conflict do nothing;

-- Pays the match for the top-up that unlocks it: the top-up amount, up to the person's limit.
-- Idempotent: an unlocked bonus is never paid twice.
create or replace function public.unlock_signup_bonus(p_user uuid, p_intent uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  b public.signup_bonuses;
  v_topup bigint;
  v_amount bigint;
begin
  select * into b from public.signup_bonuses where user_id = p_user and unlocked_at is null for update;
  if b.user_id is null then return 0; end if;
  select amount * 100 into v_topup from public.payment_intents
   where id = p_intent and user_id = p_user and purpose = 'wallet_topup' and status = 'succeeded';
  if coalesce(v_topup, 0) <= 0 then return 0; end if;
  v_amount := least(v_topup, b.amount_minor);
  perform 1 from public.wallets where user_id = p_user for update;
  perform public.wallet_post(p_user, 'bonus', v_amount, 'BON', 'First top-up bonus');
  update public.signup_bonuses set unlocked_at = now(), payment_intent_id = p_intent where user_id = p_user;
  return v_amount;
end $$;

-- Same checks as before, with wording for the match.
create or replace function public.set_launch_settings(p_pilot_quick_start boolean, p_signup_bonus_minor bigint,
                                                      p_bonus_unlock_topup_minor bigint)
returns void language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change pilot settings';
  end if;
  if p_signup_bonus_minor is not null and (p_signup_bonus_minor < 0 or p_signup_bonus_minor > 100000 or p_signup_bonus_minor % 100 <> 0) then
    raise exception 'The most the first top-up bonus can add must be whole shillings from KSh 0 to KSh 1,000';
  end if;
  if p_bonus_unlock_topup_minor is not null and (p_bonus_unlock_topup_minor < 100 or p_bonus_unlock_topup_minor > 100000
                                                 or p_bonus_unlock_topup_minor % 100 <> 0) then
    raise exception 'The smallest top-up that is matched must be whole shillings from KSh 1 to KSh 1,000';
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
