import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Server-side HMAC/SHA-256 Hashed OTP & Single-Use Reset Token Store
// - Stores ONLY hashed OTPs (never plaintext OTPs in memory, disk, logs, or cookies)
// - Enforces 5-minute expiry, 60-second resend cooldown, max 5 attempts, and single-use consumption
// - Invalidates previous OTPs immediately whenever a new OTP is generated
// - Keeps Admin 3-step login OTP non-expiring (expiresAt: null) while isolating portals & purposes

export type OtpPurpose = 'recovery' | 'admin_login';
export type OtpChannel = 'email';

export type OtpRecord = {
  otpId: string;
  nonce: string;
  otpHash: string;
  purpose: OtpPurpose;
  portal: 'customer' | 'dealer' | 'admin';
  expiresAt: number | null; // null = never expires automatically (used for Admin 3-step login)
  channel: OtpChannel;
  createdAt: number;
  attempts: number;
  maxAttempts: number;
};

type ResetTokenRecord = {
  resetId: string;
  tokenHash: string;
  purpose: OtpPurpose;
  portal: 'customer' | 'dealer' | 'admin';
  expiresAt: number;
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
  // eslint-disable-next-line no-var
  var __dc_otp_attempts__: Map<string, number> | undefined;
  // eslint-disable-next-line no-var
  var __dc_otp_revoked__: Set<string> | undefined;
  // eslint-disable-next-line no-var
  var __dc_otp_active_id__: Map<string, string> | undefined;
  // eslint-disable-next-line no-var
  var __dc_reset_store__: Map<string, ResetTokenRecord> | undefined;
  // eslint-disable-next-line no-var
  var __dc_reset_consumed__: Set<string> | undefined;
}

if (!global.__dc_otp_store__) global.__dc_otp_store__ = new Map<string, OtpRecord>();
if (!global.__dc_otp_rl__) global.__dc_otp_rl__ = new Map<string, RateLimitEntry>();
if (!global.__dc_otp_attempts__) global.__dc_otp_attempts__ = new Map<string, number>();
if (!global.__dc_otp_revoked__) global.__dc_otp_revoked__ = new Set<string>();
if (!global.__dc_otp_active_id__) global.__dc_otp_active_id__ = new Map<string, string>();
if (!global.__dc_reset_store__) global.__dc_reset_store__ = new Map<string, ResetTokenRecord>();
if (!global.__dc_reset_consumed__) global.__dc_reset_consumed__ = new Set<string>();

export const otpStore = global.__dc_otp_store__;
const rateLimitStore = global.__dc_otp_rl__;
const attemptStore = global.__dc_otp_attempts__;
const revokedOtpIds = global.__dc_otp_revoked__;
const activeOtpIdByKey = global.__dc_otp_active_id__;
const resetTokenStore = global.__dc_reset_store__;
const consumedResetIds = global.__dc_reset_consumed__;

const DATA_DIR = path.join(process.cwd(), '.dc-data');
const ADMIN_OTP_FILE = path.join(DATA_DIR, 'admin-otp-store.json');

export function getOtpExpiryMinutes(): number {
  const parsed = Number.parseInt(process.env.OTP_EXPIRY_MINUTES || '5', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
}

export function getOtpResendCooldownSeconds(): number {
  const parsed = Number.parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || '60', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 60;
}

export function getOtpMaxAttempts(): number {
  const parsed = Number.parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
}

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

const globalOtpSecretHolder = globalThis as typeof globalThis & {
  __dc_otp_hmac_secret__?: string;
};

function getHmacSecret(): string {
  const configured =
    process.env.AUTH_SECRET ||
    process.env.OTP_SECRET ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.SMTP_PASS;
  if (configured && configured.trim()) {
    return configured.trim();
  }
  if (!globalOtpSecretHolder.__dc_otp_hmac_secret__) {
    globalOtpSecretHolder.__dc_otp_hmac_secret__ = crypto.randomBytes(32).toString('hex');
  }
  return globalOtpSecretHolder.__dc_otp_hmac_secret__;
}

function computeOtpHash(
  identifier: string,
  purpose: OtpPurpose,
  portal: string,
  nonce: string,
  otp: string
): string {
  return crypto
    .createHmac('sha256', getHmacSecret())
    .update(`${purpose}:${portal.toLowerCase()}:${identifier.trim().toLowerCase()}:${nonce}:${otp.trim()}`)
    .digest('hex');
}

function computeResetHash(
  identifier: string,
  purpose: OtpPurpose,
  portal: string,
  token: string
): string {
  return crypto
    .createHmac('sha256', getHmacSecret())
    .update(`reset:${purpose}:${portal.toLowerCase()}:${identifier.trim().toLowerCase()}:${token.trim()}`)
    .digest('hex');
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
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
  const windowMs = opts?.windowMs ?? 15 * 60 * 1000;
  const cooldownMs = opts?.cooldownMs ?? getOtpResendCooldownSeconds() * 1000;
  const now = Date.now();
  const cleanKey = key.trim().toLowerCase();
  const existing = rateLimitStore.get(cleanKey) || { timestamps: [], lastSentAt: 0 };

  if (cooldownMs > 0 && existing.lastSentAt > 0 && now - existing.lastSentAt < cooldownMs) {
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
      reason: `Too many OTP requests. Please wait ${retryAfterSec}s and try again.`,
    };
  }

  recent.push(now);
  rateLimitStore.set(cleanKey, { timestamps: recent, lastSentAt: now });
  return { allowed: true };
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function setOtp(
  identifier: string,
  otp: string,
  channel: OtpChannel,
  opts: {
    ttlMinutes?: number | null;
    purpose: OtpPurpose;
    portal: 'customer' | 'dealer' | 'admin';
  }
): OtpRecord {
  const cleanId = identifier.trim().toLowerCase();
  const purpose = opts.purpose;
  const portal = opts.portal;
  const ttlMinutes =
    purpose === 'admin_login' ? null : (opts.ttlMinutes ?? getOtpExpiryMinutes());
  const expiresAt = ttlMinutes === null ? null : Date.now() + ttlMinutes * 60 * 1000;
  const key = makeStoreKey(cleanId, purpose, portal);

  // Immediately invalidate any previous active OTP & reset token for this key
  const previousRecord = otpStore.get(key);
  if (previousRecord?.otpId) {
    revokedOtpIds.add(previousRecord.otpId);
  }
  const previousActiveId = activeOtpIdByKey.get(key);
  if (previousActiveId) {
    revokedOtpIds.add(previousActiveId);
  }
  const prevReset = resetTokenStore.get(key);
  if (prevReset?.resetId) {
    consumedResetIds.add(prevReset.resetId);
    resetTokenStore.delete(key);
  }

  const otpId = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(16).toString('hex');
  const otpHash = computeOtpHash(cleanId, purpose, portal, nonce, otp);

  const record: OtpRecord = {
    otpId,
    nonce,
    otpHash,
    purpose,
    portal,
    expiresAt,
    channel,
    createdAt: Date.now(),
    attempts: 0,
    maxAttempts: getOtpMaxAttempts(),
  };

  otpStore.set(key, record);
  activeOtpIdByKey.set(key, otpId);
  attemptStore.set(otpId, 0);

  if (purpose === 'admin_login') {
    writeAdminOtpRecord(key, record);
  }

  return record;
}

export function createOtpSessionToken(
  identifier: string,
  record: OtpRecord
): string {
  // Never store plaintext OTP in cookie — store hashed challenge metadata only
  return signPayload({
    id: identifier.trim().toLowerCase(),
    otpId: record.otpId,
    nonce: record.nonce,
    otpHash: record.otpHash,
    channel: record.channel,
    purpose: record.purpose,
    portal: record.portal,
    maxAttempts: record.maxAttempts,
    exp: record.expiresAt,
  });
}

export function getOtp(
  identifier: string,
  purpose: OtpPurpose,
  portal: 'customer' | 'dealer' | 'admin'
): OtpRecord | null {
  const key = makeStoreKey(identifier, purpose, portal);
  let record = otpStore.get(key) || null;
  if (!record && purpose === 'admin_login') {
    const disk = readAdminOtpMap();
    const diskRec = disk[key];
    if (diskRec?.otpHash && diskRec?.otpId && !revokedOtpIds.has(diskRec.otpId)) {
      record = diskRec;
      otpStore.set(key, record);
      activeOtpIdByKey.set(key, record.otpId);
    }
  }
  if (!record) return null;
  if (revokedOtpIds.has(record.otpId)) {
    otpStore.delete(key);
    return null;
  }
  if (record.expiresAt !== null && Date.now() > record.expiresAt) {
    revokedOtpIds.add(record.otpId);
    otpStore.delete(key);
    return null;
  }
  return record;
}

function invalidateChallenge(
  key: string,
  otpId: string,
  purpose: OtpPurpose
): void {
  revokedOtpIds.add(otpId);
  otpStore.delete(key);
  if (activeOtpIdByKey.get(key) === otpId) {
    activeOtpIdByKey.delete(key);
  }
  if (purpose === 'admin_login') {
    writeAdminOtpRecord(key, null);
  }
}

export function createResetSessionToken(
  identifier: string,
  resetToken: string,
  opts: { ttlMinutes?: number; purpose: OtpPurpose; portal: 'customer' | 'dealer' | 'admin' }
): string {
  const cleanId = identifier.trim().toLowerCase();
  const ttlMinutes = opts.ttlMinutes ?? 10;
  const expiresAt = Date.now() + ttlMinutes * 60 * 1000;
  const key = makeStoreKey(cleanId, opts.purpose, opts.portal);
  const resetId = crypto.randomBytes(12).toString('hex');
  const tokenHash = computeResetHash(cleanId, opts.purpose, opts.portal, resetToken);

  const prev = resetTokenStore.get(key);
  if (prev?.resetId) consumedResetIds.add(prev.resetId);

  resetTokenStore.set(key, {
    resetId,
    tokenHash,
    purpose: opts.purpose,
    portal: opts.portal,
    expiresAt,
  });

  return signPayload({
    id: cleanId,
    resetId,
    tokenHash,
    purpose: opts.purpose,
    portal: opts.portal,
    exp: expiresAt,
  });
}

export function createAdminPendingToken(email: string): string {
  return signPayload({
    id: email.trim().toLowerCase(),
    role: 'admin_pw_verified',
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

export function verifyOtp(
  identifier: string,
  enteredOtp: string,
  signedSessionCookie: string | undefined,
  opts: {
    expectedPurpose: OtpPurpose;
    portal: 'customer' | 'dealer' | 'admin';
    consume?: boolean;
  }
): {
  valid: boolean;
  exhausted?: boolean;
  error?: string;
  resetToken?: string;
} {
  const cleanId = identifier.trim().toLowerCase();
  const cleanOtp = enteredOtp.trim();
  const expectedPurpose = opts.expectedPurpose;
  const portal = opts.portal;
  const key = makeStoreKey(cleanId, expectedPurpose, portal);

  if (!/^\d{6}$/.test(cleanOtp)) {
    return { valid: false, error: 'Please enter a valid 6-digit verification code.' };
  }

  // Prefer server store record; fall back to signed hashed cookie if process memory restarted
  let challenge = getOtp(cleanId, expectedPurpose, portal);

  if (!challenge && signedSessionCookie) {
    const cookiePayload = verifySignedPayload<{
      id: string;
      otpId: string;
      nonce: string;
      otpHash: string;
      purpose: OtpPurpose;
      portal: 'customer' | 'dealer' | 'admin';
      maxAttempts?: number;
      exp?: number | null;
    }>(signedSessionCookie);

    if (
      cookiePayload &&
      cookiePayload.id === cleanId &&
      cookiePayload.purpose === expectedPurpose &&
      cookiePayload.portal === portal &&
      cookiePayload.otpId &&
      cookiePayload.nonce &&
      cookiePayload.otpHash
    ) {
      const latestActiveId = activeOtpIdByKey.get(key);
      if (
        !revokedOtpIds.has(cookiePayload.otpId) &&
        (!latestActiveId || latestActiveId === cookiePayload.otpId)
      ) {
        challenge = {
          otpId: cookiePayload.otpId,
          nonce: cookiePayload.nonce,
          otpHash: cookiePayload.otpHash,
          purpose: cookiePayload.purpose,
          portal: cookiePayload.portal,
          expiresAt: cookiePayload.exp ?? null,
          channel: 'email',
          createdAt: Date.now(),
          attempts: attemptStore.get(cookiePayload.otpId) ?? 0,
          maxAttempts: cookiePayload.maxAttempts ?? getOtpMaxAttempts(),
        };
      }
    }
  }

  if (!challenge) {
    return {
      valid: false,
      error:
        expectedPurpose === 'admin_login'
          ? 'No active Admin OTP challenge found. Please sign in with email and password first.'
          : 'Verification code has expired or is invalid. Please request a new OTP.',
    };
  }

  if (revokedOtpIds.has(challenge.otpId)) {
    invalidateChallenge(key, challenge.otpId, expectedPurpose);
    return {
      valid: false,
      exhausted: true,
      error: 'This OTP has already been used or invalidated. Please request a new OTP.',
    };
  }

  const latestActiveId = activeOtpIdByKey.get(key);
  if (latestActiveId && latestActiveId !== challenge.otpId) {
    revokedOtpIds.add(challenge.otpId);
    return {
      valid: false,
      exhausted: true,
      error: 'A newer OTP was generated. Please enter the latest 6-digit verification code.',
    };
  }

  if (challenge.expiresAt !== null && Date.now() > challenge.expiresAt) {
    invalidateChallenge(key, challenge.otpId, expectedPurpose);
    return {
      valid: false,
      exhausted: true,
      error: 'Verification code has expired. Please request a new OTP.',
    };
  }

  const candidateHash = computeOtpHash(
    cleanId,
    expectedPurpose,
    portal,
    challenge.nonce,
    cleanOtp
  );

  if (!timingSafeHexEquals(candidateHash, challenge.otpHash)) {
    const nextAttempts = (attemptStore.get(challenge.otpId) ?? challenge.attempts ?? 0) + 1;
    attemptStore.set(challenge.otpId, nextAttempts);
    challenge.attempts = nextAttempts;

    if (nextAttempts >= challenge.maxAttempts) {
      invalidateChallenge(key, challenge.otpId, expectedPurpose);
      return {
        valid: false,
        exhausted: true,
        error: 'Too many incorrect OTP attempts. Please request a new verification code.',
      };
    }

    if (otpStore.has(key)) {
      otpStore.set(key, challenge);
    }
    if (expectedPurpose === 'admin_login') {
      writeAdminOtpRecord(key, challenge);
    }

    const remaining = challenge.maxAttempts - nextAttempts;
    return {
      valid: false,
      error: `Invalid 6-digit verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
    };
  }

  // Single-use: consume/revoke OTP immediately on verification
  invalidateChallenge(key, challenge.otpId, expectedPurpose);

  if (opts.consume || expectedPurpose === 'admin_login') {
    return { valid: true };
  }

  const resetToken = `tok-${crypto.randomBytes(16).toString('hex')}`;
  return { valid: true, resetToken };
}

export function verifyResetToken(
  identifier: string,
  token: string,
  signedResetCookie: string | undefined,
  opts: {
    expectedPurpose: OtpPurpose;
    portal: 'customer' | 'dealer' | 'admin';
    consume?: boolean;
  }
): boolean {
  const cleanId = identifier.trim().toLowerCase();
  const cleanTok = token.trim();
  const expectedPurpose = opts.expectedPurpose;
  const portal = opts.portal;
  const key = makeStoreKey(cleanId, expectedPurpose, portal);
  const candidateHash = computeResetHash(cleanId, expectedPurpose, portal, cleanTok);

  const memRec = resetTokenStore.get(key);
  if (memRec) {
    if (consumedResetIds.has(memRec.resetId) || Date.now() > memRec.expiresAt) {
      resetTokenStore.delete(key);
      return false;
    }
    if (!timingSafeHexEquals(candidateHash, memRec.tokenHash)) {
      return false;
    }
    if (opts.consume) {
      consumedResetIds.add(memRec.resetId);
      resetTokenStore.delete(key);
    }
    return true;
  }

  const cookiePayload = verifySignedPayload<{
    id: string;
    resetId: string;
    tokenHash: string;
    purpose: OtpPurpose;
    portal: string;
    exp: number;
  }>(signedResetCookie);

  if (
    cookiePayload &&
    cookiePayload.id === cleanId &&
    cookiePayload.purpose === expectedPurpose &&
    cookiePayload.portal === portal &&
    cookiePayload.resetId &&
    !consumedResetIds.has(cookiePayload.resetId) &&
    timingSafeHexEquals(candidateHash, cookiePayload.tokenHash)
  ) {
    if (opts.consume) {
      consumedResetIds.add(cookiePayload.resetId);
    }
    return true;
  }

  return false;
}

export function clearOtp(
  identifier: string,
  purpose: OtpPurpose,
  portal: 'customer' | 'dealer' | 'admin'
): void {
  const key = makeStoreKey(identifier, purpose, portal);
  const rec = otpStore.get(key);
  if (rec?.otpId) {
    revokedOtpIds.add(rec.otpId);
  }
  otpStore.delete(key);
  activeOtpIdByKey.delete(key);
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
