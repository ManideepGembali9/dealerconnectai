import { NextResponse } from 'next/server';
import {
  verifyResetToken,
  clearOtp,
  extractCookieValue,
} from '@/lib/otp-store';
import { mutateServerDb } from '@/lib/server-db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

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
        { status: 400 }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'Invalid portal for password recovery.' },
        { status: 400 }
      );
    }

    if (newPassword.length < 6) {
      return NextResponse.json(
        { error: 'Password must be at least 6 characters long.' },
        { status: 400 }
      );
    }

    const cleanId = identifier.trim().toLowerCase();

    // Verify recovery reset token + HTTP-only reset cookie bound to exact portal & purpose='recovery'
    const resetCookie = extractCookieValue(request.headers.get('cookie'), 'dc_reset_session');
    const isValidToken = verifyResetToken(cleanId, resetToken, resetCookie, {
      expectedPurpose: 'recovery',
      portal: portalRaw,
    });
    if (!isValidToken) {
      return NextResponse.json(
        { error: 'Invalid or expired password recovery session. Please request a new OTP.' },
        { status: 401 }
      );
    }

    // Consume recovery OTP immediately
    clearOtp(cleanId, 'recovery', portalRaw);

    // Update ONLY the existing user's password; never create accounts or alter roles/dealer status/shop/products/enquiries
    const updateResult = mutateServerDb((state) => {
      if (portalRaw === 'customer') {
        const idx = state.customers.findIndex((c) => c.email.toLowerCase() === cleanId);
        if (idx === -1) {
          return { found: false as const };
        }
        state.customers[idx] = {
          ...state.customers[idx],
          password: newPassword,
          updated_at: new Date().toISOString(),
        };
        return { found: true as const };
      }

      const matchedDealer = state.dealers.find((d) => d.email.toLowerCase() === cleanId);
      if (!matchedDealer) {
        return { found: false as const };
      }
      const existingCred = state.dealerCredentials[cleanId];
      state.dealerCredentials[cleanId] = {
        dealerId: matchedDealer.id,
        email: cleanId,
        password: newPassword,
        status: existingCred?.status || matchedDealer.status,
      };
      return { found: true as const };
    });

    if (!updateResult.found) {
      return NextResponse.json(
        { error: 'Unable to complete password reset. Please verify your details and try again.' },
        { status: 400 }
      );
    }

    const response = NextResponse.json({
      success: true,
      message: 'Password updated successfully! Please sign in with your new password.',
    });
    response.cookies.set('dc_otp_session', '', { path: '/', maxAge: 0 });
    response.cookies.set('dc_reset_session', '', { path: '/', maxAge: 0 });
    return response;
  } catch {
    return NextResponse.json(
      { error: 'Failed to update password.' },
      { status: 500 }
    );
  }
}
