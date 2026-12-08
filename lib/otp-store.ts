import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

// Persistent Database-Backed Hashed OTP & Single-Use Reset Token Store
// - Stores ONLY HMAC-SHA256 OTP hashes and reset-token hashes in Supabase (`password_reset_otps`)
// - Binds every challenge to normalized email, user_id, and verified portal_role
// - Invalidates prior OTPs/tokens immediately when a new OTP is issued
// - Works reliably across stateless Vercel serverless instances

export type OtpPurpose = 'recovery';
export type RecoveryPortal = 'customer' | 'dealer';
export type OtpChannel = 'email';

export type IssuedOtpRecord = {
  otpId: string;
  email: string;
  userId: string;
  authUserId: string | null;
  purpose: OtpPurpose;
  portal: RecoveryPortal;
  expiresAt: number;
  createdAt: number;
  maxAttempts: number;
};

type DbOtpRow = {
  id: string;
  email: string;
  user_id: string;
  auth_user_id: string | null;
  portal_role: RecoveryPortal;
  purpose: OtpPurpose;
  otp_hash: string;
  nonce: string;
  expires_at: string;
  attempts: number;
  max_attempts: number;
  used_at: string | null;
  revoked_at: string | null;
  reset_token_hash: string | null;
  reset_token_expires_at: string | null;
  reset_used_at: string | null;
  created_at: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getOtpExpiryMinutes(): number {
  const parsed = Number.parseInt(process.env.OTP_EXPIRY_MINUTES || '5', 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 30) : 5;
}

export function getOtpResendCooldownSeconds(): number {
  const parsed = Number.parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || '60', 10);
  return Number.isFinite(parsed) && parsed >= 15 ? Math.min(parsed, 300) : 60;
}

export function getOtpMaxAttempts(): number {
  const parsed = Number.parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10) : 5;
}

function getHmacSecret(): string {
  const configured =
    process.env.AUTH_SECRET?.trim() ||
    process.env.OTP_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (configured) {
    return configured;
  }

  throw new Error('Server secret (AUTH_SECRET) is required for OTP hashing.');
}

function computeOtpHash(
  email: string,
  purpose: OtpPurpose,
  portal: RecoveryPortal,
  nonce: string,
  otp: string
): string {
  return crypto
    .createHmac('sha256', getHmacSecret())
    .update(`otp:${purpose}:${portal}:${email.trim().toLowerCase()}:${nonce}:${otp.trim()}`)
    .digest('hex');
}

function computeResetTokenHash(
  email: string,
  purpose: OtpPurpose,
  portal: RecoveryPortal,
  resetToken: string
): string {
  return crypto
    .createHmac('sha256', getHmacSecret())
    .update(`reset:${purpose}:${portal}:${email.trim().toLowerCase()}:${resetToken.trim()}`)
    .digest('hex');
}

function timingSafeHexEquals(hexA: string, hexB: string): boolean {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    const bufA = Buffer.from(hexA, 'hex');
    const bufB = Buffer.from(hexB, 'hex');
    if (bufA.length === 0 || bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function signPayload(payload: object): string {
  const json = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getHmacSecret()).update(json).digest('base64url');
  return `${json}.${sig}`;
}

function verifySignedPayload<T>(token: string | undefined): {
  present: boolean;
  valid: boolean;
  payload: T | null;
} {
  if (!token || typeof token !== 'string') {
    return { present: false, valid: false, payload: null };
  }
  if (!token.includes('.')) {
    return { present: true, valid: false, payload: null };
  }

  const [payloadB64, sig] = token.split('.', 2);
  if (!payloadB64 || !sig) {
    return { present: true, valid: false, payload: null };
  }

  const expected = crypto.createHmac('sha256', getHmacSecret()).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { present: true, valid: false, payload: null };
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as T & {
      exp?: number;
    };
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return { present: true, valid: false, payload: null };
    }
    return { present: true, valid: true, payload: parsed };
  } catch {
    return { present: true, valid: false, payload: null };
  }
}

export function extractCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function createOtpSessionToken(record: IssuedOtpRecord): string {
  // Signed reference cookie only — never contains plaintext OTP
  return signPayload({
    id: record.email,
    otpId: record.otpId,
    purpose: record.purpose,
    portal: record.portal,
    exp: record.expiresAt,
  });
}

export function createResetSessionToken(
  identifier: string,
  resetId: string,
  opts: { ttlMinutes?: number; purpose: OtpPurpose; portal: RecoveryPortal }
): string {
  const cleanId = identifier.trim().toLowerCase();
  const ttlMinutes = opts.ttlMinutes ?? 10;
  const expiresAt = Date.now() + ttlMinutes * 60 * 1000;

  return signPayload({
    id: cleanId,
    resetId,
    purpose: opts.purpose,
    portal: opts.portal,
    exp: expiresAt,
  });
}

function parseRecentTimestamps(raw: unknown, now: number, windowMs: number): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => Number(v))
    .filter((t) => Number.isFinite(t) && now - t < windowMs);
}

async function upsertRateLimitRow(
  supabaseAdmin: SupabaseClient,
  rateKey: string,
  recent: number[],
  now: number
): Promise<string | null> {
  const nowIso = new Date(now).toISOString();
  const { error } = await supabaseAdmin.from('otp_rate_limits').upsert(
    {
      rate_key: rateKey,
      request_timestamps: recent,
      last_sent_at: nowIso,
      updated_at: nowIso,
    },
    { onConflict: 'rate_key' }
  );
  return error ? error.message : null;
}

/**
 * Checks persistent rate limits and resend cooldown stored in `public.otp_rate_limits`.
 */
export async function checkDbOtpRateLimit(
  supabaseAdmin: SupabaseClient,
  key: string,
  opts?: { maxRequests?: number; windowMs?: number; cooldownMs?: number; recordOnAllow?: boolean }
): Promise<{ allowed: boolean; retryAfterSec?: number; reason?: string }> {
  const maxRequests = opts?.maxRequests ?? 5;
  const windowMs = opts?.windowMs ?? 15 * 60 * 1000;
  const cooldownMs = opts?.cooldownMs ?? getOtpResendCooldownSeconds() * 1000;
  const cleanKey = key.trim().toLowerCase();
  const now = Date.now();

  const { data: existing, error: fetchErr } = await supabaseAdmin
    .from('otp_rate_limits')
    .select('request_timestamps, last_sent_at')
    .eq('rate_key', cleanKey)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Unable to check OTP rate limits: ${fetchErr.message}`);
  }

  const lastSentMs = existing?.last_sent_at ? Date.parse(existing.last_sent_at) : 0;
  if (cooldownMs > 0 && lastSentMs > 0 && now - lastSentMs < cooldownMs) {
    const retryAfterSec = Math.max(1, Math.ceil((cooldownMs - (now - lastSentMs)) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason: `Please wait ${retryAfterSec}s before requesting another OTP.`,
    };
  }

  const recent = parseRecentTimestamps(existing?.request_timestamps, now, windowMs);

  if (recent.length >= maxRequests) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason: `Too many OTP requests. Please wait ${retryAfterSec}s and try again.`,
    };
  }

  if (opts?.recordOnAllow) {
    recent.push(now);
    const errMsg = await upsertRateLimitRow(supabaseAdmin, cleanKey, recent, now);
    if (errMsg) {
      throw new Error(`Unable to record OTP rate limit: ${errMsg}`);
    }
  }

  return { allowed: true };
}

export async function recordDbOtpRateLimit(
  supabaseAdmin: SupabaseClient,
  key: string,
  opts?: { windowMs?: number }
): Promise<void> {
  const windowMs = opts?.windowMs ?? 15 * 60 * 1000;
  const cleanKey = key.trim().toLowerCase();
  const now = Date.now();

  const { data: existing } = await supabaseAdmin
    .from('otp_rate_limits')
    .select('request_timestamps')
    .eq('rate_key', cleanKey)
    .maybeSingle();

  const recent = parseRecentTimestamps(existing?.request_timestamps, now, windowMs);
  recent.push(now);
  await upsertRateLimitRow(supabaseAdmin, cleanKey, recent, now);
}

/**
 * Stores a new HMAC-SHA256 hashed OTP in `public.password_reset_otps` while immediately
 * invalidating any prior active OTPs or unconsumed reset tokens for `(email, portal)`.
 */
export async function issuePasswordResetOtp(
  supabaseAdmin: SupabaseClient,
  params: {
    email: string;
    userId: string;
    authUserId: string | null;
    portal: RecoveryPortal;
    otp: string;
  }
): Promise<IssuedOtpRecord> {
  const cleanEmail = params.email.trim().toLowerCase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiryMinutes = getOtpExpiryMinutes();
  const expiresAtMs = nowMs + expiryMinutes * 60 * 1000;
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  const maxAttempts = getOtpMaxAttempts();

  // Opportunistic cleanup of stale records older than 24 hours
  const cutoffIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  await supabaseAdmin.from('password_reset_otps').delete().lt('created_at', cutoffIso);

  // Immediately revoke previous active OTPs and unused reset tokens for this account + portal
  const { error: revokeErr } = await supabaseAdmin
    .from('password_reset_otps')
    .update({ revoked_at: nowIso })
    .eq('email', cleanEmail)
    .eq('portal_role', params.portal)
    .is('revoked_at', null);

  if (revokeErr) {
    throw new Error(`Unable to invalidate prior OTP challenges: ${revokeErr.message}`);
  }

  const nonce = crypto.randomBytes(16).toString('hex');
  const otpHash = computeOtpHash(cleanEmail, 'recovery', params.portal, nonce, params.otp);

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('password_reset_otps')
    .insert({
      email: cleanEmail,
      user_id: params.userId,
      auth_user_id: params.authUserId,
      portal_role: params.portal,
      purpose: 'recovery',
      otp_hash: otpHash,
      nonce,
      expires_at: expiresAtIso,
      attempts: 0,
      max_attempts: maxAttempts,
    })
    .select('id, created_at')
    .single();

  if (insertErr || !inserted?.id) {
    throw new Error(`Unable to persist OTP challenge in database: ${insertErr?.message || 'unknown error'}`);
  }

  return {
    otpId: inserted.id,
    email: cleanEmail,
    userId: params.userId,
    authUserId: params.authUserId,
    purpose: 'recovery',
    portal: params.portal,
    expiresAt: expiresAtMs,
    createdAt: Date.parse(inserted.created_at) || nowMs,
    maxAttempts,
  };
}

/**
 * Verifies an entered 6-digit OTP against the active DB row, tracking attempts atomically
 * and marking the OTP single-use (`used_at`) while minting a single-use `resetToken`.
 */
export async function verifyPasswordResetOtpInDb(
  supabaseAdmin: SupabaseClient,
  params: {
    email: string;
    enteredOtp: string;
    portal: RecoveryPortal;
    signedSessionCookie?: string;
  }
): Promise<{
  valid: boolean;
  exhausted?: boolean;
  error?: string;
  resetId?: string;
  resetToken?: string;
}> {
  const cleanId = params.email.trim().toLowerCase();
  const cleanOtp = params.enteredOtp.trim();

  if (!/^\d{6}$/.test(cleanOtp)) {
    return { valid: false, error: 'Please enter a valid 6-digit verification code.' };
  }

  const cookieCheck = verifySignedPayload<{
    id: string;
    otpId: string;
    purpose: OtpPurpose;
    portal: RecoveryPortal;
  }>(params.signedSessionCookie);

  if (cookieCheck.present && !cookieCheck.valid) {
    return {
      valid: false,
      exhausted: true,
      error: 'Verification session has expired or is invalid. Please request a new OTP.',
    };
  }

  const { data: latestRow, error: fetchErr } = await supabaseAdmin
    .from('password_reset_otps')
    .select('*')
    .eq('email', cleanId)
    .eq('portal_role', params.portal)
    .eq('purpose', 'recovery')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<DbOtpRow>();

  if (fetchErr) {
    throw new Error(`Unable to verify OTP in database: ${fetchErr.message}`);
  }

  if (!latestRow) {
    return {
      valid: false,
      exhausted: true,
      error: 'Verification code has expired or is invalid. Please request a new OTP.',
    };
  }

  if (
    cookieCheck.valid &&
    cookieCheck.payload &&
    cookieCheck.payload.id === cleanId &&
    cookieCheck.payload.portal === params.portal &&
    cookieCheck.payload.otpId !== latestRow.id
  ) {
    return {
      valid: false,
      exhausted: true,
      error: 'A newer OTP was generated. Please enter the latest 6-digit verification code.',
    };
  }

  if (latestRow.used_at || latestRow.revoked_at) {
    if (latestRow.attempts >= latestRow.max_attempts) {
      return {
        valid: false,
        exhausted: true,
        error: 'Too many incorrect OTP attempts. Please request a new verification code.',
      };
    }
    return {
      valid: false,
      exhausted: true,
      error: 'This OTP has already been used or invalidated. Please request a new OTP.',
    };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (nowMs > Date.parse(latestRow.expires_at)) {
    await supabaseAdmin
      .from('password_reset_otps')
      .update({ revoked_at: nowIso })
      .eq('id', latestRow.id)
      .is('revoked_at', null);

    return {
      valid: false,
      exhausted: true,
      error: 'Verification code has expired. Please request a new OTP.',
    };
  }

  if (latestRow.attempts >= latestRow.max_attempts) {
    await supabaseAdmin
      .from('password_reset_otps')
      .update({ revoked_at: nowIso })
      .eq('id', latestRow.id)
      .is('revoked_at', null);

    return {
      valid: false,
      exhausted: true,
      error: 'Too many incorrect OTP attempts. Please request a new verification code.',
    };
  }

  const candidateHash = computeOtpHash(cleanId, 'recovery', params.portal, latestRow.nonce, cleanOtp);

  if (!timingSafeHexEquals(candidateHash, latestRow.otp_hash)) {
    const nextAttempts = latestRow.attempts + 1;
    const exhausted = nextAttempts >= latestRow.max_attempts;

    await supabaseAdmin
      .from('password_reset_otps')
      .update({
        attempts: nextAttempts,
        ...(exhausted ? { revoked_at: nowIso } : {}),
      })
      .eq('id', latestRow.id)
      .eq('attempts', latestRow.attempts)
      .is('used_at', null)
      .is('revoked_at', null);

    if (exhausted) {
      return {
        valid: false,
        exhausted: true,
        error: 'Too many incorrect OTP attempts. Please request a new verification code.',
      };
    }

    const remaining = latestRow.max_attempts - nextAttempts;
    return {
      valid: false,
      error: `Invalid 6-digit verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
    };
  }

  const resetToken = `tok-${crypto.randomBytes(24).toString('hex')}`;
  const resetTokenHash = computeResetTokenHash(cleanId, 'recovery', params.portal, resetToken);
  const resetExpiresAtIso = new Date(nowMs + 10 * 60 * 1000).toISOString();

  // Atomic single-use consumption of OTP + issuance of single-use reset token hash
  const { data: consumed, error: consumeErr } = await supabaseAdmin
    .from('password_reset_otps')
    .update({
      used_at: nowIso,
      reset_token_hash: resetTokenHash,
      reset_token_expires_at: resetExpiresAtIso,
    })
    .eq('id', latestRow.id)
    .is('used_at', null)
    .is('revoked_at', null)
    .select('id')
    .maybeSingle();

  if (consumeErr) {
    throw new Error(`Unable to complete OTP verification: ${consumeErr.message}`);
  }

  if (!consumed?.id) {
    return {
      valid: false,
      exhausted: true,
      error: 'This OTP has already been used or invalidated. Please request a new OTP.',
    };
  }

  return { valid: true, resetId: consumed.id, resetToken };
}

/**
 * Verifies AND atomically consumes a single-use password reset authorization token in PostgreSQL.
 */
export async function consumePasswordResetTokenInDb(
  supabaseAdmin: SupabaseClient,
  params: {
    email: string;
    resetToken: string;
    portal: RecoveryPortal;
    signedResetCookie?: string;
  }
): Promise<{ ok: boolean; error?: string; resetId?: string; userId?: string; authUserId?: string | null }> {
  const cleanId = params.email.trim().toLowerCase();
  const cleanTok = params.resetToken.trim();

  if (!cleanTok || !cleanTok.startsWith('tok-')) {
    return { ok: false, error: 'Invalid password recovery token. Please request a new OTP.' };
  }

  const cookieCheck = verifySignedPayload<{
    id: string;
    resetId: string;
    purpose: OtpPurpose;
    portal: RecoveryPortal;
  }>(params.signedResetCookie);

  if (cookieCheck.present) {
    if (
      !cookieCheck.valid ||
      !cookieCheck.payload ||
      cookieCheck.payload.id !== cleanId ||
      cookieCheck.payload.portal !== params.portal ||
      cookieCheck.payload.purpose !== 'recovery' ||
      !UUID_PATTERN.test(cookieCheck.payload.resetId)
    ) {
      return {
        ok: false,
        error: 'Invalid or expired password recovery session. Please request a new OTP.',
      };
    }
  }

  const nowIso = new Date().toISOString();
  const candidateTokenHash = computeResetTokenHash(cleanId, 'recovery', params.portal, cleanTok);

  let query = supabaseAdmin
    .from('password_reset_otps')
    .update({
      reset_used_at: nowIso,
      revoked_at: nowIso,
    })
    .eq('email', cleanId)
    .eq('portal_role', params.portal)
    .eq('purpose', 'recovery')
    .eq('reset_token_hash', candidateTokenHash)
    .not('used_at', 'is', null)
    .is('revoked_at', null)
    .is('reset_used_at', null)
    .gt('reset_token_expires_at', nowIso);

  if (cookieCheck.valid && cookieCheck.payload?.resetId) {
    query = query.eq('id', cookieCheck.payload.resetId);
  }

  const { data: claimed, error: claimErr } = await query
    .select('id, user_id, auth_user_id')
    .maybeSingle();

  if (claimErr) {
    throw new Error(`Unable to validate password recovery token: ${claimErr.message}`);
  }

  if (!claimed?.id) {
    return {
      ok: false,
      error: 'Invalid, expired, or already-used password recovery session. Please request a new OTP.',
    };
  }

  return {
    ok: true,
    resetId: claimed.id,
    userId: claimed.user_id,
    authUserId: claimed.auth_user_id,
  };
}

export async function revokeActiveOtpsInDb(
  supabaseAdmin: SupabaseClient,
  email: string,
  portal: RecoveryPortal
): Promise<void> {
  const cleanId = email.trim().toLowerCase();
  const nowIso = new Date().toISOString();
  await supabaseAdmin
    .from('password_reset_otps')
    .update({ revoked_at: nowIso })
    .eq('email', cleanId)
    .eq('portal_role', portal)
    .is('revoked_at', null);
}
