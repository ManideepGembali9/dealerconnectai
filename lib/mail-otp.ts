import nodemailer from 'nodemailer';
import { getOtpExpiryMinutes, type OtpPurpose } from './otp-store';

const DEFAULT_ADMIN_EMAILS = [
  'admin@dealerconnect.ai',
  'admin@demo.in',
  'admin@dealerconnectai.com',
];

export function getAllowedAdminEmails(): string[] {
  const envValues = [
    process.env.ADMIN_GMAIL || '',
    process.env.ADMIN_EMAIL || '',
    process.env.ADMIN_EMAILS || '',
  ]
    .join(',')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));

  return Array.from(new Set([...DEFAULT_ADMIN_EMAILS, ...envValues]));
}

export function maskDestination(identifier: string): string {
  const cleanId = identifier.trim().toLowerCase();
  if (cleanId.includes('@')) {
    const [user, domain] = cleanId.split('@');
    const prefix = user.length > 2 ? `${user.slice(0, 2)}***` : `${user.slice(0, 1)}***`;
    return `${prefix}@${domain}`;
  }
  return cleanId;
}

function getSmtpConfig() {
  const user = (process.env.GMAIL_USER || process.env.SMTP_USER || '').trim();
  const passRaw = (process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS || '').trim();
  const pass = passRaw.replace(/\s+/g, '');
  const host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  const port = Number.parseInt(process.env.SMTP_PORT || '465', 10) || 465;
  const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureEnv ? secureEnv === 'true' : port === 465;

  let from = (process.env.EMAIL_FROM || process.env.SMTP_FROM || '').trim();
  if (
    (from.startsWith('"') && from.endsWith('"')) ||
    (from.startsWith("'") && from.endsWith("'"))
  ) {
    from = from.slice(1, -1).trim();
  }
  if (!from) {
    from = user ? `DealerConnect AI <${user}>` : 'DealerConnect AI <dealerconnectaii@gmail.com>';
  } else if (!from.includes('<') && user) {
    from = `DealerConnect AI <${from}>`;
  }

  return { user, pass, host, port, secure, from };
}

export function isSmtpConfigured(): boolean {
  const { user, pass, host } = getSmtpConfig();
  return Boolean(user && pass && host);
}

/**
 * Dispatches an OTP verification email using Nodemailer + Gmail SMTP.
 * Never logs OTPs, never stores OTPs in local plaintext files, and never fakes delivery on error.
 */
export async function dispatchOtpCode(params: {
  identifier: string;
  otp: string;
  purpose: OtpPurpose;
  portal: 'customer' | 'dealer' | 'admin';
}): Promise<{ ok: boolean; deliveredVia: string; error?: string }> {
  const cleanId = params.identifier.trim().toLowerCase();
  const { user, pass, host, port, secure, from } = getSmtpConfig();

  if (!user || !pass || !host) {
    return {
      ok: false,
      deliveredVia: 'SMTP Unconfigured',
      error:
        'Email OTP service is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD on the server.',
    };
  }

  const portalLabel =
    params.portal === 'admin'
      ? 'Administrator'
      : params.portal === 'dealer'
        ? 'Dealer'
        : 'Customer';

  const isAdminLogin = params.purpose === 'admin_login';
  const expiryMinutes = getOtpExpiryMinutes();

  const subject = isAdminLogin
    ? 'DealerConnect AI — Admin Sign-In Verification Code'
    : 'DealerConnect AI — Password Reset OTP Verification';

  const intro = isAdminLogin
    ? 'Use the 6-digit Admin verification code below to complete your sign-in to the Admin Control Center:'
    : 'You requested to reset your DealerConnect AI password. Enter the 6-digit verification code below to verify your identity:';

  const expiryNote = isAdminLogin
    ? 'This Admin verification code remains valid until verified or replaced by a newly requested code. Never share this code with anyone.'
    : `This 6-digit verification code expires in ${expiryMinutes} minutes and can only be used once. If you did not request a password reset, you can safely ignore this email.`;

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: {
        user,
        pass,
      },
    });

    await transporter.sendMail({
      from,
      to: cleanId,
      subject,
      text: `${intro}\n\nYour 6-digit OTP: ${params.otp}\n\n${expiryNote}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e4e4e7; border-radius: 16px; background-color: #ffffff;">
          <div style="text-align: center; margin-bottom: 20px;">
            <h2 style="color: #000000; margin: 0; font-size: 22px;">DealerConnect AI</h2>
            <p style="color: #52525b; font-size: 13px; margin-top: 4px;">${portalLabel} Security Verification</p>
          </div>
          <p style="color: #18181b; font-size: 14px; line-height: 1.5;">Hello ${portalLabel},</p>
          <p style="color: #18181b; font-size: 14px; line-height: 1.5;">${intro}</p>
          <div style="text-align: center; margin: 28px 0;">
            <span style="display: inline-block; font-size: 32px; font-weight: 800; letter-spacing: 6px; padding: 14px 28px; background-color: #f4f4f5; color: #000000; border: 1px dashed #27272a; border-radius: 12px; font-family: monospace;">
              ${params.otp}
            </span>
          </div>
          <p style="color: #52525b; font-size: 12px; line-height: 1.5;">${expiryNote}</p>
        </div>
      `,
    });

    return { ok: true, deliveredVia: 'Nodemailer Gmail SMTP' };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'SMTP delivery failed';
    console.error('[AUTH-OTP] Failed to send email via Nodemailer SMTP:', msg);
    return {
      ok: false,
      deliveredVia: 'SMTP Error',
      error: 'Unable to send verification email. Please verify SMTP settings or try again later.',
    };
  }
}
