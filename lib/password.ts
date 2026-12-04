import crypto from 'crypto';

const SCRYPT_PREFIX = 'scrypt$';
const KEY_LENGTH = 64;

export function isHashedPassword(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(SCRYPT_PREFIX);
}

/**
 * Hashes a password with a per-password 16-byte cryptographic random salt using Node's scrypt.
 * Format: scrypt$<saltHex>$<derivedKeyHex>
 */
export function hashPassword(plainPassword: string): string {
  const clean = plainPassword.trim();
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, KEY_LENGTH).toString('hex');
  return `${SCRYPT_PREFIX}${salt}$${derived}`;
}

/**
 * Verifies a plaintext password candidate against a salted scrypt hash in constant time.
 * Falls back to constant-time equality only for pre-existing unhashed legacy records.
 */
export function verifyPassword(plainPassword: string, storedValue: string | null | undefined): boolean {
  const candidate = plainPassword.trim();
  if (!candidate || !storedValue || typeof storedValue !== 'string') {
    return false;
  }

  if (storedValue.startsWith(SCRYPT_PREFIX)) {
    const parts = storedValue.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) return false;
    try {
      const derived = crypto.scryptSync(candidate, salt, KEY_LENGTH);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (derived.length !== expectedBuf.length) return false;
      return crypto.timingSafeEqual(derived, expectedBuf);
    } catch {
      return false;
    }
  }

  // Legacy migration safety for unhashed pre-existing records
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(storedValue.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
