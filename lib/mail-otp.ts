import nodemailer from 'nodemailer';
import { getOtpExpiryMinutes, type OtpPurpose, type RecoveryPortal } from './otp-store';

export type SmtpEnvStatus = {
  configured: boolean;
  missingRequired: string[];
  missingOptional: string[];
  invalidEnvVars: string[];
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER_PATTERN =
  /^(your-|replace-with-|example@|<.+>|changeme|dummy|placeholder)/i;

function readCleanEnv(rawValue: string | undefined): string {
  if (!rawValue) return '';
  let val = rawValue.trim();
  for (let i = 0; i < 2; i++) {
    val = val.replace(/(?:\\r|\\n)+$/g, '').trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    }
  }
  return val;
}

function isPlaceholderValue(val: string): boolean {
  if (!val) return false;
  return (
    PLACEHOLDER_PATTERN.test(val) ||
    /your-gmail-address@gmail\.com|your-gmail-app-password|your-smtp-/i.test(val)
  );
}

function isGmailHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return lower === 'smtp.gmail.com' || lower === 'smtp.googlemail.com';
}

function parseFromHeader(
  rawFrom: string,
  fallbackEmail: string
): { name: string; address: string; usedFallback: boolean } {
  const cleaned = readCleanEnv(rawFrom);
  if (!cleaned || isPlaceholderValue(cleaned)) {
    return {
      name: 'DealerConnect AI',
      address: fallbackEmail || 'dealerconnectaii@gmail.com',
      usedFallback: Boolean(cleaned),
    };
  }

  const angleMatch = cleaned.match(/^(.*?)<\s*([^<>\s]+)\s*>$/);
  if (angleMatch) {
    const rawName = readCleanEnv(angleMatch[1]);
    const addr = readCleanEnv(angleMatch[2]).toLowerCase();
    if (EMAIL_PATTERN.test(addr) && !isPlaceholderValue(addr)) {
      return {
        name: rawName || 'DealerConnect AI',
        address: addr,
        usedFallback: false,
      };
    }
    return {
      name: rawName || 'DealerConnect AI',
      address: fallbackEmail || 'dealerconnectaii@gmail.com',
      usedFallback: true,
    };
  }

  if (EMAIL_PATTERN.test(cleaned)) {
    return {
      name: 'DealerConnect AI',
      address: cleaned.toLowerCase(),
      usedFallback: false,
    };
  }

  // Treated as display-name-only value safely paired with authenticated sender email
  return {
    name: cleaned,
    address: fallbackEmail || 'dealerconnectaii@gmail.com',
    usedFallback: false,
  };
}

export function getAllowedAdminEmails(): string[] {
  const envValues = [
    readCleanEnv(process.env.ADMIN_GMAIL),
    readCleanEnv(process.env.ADMIN_EMAIL),
    readCleanEnv(process.env.ADMIN_EMAILS),
  ]
    .join(',')
    .split(',')
    .map((e) => readCleanEnv(e).toLowerCase())
    .filter((e) => EMAIL_PATTERN.test(e));

  return Array.from(new Set(envValues));
}

export function maskDestination(identifier: string): string {
  const cleanId = identifier.trim().toLowerCase();
  if (cleanId.includes('@')) {
    const [user, domain] = cleanId.split('@');
    const prefix = user.length > 2 ? `${user.slice(0, 2)}***` : `${user.slice(0, 1)}***`;
    return `${prefix}@${domain}`;
  }
  return cleanId ? `${cleanId.slice(0, 2)}***` : '';
}

function sanitizeSmtpText(
  rawText: unknown,
  secretsToRedact: string[] = []
): string {
  if (typeof rawText !== 'string' || !rawText.trim()) return '';
  let text = rawText.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const secret of secretsToRedact) {
    const trimmed = secret.trim();
    if (trimmed.length >= 3) {
      text = text.split(trimmed).join('[redacted]');
    }
  }
  // Redact any inline emails, base64 AUTH payloads, or password echoes
  text = text.replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    '[redacted-email]'
  );
  text = text.replace(/(AUTH\s+(?:PLAIN|LOGIN)\s+)\S+/gi, '$1[redacted]');
  return text.slice(0, 500);
}

/**
 * Inspects SMTP environment variables safely.
 * Returns only variable names (missing/invalid) — NEVER values or secrets.
 */
export function inspectSmtpEnvStatus(): SmtpEnvStatus {
  const rawUser = readCleanEnv(process.env.GMAIL_USER || process.env.SMTP_USER);
  const rawPass = readCleanEnv(process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS);
  const rawHost = readCleanEnv(process.env.SMTP_HOST);
  const rawPort = readCleanEnv(process.env.SMTP_PORT);
  const rawSecure = readCleanEnv(process.env.SMTP_SECURE);
  const rawFrom = readCleanEnv(process.env.EMAIL_FROM || process.env.SMTP_FROM);

  const missingRequired: string[] = [];
  const missingOptional: string[] = [];
  const invalidEnvVars: string[] = [];

  if (!rawUser || isPlaceholderValue(rawUser)) {
    missingRequired.push('GMAIL_USER');
  } else if (!EMAIL_PATTERN.test(rawUser)) {
    invalidEnvVars.push('GMAIL_USER');
  }

  const normalizedPass = rawPass.replace(/\s+/g, '');
  if (!normalizedPass || isPlaceholderValue(rawPass)) {
    missingRequired.push('GMAIL_APP_PASSWORD');
  }

  if (!rawHost || isPlaceholderValue(rawHost)) {
    missingOptional.push('SMTP_HOST');
  }

  if (!rawPort) {
    missingOptional.push('SMTP_PORT');
  } else {
    const parsedPort = Number.parseInt(rawPort, 10);
    if (!Number.isFinite(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
      invalidEnvVars.push('SMTP_PORT');
    }
  }

  if (!rawSecure) {
    missingOptional.push('SMTP_SECURE');
  } else if (!['true', 'false', '1', '0'].includes(rawSecure.toLowerCase())) {
    invalidEnvVars.push('SMTP_SECURE');
  }

  if (!rawFrom || isPlaceholderValue(rawFrom)) {
    missingOptional.push('EMAIL_FROM');
  }

  return {
    configured:
      missingRequired.length === 0 && !invalidEnvVars.includes('GMAIL_USER'),
    missingRequired,
    missingOptional,
    invalidEnvVars,
  };
}

export function getMissingSmtpEnvVars(): string[] {
  return inspectSmtpEnvStatus().missingRequired;
}

function getSmtpConfig() {
  const user = readCleanEnv(process.env.GMAIL_USER || process.env.SMTP_USER);
  const passRaw = readCleanEnv(process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS);
  const pass = passRaw.replace(/\s+/g, '');

  const hostEnv = readCleanEnv(process.env.SMTP_HOST);
  const host =
    hostEnv && !isPlaceholderValue(hostEnv) ? hostEnv : 'smtp.gmail.com';

  const portStr = readCleanEnv(process.env.SMTP_PORT);
  const parsedPort = portStr ? Number.parseInt(portStr, 10) : 465;
  let port =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 465;

  const secureEnv = readCleanEnv(process.env.SMTP_SECURE).toLowerCase();
  const explicitSecure =
    secureEnv === 'true' || secureEnv === '1'
      ? true
      : secureEnv === 'false' || secureEnv === '0'
        ? false
        : null;

  let secure = explicitSecure !== null ? explicitSecure : port === 465;
  let normalizedConfigReason: string | null = null;

  // Enforce canonical TLS configuration for Gmail SMTP (smtp.gmail.com:465, secure: true)
  // and prevent impossible port/secure pairings (465 + secure=false or 587 + secure=true).
  if (isGmailHost(host)) {
    if (port === 465 && !secure) {
      secure = true;
      normalizedConfigReason =
        'Gmail port 465 requires SSL/TLS; normalized secure=true.';
    } else if (port === 587 && secure) {
      port = 465;
      secure = true;
      normalizedConfigReason =
        'SMTP_PORT=587 conflicts with SMTP_SECURE=true; switched Gmail SMTP to port 465 (secure=true).';
    } else if (port !== 465 && port !== 587) {
      port = 465;
      secure = true;
      normalizedConfigReason =
        'Non-standard Gmail SMTP port provided; normalized to port 465 (secure=true).';
    }
  } else {
    if (port === 465 && !secure) {
      secure = true;
      normalizedConfigReason = 'Port 465 requires SSL/TLS; normalized secure=true.';
    } else if (port === 587 && secure) {
      secure = false;
      normalizedConfigReason =
        'Port 587 uses STARTTLS rather than direct TLS; normalized secure=false.';
    }
  }

  const from = parseFromHeader(
    process.env.EMAIL_FROM || process.env.SMTP_FROM || '',
    user
  );

  return {
    user,
    passRaw,
    pass,
    host,
    port,
    secure,
    requireTLS: !secure && port === 587,
    from,
    normalizedConfigReason,
  };
}

export function isSmtpConfigured(): boolean {
  return inspectSmtpEnvStatus().configured;
}

function buildSmtpFailureHint(
  code: string,
  responseCode: number | null,
  isGmail: boolean,
  looksLikeGmailAppPassword: boolean
): string {
  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
    if (isGmail && !looksLikeGmailAppPassword) {
      return 'GMAIL_APP_PASSWORD does not match Google 16-letter App Password format ([a-z]{16}); generate an App Password in Google Account Security (with 2-Step Verification enabled) rather than using a regular Gmail password.';
    }
    return 'Gmail/SMTP rejected login credentials (535/534). Verify GMAIL_USER and generate a fresh 16-letter Google App Password, update Vercel Environment Variables, and redeploy.';
  }
  if (code === 'ESOCKET' || code === 'ETLS' || code === 'EPROTO') {
    return 'TLS/Socket handshake failed. Verify SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, and SMTP_SECURE=true.';
  }
  if (code === 'ETIMEDOUT' || code === 'EDNS' || code === 'ECONNREFUSED') {
    return 'Network/DNS/connection failure reaching SMTP server from runtime environment.';
  }
  if (code === 'EENVELOPE' || responseCode === 550 || responseCode === 553) {
    return 'SMTP envelope/address rejected. Verify EMAIL_FROM matches or is authorized for GMAIL_USER.';
  }
  return 'Inspect SMTP error code and responseCode above.';
}

/**
 * Dispatches an OTP verification email using Nodemailer + Gmail SMTP.
 * Never logs passwords, App Passwords, OTPs, or raw email contents, and never fakes delivery on error.
 */
export async function dispatchOtpCode(params: {
  identifier: string;
  otp: string;
  purpose?: OtpPurpose;
  portal: RecoveryPortal;
}): Promise<{ ok: boolean; deliveredVia: string; error?: string }> {
  const purpose: OtpPurpose = params.purpose || 'recovery';
  const cleanId = params.identifier.trim().toLowerCase();
  const envStatus = inspectSmtpEnvStatus();
  const {
    user,
    passRaw,
    pass,
    host,
    port,
    secure,
    requireTLS,
    from,
    normalizedConfigReason,
  } = getSmtpConfig();

  if (!envStatus.configured) {
    console.error('[AUTH-OTP] SMTP configuration invalid or incomplete:', {
      portal: params.portal,
      purpose,
      missingRequiredEnvVars: envStatus.missingRequired,
      invalidEnvVars: envStatus.invalidEnvVars,
      missingOptionalEnvVars: envStatus.missingOptional,
    });
    const missingNames = [...envStatus.missingRequired, ...envStatus.invalidEnvVars];
    return {
      ok: false,
      deliveredVia: 'SMTP Unconfigured',
      error: `Email OTP service is not configured. Verify required server environment variables: ${missingNames.join(', ')}.`,
    };
  }

  if (normalizedConfigReason) {
    console.warn('[AUTH-OTP] SMTP config normalized:', {
      reason: normalizedConfigReason,
      host,
      port,
      secure,
    });
  }

  if (from.usedFallback) {
    console.warn('[AUTH-OTP] EMAIL_FROM invalid or placeholder; using GMAIL_USER sender address.');
  }

  const portalLabel = params.portal === 'dealer' ? 'Dealer' : 'Customer';
  const expiryMinutes = getOtpExpiryMinutes();

  const subject = 'DealerConnect AI — Password Reset OTP Verification';
  const intro =
    'You requested to reset your DealerConnect AI password. Enter the 6-digit verification code below to verify your identity:';
  const expiryNote = `This 6-digit verification code expires in ${expiryMinutes} minutes and can only be used once. If you did not request a password reset, you can safely ignore this email.`;

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      ...(requireTLS ? { requireTLS: true } : {}),
      auth: {
        user,
        pass,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      tls: {
        servername: host,
        minVersion: 'TLSv1.2',
      },
    });

    const info = await transporter.sendMail({
      from: {
        name: from.name,
        address: from.address,
      },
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

    const acceptedCount = Array.isArray(info?.accepted) ? info.accepted.length : 0;
    const rejectedCount = Array.isArray(info?.rejected) ? info.rejected.length : 0;

    if (acceptedCount === 0 || rejectedCount > 0) {
      console.error('[AUTH-OTP] SMTP server rejected recipient:', {
        portal: params.portal,
        purpose,
        host,
        port,
        secure,
        acceptedCount,
        rejectedCount,
        recipient: maskDestination(cleanId),
        smtpResponse: sanitizeSmtpText(info?.response, [pass, passRaw, params.otp, user, cleanId]),
      });
      return {
        ok: false,
        deliveredVia: 'SMTP Rejected',
        error: 'Unable to send verification email. Please verify SMTP settings or try again later.',
      };
    }

    return { ok: true, deliveredVia: 'Nodemailer Gmail SMTP' };
  } catch (err: unknown) {
    const smtpErr = err as {
      code?: unknown;
      responseCode?: unknown;
      command?: unknown;
      response?: unknown;
      errno?: unknown;
      syscall?: unknown;
      timeoutType?: unknown;
      message?: unknown;
    };
    const code = typeof smtpErr?.code === 'string' ? smtpErr.code : 'UNKNOWN';
    const responseCode =
      typeof smtpErr?.responseCode === 'number' ? smtpErr.responseCode : null;
    const command = typeof smtpErr?.command === 'string' ? smtpErr.command : null;
    const errno =
      typeof smtpErr?.errno === 'string' || typeof smtpErr?.errno === 'number'
        ? smtpErr.errno
        : null;
    const syscall = typeof smtpErr?.syscall === 'string' ? smtpErr.syscall : null;
    const timeoutType =
      typeof smtpErr?.timeoutType === 'string' ? smtpErr.timeoutType : null;

    const secretsToRedact = [pass, passRaw, params.otp, user, cleanId];
    const safeMessage = sanitizeSmtpText(
      err instanceof Error ? err.message : String(smtpErr?.message ?? 'SMTP delivery failed'),
      secretsToRedact
    );
    const safeResponse = sanitizeSmtpText(smtpErr?.response, secretsToRedact);
    const gmailAppPwFormatValid = /^[a-z]{16}$/i.test(pass);
    const hint = buildSmtpFailureHint(
      code,
      responseCode,
      isGmailHost(host),
      gmailAppPwFormatValid
    );

    console.error(
      `[AUTH-OTP] Nodemailer SMTP error code=${code} responseCode=${responseCode ?? 'none'} command=${command ?? 'none'} host=${host} port=${port} secure=${secure} portal=${params.portal} purpose=${purpose} msg=${safeMessage}`,
      {
        code,
        responseCode,
        command,
        errno,
        syscall,
        timeoutType,
        host,
        port,
        secure,
        portal: params.portal,
        purpose,
        recipient: maskDestination(cleanId),
        sender: maskDestination(from.address),
        appPasswordLooks16Letters: gmailAppPwFormatValid,
        missingOptionalEnvVars: envStatus.missingOptional,
        invalidEnvVars: envStatus.invalidEnvVars,
        smtpResponse: safeResponse || undefined,
        hint,
      }
    );

    const combinedDiagnosis = `${safeResponse || ''} ${hint || ''}`;
    let publicError = 'Unable to send verification email. Please verify SMTP settings or try again later.';
    if (/535|Username and Password not accepted|Invalid login|BadCredentials|EAUTH|App Password/i.test(combinedDiagnosis)) {
      publicError =
        'Gmail SMTP authentication failed (535). Please verify GMAIL_USER and set a valid 16-character Google App Password in GMAIL_APP_PASSWORD.';
    } else if (/ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|ESOCKET|EHOSTUNREACH/i.test(combinedDiagnosis)) {
      publicError =
        'Unable to connect to Gmail SMTP server (smtp.gmail.com:465). Please check SMTP host, port, and secure settings.';
    }

    return {
      ok: false,
      deliveredVia: 'SMTP Error',
      error: publicError,
    };
  }
}
