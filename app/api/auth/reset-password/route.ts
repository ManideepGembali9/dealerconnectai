import { NextResponse } from 'next/server';
import {
  verifyResetToken,
  clearOtp,
  extractCookieValue,
} from '@/lib/otp-store';
import { mutateServerDb } from '@/lib/server-db';
import { hashPassword } from '@/lib/password';
import {
  findSupabaseCustomerByEmail,
  syncSupabaseDealerPasswordIfPresent,
  updateSupabaseCustomerPassword,
} from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const identifier = typeof body?.identifier === 'string' ? body.identifier : '';
    const resetToken = typeof body?.resetToken === 'string' ? body.resetToken : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    const portalRaw = typeof body?.portal === 'string' ? body.portal.trim().toLowerCase() : 'customer';

    if (!identifier || !resetToken || !newPassword) {
      return NextResponse.json(
        { error: 'Email, verified reset session, and new password are required.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'Invalid portal for password recovery.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (newPassword.length < 6) {
      return NextResponse.json(
        { error: 'Password must be at least 6 characters long.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const cleanId = identifier.trim().toLowerCase();

    // Verify AND consume single-use recovery reset token + HTTP-only cookie bound to portal
    const resetCookie = extractCookieValue(request.headers.get('cookie'), 'dc_reset_session');
    const isValidToken = verifyResetToken(cleanId, resetToken, resetCookie, {
      expectedPurpose: 'recovery',
      portal: portalRaw,
      consume: true,
    });
    if (!isValidToken) {
      return NextResponse.json(
        { error: 'Invalid, expired, or already-used password recovery session. Please request a new OTP.' },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    clearOtp(cleanId, 'recovery', portalRaw);

    if (portalRaw === 'customer') {
      const lookup = await findSupabaseCustomerByEmail(cleanId);
      if (!lookup.configured) {
        return NextResponse.json(
          {
            error:
              'Customer password reset requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.',
          },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }
      if (!lookup.user) {
        return NextResponse.json(
          { error: 'Unable to locate customer account in Supabase Auth.' },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const supaUpdate = await updateSupabaseCustomerPassword(lookup.user.id, newPassword);
      if (!supaUpdate.ok) {
        return NextResponse.json(
          { error: supaUpdate.error || 'Unable to update password in Supabase Auth.' },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const response = NextResponse.json(
        {
          success: true,
          message: 'Password updated successfully! Please sign in with your new password.',
        },
        { headers: NO_STORE_HEADERS }
      );
      response.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
      response.cookies.set('dc_reset_session', '', { path: '/', maxAge: 0 });
      return response;
    }

    // Dealer password reset: hash with scrypt and preserve dealer status / approval state
    const updateResult = mutateServerDb((state) => {
      const matchedDealer = state.dealers.find((d) => d.email.toLowerCase() === cleanId);
      const existingCred = state.dealerCredentials[cleanId];
      if (!matchedDealer && !existingCred) {
        return { found: false as const };
      }
      state.dealerCredentials[cleanId] = {
        dealerId: matchedDealer?.id || existingCred!.dealerId,
        email: cleanId,
        password: hashPassword(newPassword),
        status: existingCred?.status || matchedDealer?.status || 'pending',
      };
      return { found: true as const };
    });

    if (!updateResult.found) {
      return NextResponse.json(
        { error: 'Unable to complete password reset. Please verify your dealer email and try again.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    await syncSupabaseDealerPasswordIfPresent(cleanId, newPassword);

    const response = NextResponse.json(
      {
        success: true,
        message: 'Dealer password updated securely! Please sign in with your new password.',
      },
      { headers: NO_STORE_HEADERS }
    );
    response.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
    response.cookies.set('dc_reset_session', '', { path: '/', maxAge: 0 });
    return response;
  } catch {
    return NextResponse.json(
      { error: 'Failed to update password.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
