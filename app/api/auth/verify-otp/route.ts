import { NextResponse } from 'next/server';
import {
  createResetSessionToken,
  extractCookieValue,
  verifyPasswordResetOtpInDb,
  type RecoveryPortal,
} from '@/lib/otp-store';
import {
  createSupabaseAdminClient,
  resolvePortalRecoveryAccount,
} from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const identifierRaw =
      typeof body?.email === 'string'
        ? body.email
        : typeof body?.identifier === 'string'
          ? body.identifier
          : '';
    const otp = typeof body?.otp === 'string' ? body.otp : String(body?.otp ?? '');
    const typeRaw = typeof body?.type === 'string' ? body.type.trim().toLowerCase() : 'recovery';
    const portalRaw = typeof body?.portal === 'string' ? body.portal.trim().toLowerCase() : '';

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
    const portal: RecoveryPortal = portalRaw;

    const cleanId = identifierRaw.trim().toLowerCase();
    const cleanOtp = otp.trim();
    if (!cleanId || !EMAIL_REGEX.test(cleanId) || !cleanOtp) {
      return NextResponse.json(
        { error: 'Valid email address and 6-digit OTP code are required.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { error: 'Password recovery requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    // Verify account role against DB role system before allowing OTP verification
    const account = await resolvePortalRecoveryAccount({
      email: cleanId,
      requestedPortal: portal,
    });
    if (!account.configured) {
      return NextResponse.json(
        { error: account.error || 'Supabase Admin configuration is required.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    if (!account.eligible) {
      if (account.reason === 'db_error') {
        return NextResponse.json(
          { error: account.error || 'Unable to verify account role.' },
          { status: 500, headers: NO_STORE_HEADERS }
        );
      }
      return NextResponse.json(
        { error: 'Verification code has expired or is invalid. Please request a new OTP.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const otpCookie = extractCookieValue(request.headers.get('cookie'), 'dc_otp_session');

    // Verify hashed OTP in Postgres and enforce single-use consumption immediately
    const result = await verifyPasswordResetOtpInDb(supabaseAdmin, {
      email: cleanId,
      enteredOtp: cleanOtp,
      portal,
      signedSessionCookie: otpCookie,
    });

    if (!result.valid || !result.resetToken || !result.resetId) {
      const tooManyAttempts = Boolean(
        result.exhausted && result.error?.toLowerCase().includes('too many')
      );
      const errRes = NextResponse.json(
        { error: result.error || 'Invalid OTP code.', exhausted: Boolean(result.exhausted) },
        { status: tooManyAttempts ? 429 : 400, headers: NO_STORE_HEADERS }
      );
      if (result.exhausted) {
        errRes.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
      }
      return errRes;
    }

    const resetCookie = createResetSessionToken(cleanId, result.resetId, {
      ttlMinutes: 10,
      purpose: 'recovery',
      portal,
    });

    const response = NextResponse.json(
      {
        verified: true,
        message: 'OTP verified successfully. Please create your new password.',
        resetToken: result.resetToken,
        type: 'recovery',
        portal,
      },
      { headers: NO_STORE_HEADERS }
    );

    // Clear dc_otp_session immediately so the OTP cannot be re-verified
    response.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
    response.cookies.set('dc_reset_session', resetCookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 600,
    });

    return response;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to verify OTP code.';
    console.error('[AUTH-OTP] /api/auth/verify-otp failed:', message);
    return NextResponse.json(
      { error: 'Failed to verify OTP code.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
