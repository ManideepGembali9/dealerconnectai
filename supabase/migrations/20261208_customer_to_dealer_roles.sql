-- Local Shop Product Finder / DealerConnect AI
-- Multi-Role Support (`customer` + `dealer`) & Secure Server-Enforced Dealer Approval Rules
-- Reuses existing `public.user_roles` and `public.dealers` tables without creating duplicate tables.

-- 1. Allow an existing Customer user_id to hold both 'customer' and 'dealer' roles
alter table public.user_roles
  drop constraint if exists user_roles_user_id_key;

alter table public.user_roles
  drop constraint if exists user_roles_user_id_role_key;

alter table public.user_roles
  add constraint user_roles_user_id_role_key unique (user_id, role);

-- Prevent users from granting themselves 'dealer' or 'admin' roles directly via Supabase client APIs
drop policy if exists own_role_insert on public.user_roles;
create policy own_role_insert on public.user_roles
  for insert
  to authenticated
  with check (auth.uid() = user_id and role = 'customer');

grant all on table public.user_roles to service_role;

-- 2. Reuse `public.dealers` for pending / approved / rejected dealer lifecycle
alter table public.dealers
  drop constraint if exists dealers_status_check;

alter table public.dealers
  add constraint dealers_status_check
  check (status = any (array['pending'::text, 'approved'::text, 'rejected'::text, 'suspended'::text, 'blocked'::text]));

-- Normalize case-insensitive email uniqueness to block duplicate dealer applications/profiles
create unique index if not exists idx_dealers_email_lower_unique
  on public.dealers (lower(email));

-- Lock down direct anon/client writes and prevent self-approval on `public.dealers`
drop policy if exists anon_write_dealers on public.dealers;
drop policy if exists "Public dealers are viewable by everyone" on public.dealers;
drop policy if exists anon_read_dealers on public.dealers;
drop policy if exists dealer_update_own on public.dealers;

create policy public_read_approved_dealers on public.dealers
  for select
  to anon, authenticated
  using (status = 'approved' or (auth.uid() is not null and auth.uid() = user_id));

create policy dealer_update_own_profile on public.dealers
  for update
  to authenticated
  using (auth.uid() = user_id and status = 'approved')
  with check (auth.uid() = user_id and status = 'approved');

create or replace function public.prevent_dealer_self_privilege_escalation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Only privileged server operations (`service_role` / DB admin) can alter status, user_id, or approved_at
  if auth.role() in ('anon', 'authenticated') then
    if new.status is distinct from old.status
      or new.user_id is distinct from old.user_id
      or new.approved_at is distinct from old.approved_at
      or lower(new.email) is distinct from lower(old.email) then
      raise exception 'Dealer status and role assignments can only be updated by server Admin verification.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_dealer_self_escalation on public.dealers;
create trigger trg_prevent_dealer_self_escalation
  before update on public.dealers
  for each row
  execute function public.prevent_dealer_self_privilege_escalation();

grant all on table public.dealers to service_role;
