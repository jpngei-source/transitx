-- Keeping installed apps up to date (James, 13 Dec 2026).
--
-- Most changes reach phones by themselves: the app downloads new screens and fixes when it opens
-- (Expo over-the-air updates), so nobody has to reinstall. Only changes to the app's native parts
-- need a new APK. For those the owner raises launch_settings.latest_app_version (on the admin Pilot
-- page, next to the download link); any phone running an older version then shows a
-- "New version of Sojona, download" banner that opens launch_settings.download_url.

alter table public.launch_settings
  add column latest_app_version text not null default '1.0.0'
    check (latest_app_version ~ '^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$');

-- Readable without signing in: the banner must reach people on the sign-in screen too, and both
-- values are public anyway (the download link is in every shared invite).
create or replace function public.app_update_info()
returns table (latest_app_version text, download_url text)
language sql stable security definer set search_path = public as $$
  select s.latest_app_version, s.download_url from public.launch_settings s where s.id = 1
$$;

create or replace function public.set_latest_app_version(p_version text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v text := btrim(coalesce(p_version, ''));
  before text;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change the latest app version';
  end if;
  if v !~ '^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$' then
    raise exception 'Write the version as three numbers, for example 1.0.1';
  end if;
  select latest_app_version into before from public.launch_settings where id = 1;
  update public.launch_settings set latest_app_version = v, updated_at = now(), updated_by = auth.uid() where id = 1;
  perform public.write_audit('app.latest_version_changed', 'launch_settings', '1',
    jsonb_build_object('before', before, 'after', v));
end $$;

revoke execute on function public.app_update_info(), public.set_latest_app_version(text) from public;
grant execute on function public.app_update_info() to anon, authenticated;
grant execute on function public.set_latest_app_version(text) to authenticated;
