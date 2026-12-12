-- Invite friends (James, 12 Dec 2026, 10:53 EAT).
--
--   * Every person has their own invite code (and a share message with the download link).
--   * A friend who joins enters the code (in the wallet's "Promo or invite code" box) before their first
--     top-up. When that friend's first top-up succeeds, the person who invited them gets the same amount
--     in their wallet, up to KSh 20. Once per friend. It is fee credit like all wallet money.
--   * The friend still gets their own doubled top-ups as usual.
--
-- Owner settings (audited): launch_settings.referral_reward_max_minor (KSh 20; 0 switches rewards off)
-- and launch_settings.download_url (the link the share message uses; Expo links expire after about a
-- month, so the owner can point it at a store page or a lasting download link).

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

alter table public.launch_settings
  add column referral_reward_max_minor bigint not null default 2000
    check (referral_reward_max_minor between 0 and 100000 and referral_reward_max_minor % 100 = 0),
  add column download_url text
    check (download_url is null or (download_url ~ '^https://' and char_length(download_url) <= 500));

update public.launch_settings
   set download_url = 'https://expo.dev/artifacts/eas/XtyFGU6jlGJOrKur7Qx0m2f3y2V8H9C0Ue74GZgTNs4.apk', updated_at = now()
 where id = 1;

create or replace function public.set_invite_settings(p_reward_max_minor bigint, p_download_url text)
returns void language plpgsql security definer set search_path = public as $$
declare
  before jsonb;
  v_url text := nullif(btrim(coalesce(p_download_url, '')), '');
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change invite settings';
  end if;
  if p_reward_max_minor is not null and (p_reward_max_minor < 0 or p_reward_max_minor > 100000 or p_reward_max_minor % 100 <> 0) then
    raise exception 'The invite reward must be whole shillings from KSh 0 to KSh 1,000';
  end if;
  if v_url is not null and (v_url !~ '^https://' or char_length(v_url) > 500) then
    raise exception 'The download link must start with https://';
  end if;
  select jsonb_build_object('referral_reward_max_minor', referral_reward_max_minor, 'download_url', download_url)
    into before from public.launch_settings where id = 1;
  update public.launch_settings
     set referral_reward_max_minor = coalesce(p_reward_max_minor, referral_reward_max_minor),
         download_url = case when p_download_url is null then download_url else v_url end,
         updated_at = now(), updated_by = auth.uid()
   where id = 1;
  perform public.write_audit('invites.settings_changed', 'launch_settings', '1', jsonb_build_object(
    'before', before,
    'after', (select jsonb_build_object('referral_reward_max_minor', referral_reward_max_minor, 'download_url', download_url)
                from public.launch_settings where id = 1)));
end $$;

-- ---------------------------------------------------------------------------
-- Invite codes: the first letters of the person's first name plus 3 characters that are easy to read
-- out (no 0/O, 1/I), for example JAMES7K2. Never changes once made.
-- ---------------------------------------------------------------------------

alter table public.profiles add column invite_code text unique check (invite_code ~ '^[A-Z0-9]{4,12}$');

create or replace function public.new_invite_code(p_name text) returns text
language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_stem text := left(regexp_replace(upper(split_part(btrim(coalesce(p_name, '')), ' ', 1)), '[^A-Z]', '', 'g'), 6);
  v_code text;
  i int;
  tries int := 0;
begin
  if char_length(v_stem) < 2 then v_stem := 'SOJ'; end if;
  loop
    v_code := v_stem;
    for i in 1..(case when tries < 20 then 3 else 5 end) loop
      v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.profiles where invite_code = v_code)
          and not exists (select 1 from public.promo_codes where code = v_code);
    tries := tries + 1;
  end loop;
  return v_code;
end $$;

create or replace function public.profiles_set_invite_code() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.invite_code is null then new.invite_code := public.new_invite_code(new.display_name); end if;
  return new;
end $$;
create trigger profiles_set_invite_code before insert on public.profiles
  for each row execute function public.profiles_set_invite_code();

-- Nobody changes their own code.
create or replace function public.profiles_keep_invite_code() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.invite_code is not null and new.invite_code is distinct from old.invite_code then
    new.invite_code := old.invite_code;
  end if;
  return new;
end $$;
create trigger profiles_keep_invite_code before update on public.profiles
  for each row execute function public.profiles_keep_invite_code();

do $$
declare r record;
begin
  for r in select id, display_name from public.profiles where invite_code is null loop
    update public.profiles set invite_code = public.new_invite_code(r.display_name) where id = r.id;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Who invited whom, and the reward
-- ---------------------------------------------------------------------------

create table public.referrals (
  invitee_id         uuid primary key references auth.users (id) on delete cascade,
  inviter_id         uuid not null references auth.users (id) on delete cascade,
  created_at         timestamptz not null default now(),
  rewarded_at        timestamptz,
  reward_minor       bigint check (reward_minor is null or reward_minor > 0),
  payment_intent_id  uuid references public.payment_intents (id),   -- the friend's first top-up
  check (invitee_id <> inviter_id)
);
create index referrals_inviter_idx on public.referrals (inviter_id, created_at desc);
alter table public.referrals enable row level security;
create policy "People read invites they sent or used" on public.referrals for select to authenticated
  using (inviter_id = auth.uid() or invitee_id = auth.uid());
grant select on public.referrals to authenticated;

-- Has this person already had a successful top-up? Invite codes only count before the first one.
create or replace function public.has_topped_up(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payment_intents
                  where user_id = p_user and purpose = 'wallet_topup' and status = 'succeeded')
$$;

-- Records the invite for the signed-in person. Returns the inviter's first name, or raises a friendly error.
create or replace function public.use_invite_code(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  v_code text := public.normalise_promo_code(p_code);
  v_inviter public.profiles;
begin
  if uid is null then raise exception 'Sign in to use an invite code'; end if;
  select * into v_inviter from public.profiles where invite_code = v_code;
  if v_inviter.id is null then raise exception 'That invite code isn''t valid. Check it and try again.'; end if;
  if v_inviter.id = uid then raise exception 'That''s your own invite code. Share it with friends instead.'; end if;
  if exists (select 1 from public.referrals where invitee_id = uid) then
    raise exception 'You have already used an invite code.';
  end if;
  if public.has_topped_up(uid) then
    raise exception 'Invite codes work only before your first top-up.';
  end if;
  insert into public.referrals (invitee_id, inviter_id) values (uid, v_inviter.id);
  return split_part(btrim(v_inviter.display_name), ' ', 1);
end $$;

-- Pays the inviter when the friend's first top-up succeeds: the same amount, up to the reward limit.
create or replace function public.reward_referral(p_invitee uuid, p_intent uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  r public.referrals;
  v_topup bigint;
  v_cap bigint := (select referral_reward_max_minor from public.launch_settings where id = 1);
  v_amount bigint;
  v_name text;
begin
  select * into r from public.referrals where invitee_id = p_invitee and rewarded_at is null for update;
  if r.invitee_id is null or coalesce(v_cap, 0) <= 0 then return 0; end if;
  -- Only the friend's first successful top-up counts.
  if exists (select 1 from public.payment_intents
              where user_id = p_invitee and purpose = 'wallet_topup' and status = 'succeeded' and id <> p_intent
                and created_at <= (select created_at from public.payment_intents where id = p_intent)) then
    update public.referrals set rewarded_at = now() where invitee_id = p_invitee;   -- closed with no reward
    return 0;
  end if;
  select amount * 100 into v_topup from public.payment_intents
   where id = p_intent and user_id = p_invitee and purpose = 'wallet_topup' and status = 'succeeded';
  if coalesce(v_topup, 0) <= 0 then return 0; end if;
  v_amount := least(v_topup, v_cap);
  select split_part(btrim(display_name), ' ', 1) into v_name from public.profiles where id = p_invitee;
  perform 1 from public.wallets where user_id = r.inviter_id for update;
  perform public.wallet_post(r.inviter_id, 'referral', v_amount, 'REF', 'Invite reward: ' || coalesce(v_name, 'a friend') || ' joined');
  update public.referrals set rewarded_at = now(), reward_minor = v_amount, payment_intent_id = p_intent
   where invitee_id = p_invitee;
  return v_amount;
end $$;

create or replace function public.payment_intents_reward_referral() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.purpose = 'wallet_topup' and new.status = 'succeeded' and old.status is distinct from 'succeeded' then
    perform public.reward_referral(new.user_id, new.id);
  end if;
  return new;
end $$;
create trigger payment_intents_reward_referral after update of status on public.payment_intents
  for each row execute function public.payment_intents_reward_referral();

-- ---------------------------------------------------------------------------
-- The wallet's code box takes promo codes and invite codes
-- ---------------------------------------------------------------------------

-- As before for promo codes. A code that isn't a promo code but is someone's invite code is recorded as
-- an invite: ok = true, amount 0, and message = the inviter's first name.
create or replace function public.redeem_promo_code(p_code text)
returns table (ok boolean, message text, amount_minor bigint, balance_minor bigint)
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  v_code text := public.normalise_promo_code(p_code);
  pc public.promo_codes;
  v_after bigint;
  v_name text;
begin
  if uid is null then raise exception 'Sign in to use a promo code'; end if;
  if (select count(*) from public.promo_attempts where user_id = uid and attempted_at > now() - interval '1 hour') >= 10 then
    return query select false, 'Too many wrong codes. Please try again in an hour.'::text, 0::bigint, public.wallet_balance(uid);
    return;
  end if;

  select * into pc from public.promo_codes where code = v_code for update;
  if pc.id is null and exists (select 1 from public.profiles where invite_code = v_code) then
    begin
      v_name := public.use_invite_code(v_code);
    exception when raise_exception then
      return query select false, sqlerrm, 0::bigint, public.wallet_balance(uid);
      return;
    end;
    return query select true, v_name, 0::bigint, public.wallet_balance(uid);
    return;
  end if;
  if pc.id is null or not pc.active then
    insert into public.promo_attempts (user_id) values (uid);
    return query select false, 'That code isn''t valid. Check it and try again.'::text, 0::bigint, public.wallet_balance(uid);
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

-- A new promo code can't take a name that is already someone's invite code.
create or replace function public.promo_codes_not_invite() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.profiles where invite_code = new.code) then
    raise exception 'That code already exists';
  end if;
  return new;
end $$;
create trigger promo_codes_not_invite before insert on public.promo_codes
  for each row execute function public.promo_codes_not_invite();

-- ---------------------------------------------------------------------------
-- For the app's Invite friends screen
-- ---------------------------------------------------------------------------

create or replace function public.my_invites()
returns table (invite_code text, download_url text, reward_max_minor bigint, joined int, rewarded int,
               earned_minor bigint, invited_by text, can_use_code boolean)
language sql stable security definer set search_path = public as $$
  select p.invite_code, s.download_url, s.referral_reward_max_minor,
    (select count(*) from public.referrals r where r.inviter_id = p.id)::int,
    (select count(*) from public.referrals r where r.inviter_id = p.id and r.reward_minor is not null)::int,
    coalesce((select sum(r.reward_minor) from public.referrals r where r.inviter_id = p.id), 0)::bigint,
    (select split_part(btrim(i.display_name), ' ', 1) from public.referrals r join public.profiles i on i.id = r.inviter_id
      where r.invitee_id = p.id),
    not exists (select 1 from public.referrals r where r.invitee_id = p.id) and not public.has_topped_up(p.id)
  from public.profiles p cross join public.launch_settings s
  where p.id = auth.uid() and s.id = 1
$$;

-- For the admin site: who brought in the most people.
create or replace function public.invite_leaderboard()
returns table (user_id uuid, display_name text, invite_code text, joined int, rewarded int, earned_minor bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrators only'; end if;
  return query
    select p.id, p.display_name, p.invite_code, count(r.*)::int, count(r.reward_minor)::int,
           coalesce(sum(r.reward_minor), 0)::bigint
      from public.referrals r join public.profiles p on p.id = r.inviter_id
     group by p.id, p.display_name, p.invite_code
     order by count(r.*) desc, p.display_name
     limit 100;
end $$;

revoke execute on function
  public.set_invite_settings(bigint, text), public.new_invite_code(text), public.profiles_set_invite_code(),
  public.profiles_keep_invite_code(), public.has_topped_up(uuid), public.use_invite_code(text),
  public.reward_referral(uuid, uuid), public.payment_intents_reward_referral(), public.promo_codes_not_invite(),
  public.my_invites(), public.invite_leaderboard()
  from public, anon;
revoke execute on function public.redeem_promo_code(text) from public, anon;

grant execute on function
  public.set_invite_settings(bigint, text), public.use_invite_code(text), public.my_invites(),
  public.invite_leaderboard(), public.redeem_promo_code(text)
  to authenticated;
