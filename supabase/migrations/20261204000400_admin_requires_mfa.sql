-- Administrator powers require two-factor sign-in.
--
-- A stolen password alone must not let anyone review documents, read other users' data, manage
-- administrators or read the audit log. Supabase marks a session that has passed a second factor
-- (an authenticator app code) with "aal": "aal2" in its JWT. From here on, a user's administrator
-- role only counts in such a session. Without it they are treated as an ordinary user, so every
-- policy and function built on admin_role_of() and is_admin() is covered at once.
--
-- Administrators can still see their own platform_admins row without the second factor, so the
-- admin site can tell them to finish signing in.

create or replace function public.session_has_mfa() returns boolean
language sql stable as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
$$;

create or replace function public.admin_role_of(uid uuid) returns public.admin_role
language sql stable security definer set search_path = public as $$
  -- The current user's role counts only with two-factor sign-in. Looking up someone else's role
  -- (or calls made by the server itself, where auth.uid() is null) is unaffected.
  select role from public.platform_admins
   where user_id = uid
     and (uid is distinct from auth.uid() or public.session_has_mfa())
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.session_has_mfa()
     and exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

grant execute on function public.session_has_mfa() to authenticated;
