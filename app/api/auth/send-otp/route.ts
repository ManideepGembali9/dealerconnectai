import { NextResponse } from 'next/server';
import {
  checkOtpRateLimit,
  createOtpSessionToken,
  generateNumericOtp,
  getOtpExpiryMinutes,
  getOtpResendCooldownSeconds,
  setOtp,
} from '@/lib/otp-store';
import { dispatchOtpCode, inspectSmtpEnvStatus } from '@/lib/mail-otp';
import { getServerDb } from '@/lib/server-db';
import { findSupabaseCustomerByEmail, isSupabaseAdminConfigured } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

const GENERIC_RECOVERY_MESSAGE =
  'If an account is registered with this email address, a 6-digit verification OTP has been sent.';

function getClientIp(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return request.headers.get('x-real-ip') || 'local';
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const identifierRaw =
      typeof body?.identifier === 'string'
        ? body.identifier
        : typeof body?.email === 'string'
          ? body.email
          : '';
    const portalRaw = typeof body?.portal === 'string' ? body.portal.trim().toLowerCase() : 'customer';
    const typeRaw = typeof body?.type === 'string' ? body.type.trim().toLowerCase() : 'recovery';

    // Strict OTP scope: Forgot Password ONLY for Customer & Dealer portals
    if (typeRaw !== 'recovery') {
      return NextResponse.json(
        { error: 'OTP verification is only permitted for Forgot Password (type: "recovery").' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'Password recovery OTP is supported for Customer and Dealer portals only.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const cleanEmail = identifierRaw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json(
        { error: 'Please enter a valid registered email address.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const smtpStatus = inspectSmtpEnvStatus();
    if (!smtpStatus.configured) {
      const problemVars = [
        ...smtpStatus.missingRequired,
        ...smtpStatus.invalidEnvVars.filter((v) => v === 'GMAIL_USER'),
      ];
      console.error('[AUTH-OTP] /api/auth/send-otp aborted: incomplete SMTP environment variables:', {
        portal: portalRaw,
        missingRequiredEnvVars: smtpStatus.missingRequired,
        invalidEnvVars: smtpStatus.invalidEnvVars,
        missingOptionalEnvVars: smtpStatus.missingOptional,
      });
      return NextResponse.json(
        {
          error: `Email OTP service is not configured. Missing or invalid server environment variables: ${problemVars.join(', ')}.`,
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (portalRaw === 'customer' && !isSupabaseAdminConfigured()) {
      console.error('[AUTH-OTP] /api/auth/send-otp aborted: missing required environment variable:', {
        portal: portalRaw,
        missingRequiredEnvVars: ['SUPABASE_SERVICE_ROLE_KEY'],
      });
      return NextResponse.json(
        {
          error:
            'Customer password recovery requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const cooldownSec = getOtpResendCooldownSeconds();
    const expiryMinutes = getOtpExpiryMinutes();
    const ip = getClientIp(request);

    const idRate = checkOtpRateLimit(`recovery:${portalRaw}:${cleanEmail}`, {
      maxRequests: 5,
      windowMs: 15 * 60 * 1000,
      cooldownMs: cooldownSec * 1000,
    });
    if (!idRate.allowed) {
      return NextResponse.json(
        {
          error: idRate.reason || `Please wait ${idRate.retryAfterSec || cooldownSec}s before requesting another OTP.`,
          retryAfterSec: idRate.retryAfterSec || cooldownSec,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(idRate.retryAfterSec || cooldownSec),
          },
        }
      );
    }

    const ipRate = checkOtpRateLimit(`recovery-ip:${ip}`, {
      maxRequests: 25,
      windowMs: 15 * 60 * 1000,
      cooldownMs: 0,
    });
    if (!ipRate.allowed) {
      return NextResponse.json(
        {
          error: 'Too many OTP requests from this network. Please wait and try again.',
          retryAfterSec: ipRate.retryAfterSec || 60,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(ipRate.retryAfterSec || 60),
          },
        }
      );
    }

    let accountExists = false;
    if (portalRaw === 'customer') {
      const lookup = await findSupabaseCustomerByEmail(cleanEmail);
      accountExists = Boolean(lookup.user);
    } else {
      const db = getServerDb();
      accountExists =
        db.dealers.some((d) => d.email.toLowerCase() === cleanEmail) ||
        Boolean(db.dealerCredentials[cleanEmail]);
    }

    if (!accountExists) {
      // Non-enumerating response: do not reveal account existence or issue OTPs
      return NextResponse.json(
        {
          success: true,
          message: GENERIC_RECOVERY_MESSAGE,
          type: 'recovery',
          expiresInMinutes: expiryMinutes,
          cooldownSeconds: cooldownSec,
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const otp = generateNumericOtp();
    const dispatchResult = await dispatchOtpCode({
      identifier: cleanEmail,
      otp,
      purpose: 'recovery',
      portal: portalRaw,
    });

    if (!dispatchResult.ok) {
      return NextResponse.json(
        {
          error:
            dispatchResult.error ||
            'Unable to send verification email. Please verify SMTP settings or try again later.',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const record = setOtp(cleanEmail, otp, 'email', {
      ttlMinutes: expiryMinutes,
      purpose: 'recovery',
      portal: portalRaw,
    });

    const sessionToken = createOtpSessionToken(cleanEmail, record);

    const response = NextResponse.json(
      {
        success: true,
        message: GENERIC_RECOVERY_MESSAGE,
        type: 'recovery',
        expiresInMinutes: expiryMinutes,
        cooldownSeconds: cooldownSec,
      },
      { headers: NO_STORE_HEADERS }
    );

    response.cookies.set('dc_otp_session', sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: expiryMinutes * 60,
    });

    return response;
  } catch (err: unknown) {
    const code =
      typeof (err as { code?: unknown })?.code === 'string'
        ? (err as { code: string }).code
        : 'UNKNOWN';
    const message =
      err instanceof Error ? err.message.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '[redacted-email]') : 'Unexpected error';
    console.error('[AUTH-OTP] Unexpected /api/auth/send-otp failure:', { code, message });
    return NextResponse.json(
      { error: 'Unable to send OTP verification code.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
