-- The app is now called Sojona. New profiles created without a name get "Sojona user"
-- (the mobile app treats that as "no name yet" and asks for one). Existing placeholder
-- names from before the rename are updated too. Internal identifiers (schemas, settings such
-- as transitx.owner_transfer) are unchanged.

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name, phone, email, contact_verified_at)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), 'Sojona user'),
    nullif(new.phone, ''),
    nullif(new.email, ''),
    case when new.phone_confirmed_at is not null or new.email_confirmed_at is not null then now() end
  );
  insert into public.user_roles (user_id, role) values (new.id, 'passenger');
  return new;
end $$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

update public.profiles set display_name = 'Sojona user' where display_name = 'TransitX user';
