import { NextResponse } from 'next/server';
import {
  checkOtpRateLimit,
  createOtpSessionToken,
  generateNumericOtp,
  setOtp,
} from '@/lib/otp-store';
import { dispatchOtpCode } from '@/lib/mail-otp';
import { getServerDb } from '@/lib/server-db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const GENERIC_RECOVERY_MESSAGE =
  'If an account is registered with this email address, a 6-digit verification code has been sent.';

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

    if (typeRaw !== 'recovery' && typeRaw !== 'email_verification') {
      return NextResponse.json(
        { error: 'Unsupported OTP type. Use recovery or email_verification.' },
        { status: 400 }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'OTP verification is supported for Customer and Dealer portals only.' },
        { status: 400 }
      );
    }

    const cleanEmail = identifierRaw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json(
        { error: 'Please enter a valid email address.' },
        { status: 400 }
      );
    }

    const purpose = typeRaw === 'email_verification' ? 'email_verification' : 'recovery';

    // Rate limit by email and IP to prevent abuse
    const ip = getClientIp(request);
    const idRate = checkOtpRateLimit(`${purpose}:${portalRaw}:${cleanEmail}`, {
      maxRequests: 5,
      windowMs: 10 * 60 * 1000,
      cooldownMs: 10 * 1000,
    });
    if (!idRate.allowed) {
      return NextResponse.json(
        { error: idRate.reason || 'Too many OTP requests. Please try again later.' },
        {
          status: 429,
          headers: { 'Retry-After': String(idRate.retryAfterSec || 15) },
        }
      );
    }

    const ipRate = checkOtpRateLimit(`${purpose}-ip:${ip}`, {
      maxRequests: 20,
      windowMs: 10 * 60 * 1000,
      cooldownMs: 0,
    });
    if (!ipRate.allowed) {
      return NextResponse.json(
        { error: 'Too many requests from this network. Please wait and try again.' },
        { status: 429, headers: { 'Retry-After': String(ipRate.retryAfterSec || 60) } }
      );
    }

    if (purpose === 'recovery') {
      const db = getServerDb();
      const isRegistered =
        portalRaw === 'customer'
          ? db.customers.some((c) => c.email.toLowerCase() === cleanEmail)
          : db.dealers.some((d) => d.email.toLowerCase() === cleanEmail) ||
            Boolean(db.dealerCredentials[cleanEmail]);

      // Never reveal whether the email exists in HTTP response
      if (!isRegistered) {
        return NextResponse.json({
          success: true,
          message: GENERIC_RECOVERY_MESSAGE,
          type: 'recovery',
          expiresInMinutes: 10,
        });
      }
    }

    const otp = generateNumericOtp();
    setOtp(cleanEmail, otp, 'email', {
      ttlMinutes: 10,
      purpose,
      portal: portalRaw,
    });

    await dispatchOtpCode({
      identifier: cleanEmail,
      otp,
      purpose,
      portal: portalRaw,
      channel: 'email',
    });

    const sessionToken = createOtpSessionToken(cleanEmail, otp, 'email', {
      ttlMinutes: 10,
      purpose,
      portal: portalRaw,
    });

    const response = NextResponse.json({
      success: true,
      message:
        purpose === 'email_verification'
          ? '6-digit verification code sent to your email address.'
          : GENERIC_RECOVERY_MESSAGE,
      type: purpose,
      expiresInMinutes: 10,
    });

    response.cookies.set('dc_otp_session', sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 10 * 60,
    });

    return response;
  } catch {
    return NextResponse.json(
      { error: 'Failed to process password recovery request.' },
      { status: 500 }
    );
  }
}
