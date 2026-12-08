import { NextResponse } from 'next/server';
import {
  consumePasswordResetTokenInDb,
  extractCookieValue,
  revokeActiveOtpsInDb,
  type RecoveryPortal,
} from '@/lib/otp-store';
import {
  createSupabaseAdminClient,
  updateVerifiedAccountPassword,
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
    const resetToken = typeof body?.resetToken === 'string' ? body.resetToken : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    const hasConfirmField = body?.confirmPassword !== undefined;
    const confirmPassword =
      typeof body?.confirmPassword === 'string' ? body.confirmPassword : '';
    const portalRaw = typeof body?.portal === 'string' ? body.portal.trim().toLowerCase() : '';

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'Password reset is only supported for Customer and Dealer portals.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    const portal: RecoveryPortal = portalRaw;

    const cleanId = identifierRaw.trim().toLowerCase();
    if (!cleanId || !EMAIL_REGEX.test(cleanId) || !resetToken.trim()) {
      return NextResponse.json(
        { error: 'Valid email address and verified recovery token are required.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (newPassword.trim().length < 6 || newPassword.length > 128) {
      return NextResponse.json(
        { error: 'New password must be between 6 and 128 characters long.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (hasConfirmField && confirmPassword !== newPassword) {
      return NextResponse.json(
        { error: 'New password and confirmation password do not match.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { error: 'Password reset requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.' },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const resetCookie = extractCookieValue(request.headers.get('cookie'), 'dc_reset_session');

    // Atomically verify & consume single-use reset authorization bound to email + portal
    const claim = await consumePasswordResetTokenInDb(supabaseAdmin, {
      email: cleanId,
      resetToken,
      portal,
      signedResetCookie: resetCookie,
    });

    if (!claim.ok) {
      return NextResponse.json(
        { error: claim.error || 'Invalid, expired, or already-used password recovery session. Please request a new OTP.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    // Update password securely via Supabase Auth (and sync Dealer login credentials)
    const updateRes = await updateVerifiedAccountPassword({
      email: cleanId,
      portal,
      newPassword,
    });

    if (!updateRes.ok) {
      return NextResponse.json(
        { error: updateRes.error || 'Unable to update password.' },
        { status: updateRes.status || 500, headers: NO_STORE_HEADERS }
      );
    }

    // Clean up any remaining active OTP rows for this account
    await revokeActiveOtpsInDb(supabaseAdmin, cleanId, portal);

    const response = NextResponse.json(
      {
        success: true,
        portal,
        message:
          portal === 'dealer'
            ? 'Dealer password updated successfully! You can now sign in to the Dealer Portal.'
            : 'Customer password updated successfully! You can now sign in with your new password.',
      },
      { headers: NO_STORE_HEADERS }
    );

    response.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
    response.cookies.set('dc_reset_session', '', { path: '/', maxAge: 0 });
    return response;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to reset password.';
    console.error('[AUTH-OTP] /api/auth/reset-password failed:', message);
    return NextResponse.json(
      { error: 'Unable to reset password.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
