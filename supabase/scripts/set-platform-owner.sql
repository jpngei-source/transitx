-- One-time setup: make yourself the TransitX platform owner.
--
-- Run this once in the Supabase dashboard (SQL Editor) of your own project, after replacing the
-- email address below with the one you sign in to the admin site with. It only works from the
-- dashboard or another server-side connection: the app and the admin site can never set an owner.
--
-- To hand the platform to someone else later, use the same pattern: delete the old owner row and
-- insert the new one between the two set_config lines, inside one transaction.

begin;

select set_config('transitx.owner_transfer', 'on', true);

insert into public.platform_admins (user_id, role)
select id, 'platform_owner'
  from public.profiles
 where lower(email) = lower('REPLACE_WITH_YOUR_EMAIL@example.com');

insert into public.audit_log (actor_id, action, entity, entity_id, details)
select user_id, 'owner.set', 'platform_admins', user_id::text, '{"via": "set-platform-owner.sql"}'::jsonb
  from public.platform_admins where role = 'platform_owner';

-- Shows the owner. If this returns no row, the email did not match a TransitX account: nothing
-- was changed, so fix the email and run it again.
select p.display_name, p.email, a.role, a.granted_at
  from public.platform_admins a join public.profiles p on p.id = a.user_id
 where a.role = 'platform_owner';

commit;
