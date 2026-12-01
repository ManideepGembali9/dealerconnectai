-- Local Shop Product Finder / DealerConnect AI
-- Complete Portal Fixes: Master Approval Metadata, Duplicate Shop Listing Guard,
-- Customer Persisted Activity State, and Strict Three-Portal Isolation

-- 1. Product approval metadata and unique master-to-dealer shop listing guard
alter table public.products
  add column if not exists approved_by text,
  add column if not exists approved_at timestamptz;

create unique index if not exists idx_products_unique_dealer_master
  on public.products (dealer_id, master_product_id)
  where is_master = false and dealer_id is not null and master_product_id is not null;

-- 2. Strict enquiry status constraint & updated notification index
alter table public.enquiries
  drop constraint if exists enquiries_status_check;

alter table public.enquiries
  add constraint enquiries_status_check
  check (status in ('pending', 'viewed', 'responded', 'resolved', 'closed'));

create index if not exists idx_dealer_apps_status
  on public.dealer_applications (status, created_at desc);

-- 3. Persistent customer activity state (wishlist, cart, compare, saved shops, location)
create table if not exists public.customer_states (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  wishlist jsonb not null default '[]'::jsonb,
  cart jsonb not null default '[]'::jsonb,
  compare jsonb not null default '[]'::jsonb,
  saved_dealers jsonb not null default '[]'::jsonb,
  location jsonb,
  updated_at timestamptz not null default now()
);

alter table public.customer_states enable row level security;

drop policy if exists customer_states_self_access on public.customer_states;
create policy customer_states_self_access on public.customer_states
  for all
  using (customer_id::text = auth.uid()::text or public.is_admin())
  with check (customer_id::text = auth.uid()::text or public.is_admin());

-- 4. Track Admin approval metadata automatically on product approval
create or replace function public.enforce_dealer_product_moderation()
returns trigger as $$
begin
  if not public.is_admin() then
    new.is_master := false;
    if tg_op = 'INSERT' then
      new.moderation_status := 'pending';
      new.approved_by := null;
      new.approved_at := null;
    elsif old.moderation_status <> 'approved' and new.moderation_status = 'approved' then
      raise exception 'Dealers cannot self-approve products';
    end if;
  else
    if new.moderation_status = 'approved' and new.approved_at is null then
      new.approved_at := now();
    end if;
  end if;
  return new;
end;
$$ language plpgsql security definer;
