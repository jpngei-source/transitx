-- Deleting promo codes (James, 2026-12-05).
-- A code nobody has used is removed completely. A code people have already used is taken off the
-- list and stops working, but its row and redemptions stay so wallet history and fee income still
-- add up. Owner only, and every delete is in the audit log.

alter table public.promo_codes add column deleted_at timestamptz;

create or replace function public.delete_promo_code(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare pc public.promo_codes;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can delete promo codes';
  end if;
  select * into pc from public.promo_codes where id = p_id and deleted_at is null for update;
  if pc.id is null then raise exception 'Promo code not found'; end if;
  if exists (select 1 from public.promo_redemptions where promo_code_id = pc.id) then
    update public.promo_codes set active = false, deleted_at = now() where id = pc.id;
  else
    delete from public.promo_codes where id = pc.id;
  end if;
  perform public.write_audit('promo.deleted', 'promo_codes', pc.code,
    jsonb_build_object('redemptions', pc.redemptions, 'amount_minor', pc.amount_minor));
  return pc.code;
end $$;

revoke all on function public.delete_promo_code(uuid) from public, anon;
grant execute on function public.delete_promo_code(uuid) to authenticated;

-- A deleted code can't be switched back on.
create or replace function public.set_promo_code_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can change promo codes';
  end if;
  update public.promo_codes set active = coalesce(p_active, active) where id = p_id and deleted_at is null returning code into v_code;
  if v_code is null then raise exception 'Promo code not found'; end if;
  perform public.write_audit(case when p_active then 'promo.activated' else 'promo.deactivated' end,
    'promo_codes', v_code, '{}'::jsonb);
end $$;

-- The admin list leaves deleted codes out.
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
    where p.deleted_at is null
    order by p.created_at desc;
end $$;
