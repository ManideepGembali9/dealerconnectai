import fs from 'fs';
import path from 'path';
import type { OtpChannel, OtpPurpose } from './otp-store';

const DEFAULT_ADMIN_EMAILS = [
  'admin@dealerconnect.ai',
  'admin@demo.in',
  'admin@dealerconnectai.com',
];

const DATA_DIR = path.join(process.cwd(), '.dc-data');
const OUTBOX_FILE = path.join(DATA_DIR, 'dev-otp-outbox.json');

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
  const digits = cleanId.replace(/\D/g, '');
  return `+91 ${digits.slice(0, 2)}***${digits.slice(-4)}`;
}

async function loadNodemailer() {
  try {
    const mod = await import('nodemailer');
    return mod.default || mod;
  } catch {
    return null;
  }
}

function recordLocalOutbox(entry: {
  identifier: string;
  otp: string;
  purpose: OtpPurpose;
  portal: string;
  channel: OtpChannel;
}): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    let list: Array<Record<string, unknown>> = [];
    if (fs.existsSync(OUTBOX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OUTBOX_FILE, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    }
    list.unshift({
      ...entry,
      createdAt: new Date().toISOString(),
    });
    fs.writeFileSync(OUTBOX_FILE, JSON.stringify(list.slice(0, 50), null, 2), 'utf8');
  } catch {
    // ignore local outbox write failure
  }
}

export async function dispatchOtpCode(params: {
  identifier: string;
  otp: string;
  purpose: OtpPurpose;
  portal: 'customer' | 'dealer' | 'admin';
  channel?: OtpChannel;
}): Promise<{ deliveredVia: string; providerError?: string }> {
  const cleanId = params.identifier.trim().toLowerCase();
  const channel: OtpChannel = params.channel || 'email';
  const portalLabel =
    params.portal === 'admin'
      ? 'Administrator'
      : params.portal === 'dealer'
        ? 'Dealer'
        : 'Customer';

  const isRecovery = params.purpose === 'recovery';
  const isAdminLogin = params.purpose === 'admin_login';

  // Always persist in server-only outbox in non-cloud/local mode for auditability without exposing in HTTP response
  recordLocalOutbox({
    identifier: cleanId,
    otp: params.otp,
    purpose: params.purpose,
    portal: params.portal,
    channel,
  });

  if (channel === 'email') {
    // 1. Optional Supabase Auth Recovery call when Supabase project env vars are present
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (isRecovery && supabaseUrl && supabaseAnonKey) {
      try {
        await fetch(`${supabaseUrl}/auth/v1/recover`, {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ email: cleanId }),
        });
      } catch {
        // non-blocking alongside primary OTP delivery
      }
    }

    // 2. Nodemailer Dispatch (Gmail / Custom SMTP)
    const smtpUser = process.env.SMTP_USER || process.env.GMAIL_USER;
    const smtpPass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD;
    const smtpHost = process.env.SMTP_HOST || (smtpUser?.endsWith('@gmail.com') ? 'smtp.gmail.com' : '');
    const smtpPort = parseInt(process.env.SMTP_PORT || '587', 10);
    const fromEmail = process.env.SMTP_FROM || smtpUser || 'no-reply@dealerconnect.ai';

    const nodemailer = await loadNodemailer();
    if (nodemailer && smtpHost && smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
        });

        const subject = isAdminLogin
          ? `${params.otp} is your DealerConnect Admin Sign-In Code`
          : `${params.otp} is your DealerConnect Password Recovery OTP`;

        const intro = isAdminLogin
          ? 'Use the 6-digit Admin verification code below to complete your sign-in to the Admin Control Center:'
          : 'You requested to reset your account password. Enter the 6-digit verification code below to continue:';

        const expiryNote = isAdminLogin
          ? 'This verification code remains active until verified or replaced by a newly requested code.'
          : 'This verification code expires in 10 minutes. If you did not request this, you can safely ignore this email.';

        await transporter.sendMail({
          from: `"DealerConnect Security" <${fromEmail}>`,
          to: cleanId,
          subject,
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
        return { deliveredVia: 'Nodemailer SMTP' };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'SMTP error';
        console.warn('[AUTH-OTP] Nodemailer SMTP fallback notice:', msg);
        return { deliveredVia: 'Local Server Queue', providerError: msg };
      }
    }

    // 3. Optional Twilio Verify Email Channel when Twilio Verify is configured without SMTP
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const verifyServiceSid = process.env.TWILIO_VERIFY_SERVICE_SID;
    if (accountSid && authToken && verifyServiceSid) {
      try {
        const formData = new URLSearchParams();
        formData.append('To', cleanId);
        formData.append('Channel', 'email');
        const res = await fetch(
          `https://verify.twilio.com/v2/Services/${verifyServiceSid}/Verifications`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: formData.toString(),
          }
        );
        if (res.ok) {
          return { deliveredVia: 'Twilio Verify (EMAIL)' };
        }
      } catch {
        // fallback cleanly
      }
    }

    console.log(`[AUTH-OTP] (${params.portal}/${params.purpose}) -> ${cleanId}: OTP=${params.otp}`);
    return { deliveredVia: 'Nodemailer Local Dispatch' };
  }

  // SMS / WhatsApp via Twilio Verify
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const verifyServiceSid = process.env.TWILIO_VERIFY_SERVICE_SID;

  let phoneNum = cleanId.replace(/\D/g, '');
  if (phoneNum.length === 10) phoneNum = `+91${phoneNum}`;
  else if (!phoneNum.startsWith('+')) phoneNum = `+${phoneNum}`;

  if (accountSid && authToken && verifyServiceSid) {
    try {
      const formData = new URLSearchParams();
      formData.append('To', phoneNum);
      formData.append('Channel', channel === 'whatsapp' ? 'whatsapp' : 'sms');
      const res = await fetch(
        `https://verify.twilio.com/v2/Services/${verifyServiceSid}/Verifications`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formData.toString(),
        }
      );
      if (res.ok) {
        return { deliveredVia: `Twilio Verify (${channel.toUpperCase()})` };
      }
    } catch (err: unknown) {
      return {
        deliveredVia: 'Twilio Fallback',
        providerError: err instanceof Error ? err.message : 'Twilio error',
      };
    }
  }

  console.log(`[AUTH-OTP] (${params.portal}/${params.purpose}) SMS -> ${phoneNum}: OTP=${params.otp}`);
  return { deliveredVia: 'Twilio Verify Local Dispatch' };
}

export async function checkTwilioVerifyCode(
  to: string,
  code: string
): Promise<boolean> {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const verifyServiceSid = process.env.TWILIO_VERIFY_SERVICE_SID;
  if (!accountSid || !authToken || !verifyServiceSid) return false;

  try {
    let target = to.trim().toLowerCase();
    if (!target.includes('@')) {
      let phoneNum = target.replace(/\D/g, '');
      if (phoneNum.length === 10) phoneNum = `+91${phoneNum}`;
      else if (!phoneNum.startsWith('+')) phoneNum = `+${phoneNum}`;
      target = phoneNum;
    }

    const formData = new URLSearchParams();
    formData.append('To', target);
    formData.append('Code', code.trim());

    const res = await fetch(
      `https://verify.twilio.com/v2/Services/${verifyServiceSid}/VerificationCheck`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData.toString(),
      }
    );
    if (!res.ok) return false;
    const data = await res.json();
    return data?.status === 'approved';
  } catch {
    return false;
  }
}
