import { NextResponse } from 'next/server';
import { dispatchOtpCode, inspectSmtpEnvStatus } from '@/lib/mail-otp';
import {
  checkDbOtpRateLimit,
  createOtpSessionToken,
  generateNumericOtp,
  getOtpExpiryMinutes,
  getOtpResendCooldownSeconds,
  issuePasswordResetOtp,
  recordDbOtpRateLimit,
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
const GENERIC_RECOVERY_MESSAGE =
  'If an account is registered for this portal with this email address, a 6-digit verification OTP has been sent.';

function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  const realIp = request.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  return 'unknown';
}

/**
 * POST /api/auth/send-otp
 * Generates a CSPRNG 6-digit Forgot Password OTP for Customer or Dealer accounts,
 * dispatches it via Nodemailer SMTP, and persists only its cryptographic hash in Postgres.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const identifierRaw =
      typeof body?.email === 'string'
        ? body.email
        : typeof body?.identifier === 'string'
          ? body.identifier
          : '';
    const cleanEmail = identifierRaw.trim().toLowerCase();
    const typeRaw = typeof body?.type === 'string' ? body.type.trim().toLowerCase() : 'recovery';
    const portalRaw = typeof body?.portal === 'string' ? body.portal.trim().toLowerCase() : '';

    if (typeRaw !== 'recovery') {
      return NextResponse.json(
        { error: 'OTP verification is only permitted for Forgot Password recovery.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (portalRaw !== 'customer' && portalRaw !== 'dealer') {
      return NextResponse.json(
        { error: 'Password recovery OTP is supported for Customer and Dealer portals only.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    const portal: RecoveryPortal = portalRaw;

    if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      return NextResponse.json(
        { error: 'Please enter a valid registered email address.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const supabaseAdmin = createSupabaseAdminClient();
    if (!supabaseAdmin) {
      console.error('[AUTH-OTP] /api/auth/send-otp aborted: SUPABASE_SERVICE_ROLE_KEY is missing.');
      return NextResponse.json(
        {
          error:
            'Password recovery requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.',
          code: 'SUPABASE_ADMIN_NOT_CONFIGURED',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const smtpStatus = inspectSmtpEnvStatus();
    if (!smtpStatus.configured) {
      const problemVars = Array.from(
        new Set([...smtpStatus.missingRequired, ...smtpStatus.invalidEnvVars])
      );
      console.error('[AUTH-OTP] /api/auth/send-otp aborted: incomplete SMTP configuration:', {
        configured: smtpStatus.configured,
        host: smtpStatus.host,
        port: smtpStatus.port,
        secure: smtpStatus.secure,
        userMasked: smtpStatus.userMasked,
        fromMasked: smtpStatus.fromMasked,
        envVarsUsed: smtpStatus.envVarsUsed,
        missingRequired: smtpStatus.missingRequired,
        invalidEnvVars: smtpStatus.invalidEnvVars,
        warnings: smtpStatus.warnings,
      });
      return NextResponse.json(
        {
          error: `Email OTP service is not configured. Missing or invalid server environment variables: ${problemVars.join(', ')}.`,
          code: 'SMTP_NOT_CONFIGURED',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const cooldownSec = getOtpResendCooldownSeconds();
    const expiryMinutes = getOtpExpiryMinutes();
    const emailRateKey = `recovery:${portal}:${cleanEmail}`;

    // Enforce per-email resend cooldown and 15-minute sliding window in DB
    const idRate = await checkDbOtpRateLimit(supabaseAdmin, emailRateKey, {
      maxRequests: 5,
      windowMs: 15 * 60 * 1000,
      cooldownMs: cooldownSec * 1000,
    });
    if (!idRate.allowed) {
      return NextResponse.json(
        {
          error:
            idRate.reason ||
            `Please wait ${idRate.retryAfterSec || cooldownSec}s before requesting another OTP.`,
          retryAfterSeconds: idRate.retryAfterSec || cooldownSec,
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

    // Enforce IP rate limit in DB to mitigate automated enumeration / flooding
    const ip = getClientIp(request);
    if (ip && ip !== 'unknown') {
      const ipRate = await checkDbOtpRateLimit(supabaseAdmin, `recovery-ip:${ip}`, {
        maxRequests: 25,
        windowMs: 15 * 60 * 1000,
        cooldownMs: 0,
        recordOnAllow: true,
      });
      if (!ipRate.allowed) {
        return NextResponse.json(
          {
            error: 'Too many OTP requests from this network. Please wait and try again.',
            retryAfterSeconds: ipRate.retryAfterSec || cooldownSec,
          },
          {
            status: 429,
            headers: {
              ...NO_STORE_HEADERS,
              'Retry-After': String(ipRate.retryAfterSec || cooldownSec),
            },
          }
        );
      }
    }

    // Verify account & portal role directly against database role system
    const account = await resolvePortalRecoveryAccount({
      email: cleanEmail,
      requestedPortal: portal,
    });

    if (!account.configured) {
      return NextResponse.json(
        {
          error:
            account.error ||
            'Password recovery requires SUPABASE_SERVICE_ROLE_KEY to be configured on the server.',
          code: 'SUPABASE_ADMIN_NOT_CONFIGURED',
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    if (!account.eligible) {
      if (account.reason === 'db_error') {
        return NextResponse.json(
          { error: account.error || 'Unable to verify account right now. Please try again.' },
          { status: 500, headers: NO_STORE_HEADERS }
        );
      }

      // Record cooldown tick even for non-existent/wrong-portal accounts to prevent timing/rate-limit oracle
      await recordDbOtpRateLimit(supabaseAdmin, emailRateKey);

      return NextResponse.json(
        {
          success: true,
          message: GENERIC_RECOVERY_MESSAGE,
          type: 'recovery',
          portal,
          cooldownSeconds: cooldownSec,
          expiresInMinutes: expiryMinutes,
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const otp = generateNumericOtp();
    const dispatchResult = await dispatchOtpCode({
      identifier: cleanEmail,
      otp,
      purpose: 'recovery',
      portal,
    });

    if (!dispatchResult.ok) {
      return NextResponse.json(
        {
          error:
            dispatchResult.error ||
            'Unable to send OTP verification email via SMTP. Please check server SMTP configuration.',
          code: dispatchResult.code || 'OTP_DELIVERY_FAILED',
        },
        { status: dispatchResult.status || 502, headers: NO_STORE_HEADERS }
      );
    }

    // Persist ONLY hashed OTP in DB (revoking prior OTPs) and record cooldown timestamp
    const issued = await issuePasswordResetOtp(supabaseAdmin, {
      email: account.email,
      userId: account.userId,
      authUserId: account.authUserId,
      portal,
      otp,
    });
    await recordDbOtpRateLimit(supabaseAdmin, emailRateKey);

    const sessionToken = createOtpSessionToken(issued);
    const response = NextResponse.json(
      {
        success: true,
        message: GENERIC_RECOVERY_MESSAGE,
        type: 'recovery',
        portal,
        cooldownSeconds: cooldownSec,
        expiresInMinutes: expiryMinutes,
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
    const code = (err as { code?: string })?.code || 'SEND_OTP_EXCEPTION';
    const message = err instanceof Error ? err.message : 'Unable to process OTP request.';
    console.error('[AUTH-OTP] Unexpected /api/auth/send-otp failure:', { code, message });
    return NextResponse.json(
      { error: 'Unable to send OTP verification code.' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
