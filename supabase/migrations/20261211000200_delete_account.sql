-- Delete account (Google Play requires apps with sign-up to offer it in the app and on the web).
--
-- Payment, fee and trip records must be kept (Kenyan tax and financial record rules, and the other
-- party's history), and several of them reference the user with ON DELETE RESTRICT. So deleting an
-- account means making it anonymous and unusable, not removing every row:
--   * profile name, phone and email wiped; the profile is marked deleted
--   * identity documents removed (the app deletes the files first; the rows go here)
--   * emergency contacts, push tokens, trip-share links, road help listings and open requests removed
--   * the sign-in email/phone freed so the person can start a new account later, and every session
--     ended, so the deleted account can never be signed into again
-- Any wallet balance is forfeited (it is prepaid fee credit and cannot be withdrawn).
-- Refused while a trip, booking or cargo job is still under way, so nobody is left stranded.

alter table public.profiles add column if not exists deleted_at timestamptz;

create or replace function public.delete_my_account(p_confirm text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if coalesce(upper(btrim(p_confirm)), '') <> 'DELETE' then
    raise exception 'Type DELETE to confirm' using errcode = '22023';
  end if;
  if exists (select 1 from public.profiles where id = me and deleted_at is not null) then
    return;
  end if;

  -- Nothing may be left half-done for another person.
  if exists (select 1 from public.rides
             where (passenger_id = me or driver_id = me)
               and status in ('searching', 'accepted', 'arrived', 'in_progress')) then
    raise exception 'Finish or cancel your current ride first' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.bookings b join public.journeys j on j.id = b.journey_id
             where (b.passenger_id = me or j.driver_id = me)
               and b.status in ('requested', 'confirmed')
               and j.status in ('scheduled', 'in_progress')) then
    raise exception 'Cancel your shared-ride bookings first' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.cargo_jobs
             where (owner_id = me or provider_id = me) and status in ('agreed', 'collected')) then
    raise exception 'Finish or cancel your cargo job first' using errcode = 'P0001';
  end if;

  -- Going offline and open requests.
  delete from public.driver_status where driver_id = me;
  update public.road_help_requests set status = 'cancelled' where user_id = me and status = 'open';
  update public.quote_requests set status = 'cancelled' where passenger_id = me and status = 'open';
  update public.journeys set status = 'cancelled'
   where driver_id = me and status = 'scheduled'
     and not exists (select 1 from public.bookings b where b.journey_id = journeys.id and b.status in ('requested', 'confirmed'));

  -- Personal data that has no reason to outlive the account.
  delete from public.push_tokens where user_id = me;
  delete from public.emergency_contacts where user_id = me;
  update public.trip_shares set revoked_at = now() where created_by = me and revoked_at is null;
  delete from public.road_help_listings where owner_id = me;
  delete from public.verification_documents d
   using public.verification_submissions s
   where s.id = d.submission_id and s.user_id = me;

  update public.profiles
     set display_name = 'Deleted user', phone = null, email = null, deleted_at = now()
   where id = me;

  -- Sign-in: free the email/phone for a new account and end every session.
  update auth.users
     set email = 'deleted+' || me::text || '@deleted.invalid',
         phone = null,
         raw_user_meta_data = '{}'::jsonb,
         banned_until = 'infinity'
   where id = me;
  delete from auth.identities where user_id = me;
  delete from auth.sessions where user_id = me;
end;
$$;

revoke all on function public.delete_my_account(text) from public, anon;
grant execute on function public.delete_my_account(text) to authenticated;
