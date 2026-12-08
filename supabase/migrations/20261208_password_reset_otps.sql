-- Local Shop Product Finder / DealerConnect AI
-- Persistent, Server-Only Password Reset OTP & Rate-Limit Tables
-- Stores ONLY cryptographic OTP hashes & reset-token hashes (never plaintext OTPs)

create table if not exists public.password_reset_otps (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  user_id text not null,
  auth_user_id uuid references auth.users(id) on delete cascade,
  portal_role text not null check (portal_role in ('customer', 'dealer')),
  purpose text not null default 'recovery' check (purpose in ('recovery')),
  otp_hash text not null,
  nonce text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  used_at timestamptz,
  revoked_at timestamptz,
  reset_token_hash text,
  reset_token_expires_at timestamptz,
  reset_used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_password_reset_otps_lookup
  on public.password_reset_otps (email, portal_role, created_at desc);

create index if not exists idx_password_reset_otps_expires
  on public.password_reset_otps (expires_at);

create table if not exists public.otp_rate_limits (
  rate_key text primary key,
  request_timestamps bigint[] not null default '{}',
  last_sent_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.password_reset_otps enable row level security;
alter table public.otp_rate_limits enable row level security;

revoke all on table public.password_reset_otps from public, anon, authenticated;
revoke all on table public.otp_rate_limits from public, anon, authenticated;

grant all on table public.password_reset_otps to service_role;
grant all on table public.otp_rate_limits to service_role;
