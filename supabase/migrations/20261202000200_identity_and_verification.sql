-- Identity, roles, progressive verification, platform administration and audit log.
--
-- Principles:
--   * Sign-up needs only a name and a verified phone or email; everything else is asked for
--     when a user wants a capability that needs it.
--   * Verification is granted per capability and per country, from requirement rows that
--     administrators can change without code.
--   * Only the platform owner can manage administrators. Exactly one owner exists.
--   * The audit log is append-only.

-- ---------------------------------------------------------------------------
-- Countries
-- ---------------------------------------------------------------------------

create table public.countries (
  code             char(2) primary key,                 -- ISO 3166-1 alpha-2
  name             text not null,
  currency         char(3) not null,                    -- ISO 4217
  default_language text not null,
  languages        text[] not null,
  time_zone        text not null,
  phone_prefix     text not null,
  enabled          boolean not null default false
);

insert into public.countries (code, name, currency, default_language, languages, time_zone, phone_prefix, enabled)
values ('KE', 'Kenya', 'KES', 'en', array['en', 'sw'], 'Africa/Nairobi', '+254', true);

-- ---------------------------------------------------------------------------
-- Profiles and roles
-- ---------------------------------------------------------------------------

create type public.app_mode as enum ('travel', 'provide');

create table public.profiles (
  id                   uuid primary key references auth.users (id) on delete cascade,
  display_name         text not null check (char_length(btrim(display_name)) between 1 and 80),
  phone                text unique,
  email                text,
  country_code         char(2) not null default 'KE' references public.countries (code),
  preferred_language   text not null default 'en',
  current_mode         public.app_mode not null default 'travel',
  contact_verified_at  timestamptz,
  identity_verified_at timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

create type public.app_role as enum (
  'passenger', 'private_driver', 'commercial_driver', 'operator_member', 'cargo_customer', 'cargo_provider'
);

create table public.user_roles (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  role       public.app_role not null,
  created_at timestamptz not null default now(),
  primary key (user_id, role)
);

create table public.emergency_contacts (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 80),
  phone      text not null,
  created_at timestamptz not null default now()
);

create index emergency_contacts_user_idx on public.emergency_contacts (user_id);

-- A profile is created automatically when an auth account is created. The name comes from
-- the sign-up form (user metadata 'display_name'); contact is verified when Auth confirmed it.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name, phone, email, contact_verified_at)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), 'TransitX user'),
    nullif(new.phone, ''),
    nullif(new.email, ''),
    case when new.phone_confirmed_at is not null or new.email_confirmed_at is not null then now() end
  );
  insert into public.user_roles (user_id, role) values (new.id, 'passenger');
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keeps contact verification in step with Auth (e.g. phone confirmed after sign-up).
create or replace function public.handle_user_contact_confirmed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.phone_confirmed_at is not null or new.email_confirmed_at is not null) then
    update public.profiles
       set contact_verified_at = coalesce(contact_verified_at, now()),
           phone = coalesce(nullif(new.phone, ''), phone),
           email = coalesce(nullif(new.email, ''), email)
     where id = new.id;
  end if;
  return new;
end $$;

create trigger on_auth_user_contact_confirmed
  after update of phone_confirmed_at, email_confirmed_at on auth.users
  for each row execute function public.handle_user_contact_confirmed();

-- ---------------------------------------------------------------------------
-- Platform administration
-- ---------------------------------------------------------------------------

create type public.admin_role as enum ('platform_owner', 'admin', 'reviewer', 'support');

create table public.platform_admins (
  user_id    uuid primary key references public.profiles (id) on delete restrict,
  role       public.admin_role not null,
  granted_by uuid references public.profiles (id),
  granted_at timestamptz not null default now()
);

-- Exactly one platform owner can exist.
create unique index platform_admins_single_owner on public.platform_admins (role) where role = 'platform_owner';

-- The owner row can only be created, changed or removed in a deliberate owner transfer,
-- performed by the service role with the session flag transitx.owner_transfer = 'on'.
create or replace function public.platform_admins_protect_owner() returns trigger
language plpgsql as $$
declare
  transfer boolean := coalesce(current_setting('transitx.owner_transfer', true), '') = 'on';
begin
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'platform_owner' and not transfer then
    raise exception 'The platform owner can only be changed through an owner transfer';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.role = 'platform_owner' and not transfer then
    raise exception 'The platform owner can only be set through an owner transfer';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create trigger platform_admins_owner_guard
  before insert or update or delete on public.platform_admins
  for each row execute function public.platform_admins_protect_owner();

create or replace function public.admin_role_of(uid uuid) returns public.admin_role
language sql stable security definer set search_path = public as $$
  select role from public.platform_admins where user_id = uid
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

create or replace function public.is_reviewer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.admin_role_of(auth.uid()) in ('platform_owner', 'admin', 'reviewer'), false)
$$;

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------

create table public.audit_log (
  id        bigint generated always as identity primary key,
  actor_id  uuid,
  action    text not null,
  entity    text not null,
  entity_id text,
  details   jsonb not null default '{}'::jsonb,
  at        timestamptz not null default now()
);

create index audit_log_entity_idx on public.audit_log (entity, entity_id);
create index audit_log_at_idx on public.audit_log (at desc);

create or replace function public.audit_log_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'The audit log is append-only';
end $$;

create trigger audit_log_no_update_delete
  before update or delete on public.audit_log
  for each row execute function public.audit_log_append_only();

create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function public.audit_log_append_only();

create or replace function public.write_audit(p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.audit_log (actor_id, action, entity, entity_id, details)
  values (auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb))
$$;

-- Only the platform owner manages administrators; every change is audited.
create or replace function public.set_admin_role(p_user uuid, p_role public.admin_role) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can manage administrators';
  end if;
  if p_role = 'platform_owner' then
    raise exception 'Use an owner transfer to change the platform owner';
  end if;
  if p_user = auth.uid() then
    raise exception 'The platform owner cannot change their own role here';
  end if;
  insert into public.platform_admins (user_id, role, granted_by) values (p_user, p_role, auth.uid())
  on conflict (user_id) do update set role = excluded.role, granted_by = excluded.granted_by, granted_at = now();
  perform public.write_audit('admin.role_set', 'platform_admins', p_user::text, jsonb_build_object('role', p_role));
end $$;

create or replace function public.remove_admin(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.admin_role_of(auth.uid()) is distinct from 'platform_owner' then
    raise exception 'Only the platform owner can manage administrators';
  end if;
  delete from public.platform_admins where user_id = p_user;  -- owner row is protected by trigger
  perform public.write_audit('admin.removed', 'platform_admins', p_user::text, '{}'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- Progressive verification
-- ---------------------------------------------------------------------------

create type public.capability as enum (
  'identity',                    -- optional trust step for anyone; required before sharing journeys
  'share_private_journeys',
  'drive_commercial_passengers',
  'operate_public_transport',
  'carry_cargo_for_hire',
  'verified_business'            -- optional badge for cargo customers
);

create table public.verification_requirements (
  id            uuid primary key default gen_random_uuid(),
  country_code  char(2) not null references public.countries (code),
  capability    public.capability not null,
  document_type text not null,
  label         text not null,
  why           text not null,
  mandatory     boolean not null default true,
  has_expiry    boolean not null default false,
  sort_order    int not null default 0,
  unique (country_code, capability, document_type)
);

-- Initial Kenya configuration. To be confirmed with a Kenyan advocate; editable by admins.
insert into public.verification_requirements
  (country_code, capability, document_type, label, why, mandatory, has_expiry, sort_order) values
  ('KE', 'identity', 'national_id_or_passport', 'National ID or passport', 'Confirms who you are', true, false, 1),
  ('KE', 'identity', 'selfie', 'Selfie', 'Matches your face to your ID', true, false, 2),
  ('KE', 'share_private_journeys', 'driving_licence', 'Driving licence', 'Shows you may drive the vehicle', true, true, 1),
  ('KE', 'share_private_journeys', 'vehicle_registration', 'Vehicle logbook or authorised use', 'Shows the vehicle is yours or you may use it', true, false, 2),
  ('KE', 'share_private_journeys', 'motor_insurance', 'Motor insurance certificate', 'Passengers must be covered', true, true, 3),
  ('KE', 'drive_commercial_passengers', 'driving_licence', 'Driving licence (correct class)', 'Required for carrying paying passengers', true, true, 1),
  ('KE', 'drive_commercial_passengers', 'psv_badge', 'PSV badge', 'Required for public service vehicle drivers', true, true, 2),
  ('KE', 'drive_commercial_passengers', 'good_conduct', 'Certificate of good conduct', 'Passenger safety', true, true, 3),
  ('KE', 'drive_commercial_passengers', 'passenger_insurance', 'Insurance covering passengers', 'Passengers must be covered', true, true, 4),
  ('KE', 'operate_public_transport', 'operator_registration', 'Operator or SACCO registration', 'Public transport must be run by a licensed operator', true, false, 1),
  ('KE', 'operate_public_transport', 'psv_licence', 'NTSA PSV vehicle licence', 'Required for each public service vehicle', true, true, 2),
  ('KE', 'operate_public_transport', 'inspection_certificate', 'Inspection certificate', 'Vehicle roadworthiness', true, true, 3),
  ('KE', 'operate_public_transport', 'psv_insurance', 'PSV insurance', 'Passengers must be covered', true, true, 4),
  ('KE', 'carry_cargo_for_hire', 'driving_licence', 'Driving licence (vehicle class)', 'Shows you may drive the vehicle', true, true, 1),
  ('KE', 'carry_cargo_for_hire', 'vehicle_registration', 'Vehicle logbook or authorised use', 'Shows the vehicle is yours or you may use it', true, false, 2),
  ('KE', 'carry_cargo_for_hire', 'commercial_insurance', 'Commercial vehicle insurance', 'Required for carrying goods for hire', true, true, 3),
  ('KE', 'carry_cargo_for_hire', 'goods_in_transit_insurance', 'Goods-in-transit insurance', 'Protects customers'' goods (recommended)', false, true, 4),
  ('KE', 'verified_business', 'business_registration', 'Business registration certificate', 'Earns a Verified business badge', true, false, 1);

create type public.verification_status as enum ('draft', 'pending', 'approved', 'rejected', 'expired');

create table public.verification_submissions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles (id) on delete cascade,
  country_code     char(2) not null references public.countries (code),
  capability       public.capability not null,
  status           public.verification_status not null default 'draft',
  submitted_at     timestamptz,
  reviewed_by      uuid references public.profiles (id),
  reviewed_at      timestamptz,
  rejection_reason text,
  expires_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- One live submission per user, country and capability.
create unique index verification_submissions_one_live
  on public.verification_submissions (user_id, country_code, capability)
  where status in ('draft', 'pending', 'approved');

create index verification_submissions_queue_idx
  on public.verification_submissions (status, submitted_at) where status = 'pending';

create trigger verification_submissions_touch
  before update on public.verification_submissions
  for each row execute function public.touch_updated_at();

create table public.verification_documents (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.verification_submissions (id) on delete cascade,
  document_type text not null,
  storage_path  text not null,         -- object in the private 'verification-documents' bucket
  expires_on    date,
  uploaded_at   timestamptz not null default now(),
  unique (submission_id, document_type)
);

-- Users may only move their own submissions draft -> pending (submit), or rejected -> draft
-- (start again). Review decisions go through review_submission(). Admin-only columns are frozen.
create or replace function public.verification_submissions_guard() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.user_id <> old.user_id or new.capability <> old.capability or new.country_code <> old.country_code
       or new.reviewed_by is distinct from old.reviewed_by or new.reviewed_at is distinct from old.reviewed_at
       or new.rejection_reason is distinct from old.rejection_reason or new.expires_at is distinct from old.expires_at then
      raise exception 'These fields are set by reviewers only';
    end if;
    if not ((old.status = 'draft' and new.status in ('draft', 'pending'))
            or (old.status = 'rejected' and new.status = 'draft')) then
      raise exception 'You cannot change a submission from % to %', old.status, new.status;
    end if;
    if new.status = 'pending' and old.status = 'draft' then
      if exists (
        select 1 from public.verification_requirements r
         where r.country_code = new.country_code and r.capability = new.capability and r.mandatory
           and not exists (select 1 from public.verification_documents d
                            where d.submission_id = new.id and d.document_type = r.document_type)
      ) then
        raise exception 'Add every required document before submitting';
      end if;
      new.submitted_at := now();
    end if;
  end if;
  return new;
end $$;

create trigger verification_submissions_guard
  before update on public.verification_submissions
  for each row execute function public.verification_submissions_guard();

create or replace function public.verification_submissions_insert_guard() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and new.status <> 'draft' then
    raise exception 'New submissions start as drafts';
  end if;
  return new;
end $$;

create trigger verification_submissions_insert_guard
  before insert on public.verification_submissions
  for each row execute function public.verification_submissions_insert_guard();

-- Reviewer decision. Approval of 'identity' also marks the profile identity-verified.
create or replace function public.review_submission(
  p_submission uuid, p_approve boolean, p_reason text default null, p_expires_at timestamptz default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  s public.verification_submissions;
begin
  if not public.is_reviewer() then
    raise exception 'Only reviewers can decide verification submissions';
  end if;
  select * into s from public.verification_submissions where id = p_submission for update;
  if not found then raise exception 'Submission not found'; end if;
  if s.status <> 'pending' then raise exception 'Only pending submissions can be reviewed'; end if;
  if s.user_id = auth.uid() then raise exception 'Reviewers cannot decide their own submissions'; end if;
  if not p_approve and coalesce(btrim(p_reason), '') = '' then
    raise exception 'A rejection needs a reason the user can act on';
  end if;

  update public.verification_submissions
     set status = case when p_approve then 'approved'::public.verification_status else 'rejected' end,
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         rejection_reason = case when p_approve then null else btrim(p_reason) end,
         expires_at = case when p_approve then coalesce(
           p_expires_at,
           (select min(d.expires_on)::timestamptz from public.verification_documents d
             where d.submission_id = s.id and d.expires_on is not null)) end
   where id = s.id;

  if p_approve and s.capability = 'identity' then
    update public.profiles set identity_verified_at = now() where id = s.user_id;
  end if;

  perform public.write_audit(
    case when p_approve then 'verification.approved' else 'verification.rejected' end,
    'verification_submissions', s.id::text,
    jsonb_build_object('user_id', s.user_id, 'capability', s.capability, 'reason', p_reason));
end $$;

-- Server-side capability check used by every restricted action.
create or replace function public.has_capability(p_user uuid, p_capability public.capability) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.verification_submissions s
     where s.user_id = p_user and s.capability = p_capability and s.status = 'approved'
       and (s.expires_at is null or s.expires_at > now())
  )
$$;

-- Trust badge shown to other users.
create or replace function public.trust_badge(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.verification_submissions s
                  where s.user_id = p_user and s.capability <> 'identity' and s.capability <> 'verified_business'
                    and s.status = 'approved' and (s.expires_at is null or s.expires_at > now()))
      then 'provider_verified'
    when exists (select 1 from public.verification_submissions s
                  where s.user_id = p_user and s.capability <> 'identity' and s.capability <> 'verified_business'
                    and s.status = 'pending')
      then 'provider_pending'
    when p.identity_verified_at is not null then 'identity_verified'
    when p.contact_verified_at is not null then 'contact_verified'
    else 'basic'
  end
  from public.profiles p where p.id = p_user
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.countries enable row level security;
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.emergency_contacts enable row level security;
alter table public.platform_admins enable row level security;
alter table public.audit_log enable row level security;
alter table public.verification_requirements enable row level security;
alter table public.verification_submissions enable row level security;
alter table public.verification_documents enable row level security;

create policy "Anyone reads countries" on public.countries for select to anon, authenticated using (true);
create policy "Admins manage countries" on public.countries for all to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'))
  with check (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));

create policy "Users read own profile" on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy "Users update own profile" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Users may edit their name, language and mode; verification timestamps and contact fields come from Auth.
create or replace function public.profiles_guard() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') and (
       new.contact_verified_at is distinct from old.contact_verified_at
    or new.identity_verified_at is distinct from old.identity_verified_at
    or new.phone is distinct from old.phone
    or new.email is distinct from old.email
    or new.country_code is distinct from old.country_code) then
    raise exception 'This field cannot be changed here';
  end if;
  return new;
end $$;

create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

create policy "Users read own roles" on public.user_roles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
-- Users may add customer roles themselves; provider roles are added with verification.
create policy "Users add customer roles" on public.user_roles for insert to authenticated
  with check (user_id = auth.uid() and role in ('passenger', 'cargo_customer'));

create policy "Users manage own emergency contacts" on public.emergency_contacts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "Admins read admin list" on public.platform_admins for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

create policy "Owner and admins read audit log" on public.audit_log for select to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));

create policy "Anyone reads requirements" on public.verification_requirements for select to anon, authenticated
  using (true);
create policy "Admins manage requirements" on public.verification_requirements for all to authenticated
  using (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'))
  with check (public.admin_role_of(auth.uid()) in ('platform_owner', 'admin'));

create policy "Users read own submissions" on public.verification_submissions for select to authenticated
  using (user_id = auth.uid() or public.is_reviewer());
create policy "Users create own submissions" on public.verification_submissions for insert to authenticated
  with check (user_id = auth.uid());
create policy "Users update own submissions" on public.verification_submissions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "Users read own documents" on public.verification_documents for select to authenticated
  using (public.is_reviewer() or exists (
    select 1 from public.verification_submissions s where s.id = submission_id and s.user_id = auth.uid()));
create policy "Users add documents to own drafts" on public.verification_documents for insert to authenticated
  with check (exists (
    select 1 from public.verification_submissions s
     where s.id = submission_id and s.user_id = auth.uid() and s.status = 'draft'));
create policy "Users replace documents in own drafts" on public.verification_documents for delete to authenticated
  using (exists (
    select 1 from public.verification_submissions s
     where s.id = submission_id and s.user_id = auth.uid() and s.status = 'draft'));

-- ---------------------------------------------------------------------------
-- Grants (Supabase grants table access to these roles by default; stated here explicitly)
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated;
grant select on public.countries, public.verification_requirements to anon, authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert on public.user_roles to authenticated;
grant select, insert, update, delete on public.emergency_contacts to authenticated;
grant select on public.platform_admins, public.audit_log, public.payment_intents to authenticated;
grant select, insert, update on public.verification_submissions to authenticated;
grant select, insert, delete on public.verification_documents to authenticated;
grant insert, update, delete on public.countries, public.verification_requirements to authenticated;

revoke execute on function public.write_audit(text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.handle_user_contact_confirmed() from public, anon, authenticated;
grant execute on function public.set_admin_role(uuid, public.admin_role), public.remove_admin(uuid),
  public.review_submission(uuid, boolean, text, timestamptz), public.has_capability(uuid, public.capability),
  public.trust_badge(uuid), public.is_admin(), public.is_reviewer() to authenticated;
