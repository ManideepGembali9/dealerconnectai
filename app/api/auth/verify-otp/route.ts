import { NextResponse } from 'next/server';
import {
  verifyOtp,
  extractCookieValue,
  createResetSessionToken,
} from '@/lib/otp-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const identifier = typeof body?.identifier === 'string' ? body.identifier : '';
    const otp = typeof body?.otp === 'string' ? body.otp : String(body?.otp ?? '');
    const portalRaw = typeof body?.portal === 'string' ? body.portal.trim().toLowerCase() : 'customer';
    const typeRaw = typeof body?.type === 'string' ? body.type.trim().toLowerCase() : '';

    if (!identifier || !otp) {
      return NextResponse.json(
        { error: 'Email address and 6-digit OTP code are required.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    // Strict OTP scope: Forgot Password recovery only
    if (typeRaw !== 'recovery') {
      return NextResponse.json(
        { error: 'Invalid verification type. Only Forgot Password recovery OTP is accepted.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'Password recovery OTP verification is only available for Customer and Dealer accounts.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const cleanId = identifier.trim().toLowerCase();
    const cleanOtp = otp.trim();
    const otpCookie = extractCookieValue(request.headers.get('cookie'), 'dc_otp_session');

    // Verify hashed OTP and enforce single-use consumption immediately on match
    const result = verifyOtp(cleanId, cleanOtp, otpCookie, {
      expectedPurpose: 'recovery',
      portal: portalRaw,
      consume: false,
    });

    if (!result.valid || !result.resetToken) {
      const statusCode = result.exhausted ? 429 : 400;
      const errRes = NextResponse.json(
        { error: result.error || 'Invalid or expired verification code.' },
        { status: statusCode, headers: NO_STORE_HEADERS }
      );
      if (result.exhausted) {
        errRes.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
      }
      return errRes;
    }

    const resetCookie = createResetSessionToken(cleanId, result.resetToken, {
      ttlMinutes: 10,
      purpose: 'recovery',
      portal: portalRaw,
    });

    const response = NextResponse.json(
      {
        success: true,
        message: 'OTP verified successfully. Please create your new password.',
        resetToken: result.resetToken,
        type: 'recovery',
      },
      { headers: NO_STORE_HEADERS }
    );

    // Clear dc_otp_session immediately so OTP cannot be re-verified
    response.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
    response.cookies.set('dc_reset_session', resetCookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 10 * 60,
    });

    return response;
  } catch {
    return NextResponse.json(
      { error: 'Failed to verify OTP code.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
