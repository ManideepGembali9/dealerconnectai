import { NextResponse } from 'next/server';
import {
  verifyOtp,
  extractCookieValue,
  createResetSessionToken,
} from '@/lib/otp-store';
import { checkTwilioVerifyCode } from '@/lib/mail-otp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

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
        { status: 400 }
      );
    }

    // Must explicitly specify verification type ('recovery' or 'email_verification', never normal login type)
    if (typeRaw !== 'recovery' && typeRaw !== 'email_verification') {
      return NextResponse.json(
        { error: 'Invalid verification type. Specify "recovery" or "email_verification".' },
        { status: 400 }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'OTP verification is only available for Customer and Dealer accounts.' },
        { status: 400 }
      );
    }

    const cleanId = identifier.trim().toLowerCase();
    const cleanOtp = otp.trim();

    if (typeRaw === 'email_verification') {
      const twilioApproved = await checkTwilioVerifyCode(cleanId, cleanOtp);
      if (twilioApproved) {
        return NextResponse.json({
          success: true,
          message: 'Email verified successfully.',
          type: 'email_verification',
        });
      }
      const otpCookie = extractCookieValue(request.headers.get('cookie'), 'dc_otp_session');
      const result = verifyOtp(cleanId, cleanOtp, otpCookie, {
        expectedPurpose: 'email_verification',
        portal: portalRaw,
      });
      if (!result.valid) {
        return NextResponse.json(
          { error: result.error || 'Invalid or expired verification code.' },
          { status: 400 }
        );
      }
      return NextResponse.json({
        success: true,
        message: 'Email verified successfully.',
        type: 'email_verification',
      });
    }

    // 1. Optional Supabase Auth recovery OTP verification when Supabase env vars are configured
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (supabaseUrl && supabaseAnonKey) {
      try {
        const supaRes = await fetch(`${supabaseUrl}/auth/v1/verify`, {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'recovery',
            email: cleanId,
            token: cleanOtp,
          }),
        });
        if (supaRes.ok) {
          const supaTok = `tok-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
          const resetCookie = createResetSessionToken(cleanId, supaTok, {
            ttlMinutes: 15,
            purpose: 'recovery',
            portal: portalRaw,
          });
          const res = NextResponse.json({
            success: true,
            message: 'Recovery OTP verified successfully.',
            resetToken: supaTok,
            type: 'recovery',
          });
          res.cookies.set('dc_reset_session', resetCookie, {
            httpOnly: true,
            sameSite: 'lax',
            secure: process.env.NODE_ENV === 'production',
            path: '/',
            maxAge: 15 * 60,
          });
          return res;
        }
      } catch {
        // continue to local / Twilio Verify verification
      }
    }

    // 2. Twilio Verify Email check when configured
    const twilioApproved = await checkTwilioVerifyCode(cleanId, cleanOtp);
    if (twilioApproved) {
      const twTok = `tok-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const resetCookie = createResetSessionToken(cleanId, twTok, {
        ttlMinutes: 15,
        purpose: 'recovery',
        portal: portalRaw,
      });
      const res = NextResponse.json({
        success: true,
        message: 'Recovery OTP verified successfully via Twilio Verify.',
        resetToken: twTok,
        type: 'recovery',
      });
      res.cookies.set('dc_reset_session', resetCookie, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: 15 * 60,
      });
      return res;
    }

    // 3. Purpose-scoped Nodemailer + HMAC / server store verification (rejects non-recovery OTPs)
    const otpCookie = extractCookieValue(request.headers.get('cookie'), 'dc_otp_session');
    const result = verifyOtp(cleanId, cleanOtp, otpCookie, {
      expectedPurpose: 'recovery',
      portal: portalRaw,
    });
    if (!result.valid || !result.resetToken) {
      return NextResponse.json(
        { error: result.error || 'Invalid or expired verification code.' },
        { status: 400 }
      );
    }

    const resetCookie = createResetSessionToken(cleanId, result.resetToken, {
      ttlMinutes: 15,
      purpose: 'recovery',
      portal: portalRaw,
    });
    const response = NextResponse.json({
      success: true,
      message: 'Verification code confirmed. Enter your new password.',
      resetToken: result.resetToken,
      type: 'recovery',
    });
    response.cookies.set('dc_reset_session', resetCookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 15 * 60,
    });
    return response;
  } catch {
    return NextResponse.json(
      { error: 'Failed to verify OTP code.' },
      { status: 500 }
    );
  }
}
