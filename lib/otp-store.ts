import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Global in-memory + File-backed + Stateless HMAC OTP & Reset Token Store
// - Supports purpose separation ('recovery' vs 'login' vs 'admin_login')
// - Admin login OTPs MUST NOT expire automatically (expiresAt: null)
// - Recovery OTPs enforce TTL expiration and rate limits

export type OtpPurpose = 'recovery' | 'login' | 'admin_login' | 'email_verification';
export type OtpChannel = 'email' | 'sms' | 'whatsapp';

export type OtpRecord = {
  otp: string;
  purpose: OtpPurpose;
  portal?: 'customer' | 'dealer' | 'admin';
  expiresAt: number | null; // null = never expires automatically (used for Admin 3-step login)
  channel: OtpChannel;
  createdAt: number;
  resetToken?: string;
  resetTokenExpiresAt?: number;
};

type RateLimitEntry = {
  timestamps: number[];
  lastSentAt: number;
};

declare global {
  // eslint-disable-next-line no-var
  var __dc_otp_store__: Map<string, OtpRecord> | undefined;
  // eslint-disable-next-line no-var
  var __dc_otp_rl__: Map<string, RateLimitEntry> | undefined;
}

if (!global.__dc_otp_store__) {
  global.__dc_otp_store__ = new Map<string, OtpRecord>();
}
if (!global.__dc_otp_rl__) {
  global.__dc_otp_rl__ = new Map<string, RateLimitEntry>();
}

export const otpStore = global.__dc_otp_store__;
const rateLimitStore = global.__dc_otp_rl__;

const DATA_DIR = path.join(process.cwd(), '.dc-data');
const ADMIN_OTP_FILE = path.join(DATA_DIR, 'admin-otp-store.json');

function makeStoreKey(identifier: string, purpose: OtpPurpose, portal?: string): string {
  const cleanId = identifier.trim().toLowerCase();
  const scope = portal ? portal.trim().toLowerCase() : 'default';
  return `${purpose}:${scope}:${cleanId}`;
}

function readAdminOtpMap(): Record<string, OtpRecord> {
  try {
    if (!fs.existsSync(ADMIN_OTP_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(ADMIN_OTP_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, OtpRecord>) : {};
  } catch {
    return {};
  }
}

function writeAdminOtpRecord(key: string, record: OtpRecord | null): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const all = readAdminOtpMap();
    if (record) {
      all[key] = record;
    } else {
      delete all[key];
    }
    fs.writeFileSync(ADMIN_OTP_FILE, JSON.stringify(all, null, 2), 'utf8');
  } catch {
    // non-fatal fallback to memory/cookie
  }
}

function getHmacSecret(): string {
  return (
    process.env.AUTH_SECRET ||
    process.env.OTP_SECRET ||
    process.env.SMTP_PASS ||
    process.env.TWILIO_AUTH_TOKEN ||
    'dealerconnect-stateless-otp-secret-2026'
  );
}

function signPayload(payloadObj: Record<string, unknown>): string {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getHmacSecret()).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySignedPayload<T = Record<string, unknown>>(token: string | undefined): T | null {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.', 2);
  if (!payloadB64 || !sig) return null;
  const expected = crypto.createHmac('sha256', getHmacSecret()).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) return null;
    return parsed as T;
  } catch {
    return null;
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

export function checkOtpRateLimit(
  key: string,
  opts?: { maxRequests?: number; windowMs?: number; cooldownMs?: number }
): { allowed: boolean; retryAfterSec?: number; reason?: string } {
  const maxRequests = opts?.maxRequests ?? 5;
  const windowMs = opts?.windowMs ?? 10 * 60 * 1000;
  const cooldownMs = opts?.cooldownMs ?? 10 * 1000;
  const now = Date.now();
  const cleanKey = key.trim().toLowerCase();
  const existing = rateLimitStore.get(cleanKey) || { timestamps: [], lastSentAt: 0 };

  if (existing.lastSentAt > 0 && now - existing.lastSentAt < cooldownMs) {
    const retryAfterSec = Math.max(1, Math.ceil((cooldownMs - (now - existing.lastSentAt)) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason: `Please wait ${retryAfterSec}s before requesting another OTP.`,
    };
  }

  const recent = existing.timestamps.filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason: 'Too many OTP requests. Please try again shortly.',
    };
  }

  recent.push(now);
  rateLimitStore.set(cleanKey, { timestamps: recent, lastSentAt: now });
  return { allowed: true };
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function createOtpSessionToken(
  identifier: string,
  otp: string,
  channel: OtpChannel,
  opts?: { ttlMinutes?: number | null; purpose?: OtpPurpose; portal?: string }
): string {
  const ttlMinutes = opts?.ttlMinutes === undefined ? 10 : opts.ttlMinutes;
  const exp = ttlMinutes === null ? null : Date.now() + ttlMinutes * 60 * 1000;
  return signPayload({
    id: identifier.trim().toLowerCase(),
    otp: otp.trim(),
    channel,
    purpose: opts?.purpose || 'recovery',
    portal: opts?.portal || 'default',
    exp,
  });
}

export function createResetSessionToken(
  identifier: string,
  resetToken: string,
  opts?: { ttlMinutes?: number; purpose?: OtpPurpose; portal?: string }
): string {
  const ttlMinutes = opts?.ttlMinutes ?? 15;
  return signPayload({
    id: identifier.trim().toLowerCase(),
    tok: resetToken.trim(),
    purpose: opts?.purpose || 'recovery',
    portal: opts?.portal || 'default',
    exp: Date.now() + ttlMinutes * 60 * 1000,
  });
}

export function createAdminPendingToken(email: string): string {
  return signPayload({
    id: email.trim().toLowerCase(),
    role: 'admin_pw_verified',
    // Password step validity window does not expire admin OTP automatically
    exp: null,
  });
}

export function verifyAdminPendingToken(token: string | undefined, expectedEmail: string): boolean {
  const parsed = verifySignedPayload<{ id: string; role: string }>(token);
  return Boolean(
    parsed &&
      parsed.role === 'admin_pw_verified' &&
      parsed.id === expectedEmail.trim().toLowerCase()
  );
}

export function setOtp(
  identifier: string,
  otp: string,
  channel: OtpChannel,
  opts?: {
    ttlMinutes?: number | null;
    purpose?: OtpPurpose;
    portal?: 'customer' | 'dealer' | 'admin';
  }
): void {
  const purpose = opts?.purpose || 'recovery';
  const ttlMinutes = purpose === 'admin_login' ? null : (opts?.ttlMinutes ?? 10);
  const expiresAt = ttlMinutes === null ? null : Date.now() + ttlMinutes * 60 * 1000;
  const key = makeStoreKey(identifier, purpose, opts?.portal);

  const record: OtpRecord = {
    otp: otp.trim(),
    purpose,
    portal: opts?.portal,
    expiresAt,
    channel,
    createdAt: Date.now(),
  };

  otpStore.set(key, record);
  if (purpose === 'admin_login') {
    writeAdminOtpRecord(key, record);
  }
}

export function getOtp(
  identifier: string,
  purpose: OtpPurpose = 'recovery',
  portal?: string
): OtpRecord | null {
  const key = makeStoreKey(identifier, purpose, portal);
  let record = otpStore.get(key) || null;
  if (!record && purpose === 'admin_login') {
    const disk = readAdminOtpMap();
    record = disk[key] || null;
    if (record) otpStore.set(key, record);
  }
  if (!record) return null;
  if (record.expiresAt !== null && Date.now() > record.expiresAt) {
    otpStore.delete(key);
    return null;
  }
  return record;
}

export function verifyOtp(
  identifier: string,
  enteredOtp: string,
  signedSessionCookie?: string,
  opts?: { expectedPurpose?: OtpPurpose; portal?: 'customer' | 'dealer' | 'admin'; consume?: boolean }
): { valid: boolean; error?: string; resetToken?: string } {
  const cleanId = identifier.trim().toLowerCase();
  const cleanOtp = enteredOtp.trim();
  const expectedPurpose: OtpPurpose = opts?.expectedPurpose || 'recovery';
  const portal = opts?.portal;

  if (!/^\d{6}$/.test(cleanOtp)) {
    return { valid: false, error: 'Please enter a valid 6-digit verification code.' };
  }

  // 1. Check signed stateless session cookie (must match exact identifier, portal, and purpose)
  const cookiePayload = verifySignedPayload<{
    id: string;
    otp: string;
    purpose?: OtpPurpose;
    portal?: string;
    exp?: number | null;
  }>(signedSessionCookie);

  const key = makeStoreKey(cleanId, expectedPurpose, portal);

  if (
    cookiePayload &&
    cookiePayload.id === cleanId &&
    (cookiePayload.purpose || 'recovery') === expectedPurpose &&
    (!portal || !cookiePayload.portal || cookiePayload.portal === 'default' || cookiePayload.portal === portal)
  ) {
    if (cookiePayload.otp === cleanOtp) {
      if (opts?.consume) {
        otpStore.delete(key);
        if (expectedPurpose === 'admin_login') writeAdminOtpRecord(key, null);
        return { valid: true };
      }
      const resetToken = `tok-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
      otpStore.set(key, {
        otp: cleanOtp,
        purpose: expectedPurpose,
        portal,
        expiresAt: cookiePayload.exp ?? null,
        channel: 'email',
        createdAt: Date.now(),
        resetToken,
        resetTokenExpiresAt: Date.now() + 15 * 60 * 1000,
      });
      return { valid: true, resetToken };
    }
    return { valid: false, error: 'Invalid 6-digit verification code. Please try again.' };
  }

  // 2. Check server memory / persistent store for matching purpose + portal
  const record = getOtp(cleanId, expectedPurpose, portal);
  if (!record) {
    return {
      valid: false,
      error:
        expectedPurpose === 'admin_login'
          ? 'No active Admin OTP challenge found. Please sign in with email and password first.'
          : 'Verification code has expired or is invalid. Please request a new code.',
    };
  }

  if (record.purpose !== expectedPurpose) {
    return { valid: false, error: 'Invalid verification code type for this action.' };
  }

  if (record.otp !== cleanOtp) {
    return { valid: false, error: 'Invalid 6-digit verification code. Please try again.' };
  }

  if (opts?.consume) {
    otpStore.delete(key);
    if (expectedPurpose === 'admin_login') writeAdminOtpRecord(key, null);
    return { valid: true };
  }

  const resetToken = `tok-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  record.resetToken = resetToken;
  record.resetTokenExpiresAt = Date.now() + 15 * 60 * 1000;
  otpStore.set(key, record);

  return { valid: true, resetToken };
}

export function verifyResetToken(
  identifier: string,
  token: string,
  signedResetCookie?: string,
  opts?: { expectedPurpose?: OtpPurpose; portal?: string }
): boolean {
  const cleanId = identifier.trim().toLowerCase();
  const cleanTok = token.trim();
  const expectedPurpose = opts?.expectedPurpose || 'recovery';
  const portal = opts?.portal;

  const cookiePayload = verifySignedPayload<{
    id: string;
    tok: string;
    purpose?: OtpPurpose;
    portal?: string;
    exp: number;
  }>(signedResetCookie);
  if (
    cookiePayload &&
    cookiePayload.id === cleanId &&
    cookiePayload.tok === cleanTok &&
    (cookiePayload.purpose || 'recovery') === expectedPurpose &&
    (!portal || !cookiePayload.portal || cookiePayload.portal === 'default' || cookiePayload.portal === portal)
  ) {
    return true;
  }

  const key = makeStoreKey(cleanId, expectedPurpose, portal);
  const record = otpStore.get(key);
  if (!record || !record.resetToken) return false;
  if (record.resetToken !== cleanTok) return false;
  if (record.resetTokenExpiresAt && Date.now() > record.resetTokenExpiresAt) return false;
  return true;
}

export function clearOtp(
  identifier: string,
  purpose: OtpPurpose = 'recovery',
  portal?: string
): void {
  const key = makeStoreKey(identifier, purpose, portal);
  otpStore.delete(key);
  if (purpose === 'admin_login') {
    writeAdminOtpRecord(key, null);
  }
}

const ADMIN_PW_COOKIE_NAME = 'dc_admin_pw_override';

export { ADMIN_PW_COOKIE_NAME };

export function createAdminPasswordOverrideToken(email: string, newPassword: string): string {
  const pwHash = crypto
    .createHmac('sha256', getHmacSecret())
    .update(newPassword)
    .digest('hex');
  return signPayload({
    email: email.trim().toLowerCase(),
    pwHash,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });
}

export function verifyAdminPasswordOverrideToken(
  email: string,
  candidatePassword: string,
  token: string | undefined
): boolean {
  const parsed = verifySignedPayload<{ email: string; pwHash: string; exp: number }>(token);
  if (!parsed || parsed.email !== email.trim().toLowerCase()) return false;
  const candidateHash = crypto
    .createHmac('sha256', getHmacSecret())
    .update(candidatePassword)
    .digest('hex');
  const a = Buffer.from(parsed.pwHash, 'utf8');
  const b = Buffer.from(candidateHash, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
