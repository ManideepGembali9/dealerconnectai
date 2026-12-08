import nodemailer from 'nodemailer';
import { getOtpExpiryMinutes, type OtpPurpose, type RecoveryPortal } from './otp-store';

export type SmtpEnvStatus = {
  configured: boolean;
  missingRequired: string[];
  missingOptional: string[];
  invalidEnvVars: string[];
};

export type SmtpDiagnosticResult = {
  ok: boolean;
  configured: boolean;
  hasGmailUser: boolean;
  hasGmailAppPassword: boolean;
  host: string;
  port: number;
  secure: boolean;
  tlsMode: 'SSL/TLS (465)' | 'STARTTLS (587)' | 'CUSTOM';
  maskedUser: string | null;
  maskedFrom: string | null;
  fromMatchesUser: boolean;
  appPasswordFormatValid: boolean;
  missingRequired: string[];
  missingOptional: string[];
  invalidEnvVars: string[];
  normalizedConfigReason?: string | null;
  errorCode?: string;
  responseCode?: number | null;
  safeSmtpResponse?: string;
  message: string;
  hint?: string;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER_PATTERN =
  /^(your-|replace-with-|example@|<.+>|changeme|dummy|placeholder)/i;

function readCleanEnv(rawValue: string | undefined): string {
  if (!rawValue) return '';
  let val = rawValue.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ').trim();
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

function readNormalizedAppPassword(rawValue: string | undefined): {
  raw: string;
  stripped: string;
} {
  const raw = readCleanEnv(rawValue);
  return {
    raw,
    stripped: raw.replace(/[\s\u200B-\u200D\uFEFF]+/g, ''),
  };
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
      address: fallbackEmail,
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
      address: fallbackEmail,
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
    address: fallbackEmail,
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
  if (typeof window !== 'undefined') {
    return {
      configured: false,
      missingRequired: ['SERVER_ONLY'],
      missingOptional: [],
      invalidEnvVars: [],
    };
  }
  const rawUser = readCleanEnv(process.env.GMAIL_USER);
  const { raw: rawPass, stripped: normalizedPass } = readNormalizedAppPassword(
    process.env.GMAIL_APP_PASSWORD
  );
  const rawHost = readCleanEnv(process.env.SMTP_HOST);
  const rawPort = readCleanEnv(process.env.SMTP_PORT);
  const rawSecure = readCleanEnv(process.env.SMTP_SECURE);
  const rawFrom = readCleanEnv(process.env.EMAIL_FROM);

  const missingRequired: string[] = [];
  const missingOptional: string[] = [];
  const invalidEnvVars: string[] = [];

  if (!rawUser || isPlaceholderValue(rawUser)) {
    missingRequired.push('GMAIL_USER');
  } else if (!EMAIL_PATTERN.test(rawUser)) {
    invalidEnvVars.push('GMAIL_USER');
  }

  if (!normalizedPass || isPlaceholderValue(rawPass)) {
    missingRequired.push('GMAIL_APP_PASSWORD');
  }

  if (!rawHost || isPlaceholderValue(rawHost)) {
    missingOptional.push('SMTP_HOST');
  } else if (!isGmailHost(rawHost)) {
    invalidEnvVars.push('SMTP_HOST');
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

type ResolvedSmtpConfig = {
  user: string;
  passRaw: string;
  pass: string;
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  tlsMode: 'SSL/TLS (465)' | 'STARTTLS (587)' | 'CUSTOM';
  from: { name: string; address: string; usedFallback: boolean };
  appPasswordFormatValid: boolean;
  normalizedConfigReason: string | null;
};

function getSmtpConfig(): ResolvedSmtpConfig {
  if (typeof window !== 'undefined') {
    throw new Error('Nodemailer SMTP configuration is strictly server-only.');
  }

  const user = readCleanEnv(process.env.GMAIL_USER).toLowerCase();
  const { raw: passRaw, stripped: pass } = readNormalizedAppPassword(
    process.env.GMAIL_APP_PASSWORD
  );

  const hostEnv = readCleanEnv(process.env.SMTP_HOST);
  let normalizedConfigReason: string | null = null;
  const host = 'smtp.gmail.com';
  if (hostEnv && !isPlaceholderValue(hostEnv) && !isGmailHost(hostEnv)) {
    normalizedConfigReason =
      'SMTP_HOST is restricted to Gmail SMTP; normalized host to smtp.gmail.com.';
  }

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

  // Enforce canonical Gmail TLS rules:
  // - Port 465 -> direct SSL/TLS (`secure: true`)
  // - Port 587 -> STARTTLS (`secure: false`, `requireTLS: true`)
  if (port === 465 && !secure) {
    secure = true;
    normalizedConfigReason =
      'Port 465 requires SSL/TLS; normalized secure=true.';
  } else if (port === 587) {
    if (secure) {
      normalizedConfigReason =
        'Port 587 uses STARTTLS rather than direct SSL/TLS; normalized secure=false with requireTLS=true.';
    }
    secure = false;
  } else if (port !== 465 && port !== 587) {
    port = 465;
    secure = true;
    normalizedConfigReason =
      'Non-standard Gmail SMTP port provided; normalized to port 465 (secure=true).';
  }

  const requireTLS = !secure && port === 587;
  const tlsMode: ResolvedSmtpConfig['tlsMode'] =
    port === 465 ? 'SSL/TLS (465)' : 'STARTTLS (587)';

  const from = parseFromHeader(readCleanEnv(process.env.EMAIL_FROM), user);

  return {
    user,
    passRaw,
    pass,
    host,
    port,
    secure,
    requireTLS,
    tlsMode,
    from,
    appPasswordFormatValid: /^[a-z]{16}$/i.test(pass),
    normalizedConfigReason,
  };
}

function createSmtpTransporter(config: ResolvedSmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.requireTLS ? { requireTLS: true } : {}),
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    tls: {
      servername: config.host,
      minVersion: 'TLSv1.2',
    },
  });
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
  if (responseCode === 534) {
    return 'Gmail returned 534-5.7.9 (Application-specific password required). Make sure 2-Step Verification is enabled on the exact GMAIL_USER Google account and generate an App Password while signed into that exact account (not another Google profile).';
  }
  if (code === 'EAUTH' || responseCode === 535) {
    if (isGmail && !looksLikeGmailAppPassword) {
      return 'GMAIL_APP_PASSWORD does not match Google 16-letter App Password format ([a-z]{16}); generate an App Password in Google Account Security (with 2-Step Verification enabled) rather than using a regular password or code with numbers.';
    }
    return 'Gmail rejected login credentials (535). Verify GMAIL_USER matches the exact Google account that generated the 16-letter App Password in GMAIL_APP_PASSWORD, update Vercel & .env.local, and redeploy.';
  }
  if (code === 'ESOCKET' || code === 'ETLS' || code === 'EPROTO') {
    return 'TLS/Socket handshake failed. Verify SMTP_HOST=smtp.gmail.com with either SMTP_PORT=465 + SMTP_SECURE=true or SMTP_PORT=587 + SMTP_SECURE=false (STARTTLS).';
  }
  if (code === 'ETIMEDOUT' || code === 'EDNS' || code === 'ECONNREFUSED') {
    return 'Network/DNS/connection failure reaching SMTP server from runtime environment.';
  }
  if (code === 'EENVELOPE' || responseCode === 550 || responseCode === 553) {
    return 'SMTP envelope/address rejected. Verify EMAIL_FROM matches or is authorized for GMAIL_USER.';
  }
  return 'Inspect SMTP error code and responseCode in server logs.';
}

type ClassifiedSmtpError = {
  code: string;
  responseCode: number | null;
  command: string | null;
  errno: string | number | null;
  syscall: string | null;
  timeoutType: string | null;
  safeMessage: string;
  safeResponse: string;
  hint: string;
  publicError: string;
};

function classifySmtpError(
  err: unknown,
  config: ResolvedSmtpConfig,
  extraSecrets: string[] = []
): ClassifiedSmtpError {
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

  const secretsToRedact = [
    config.pass,
    config.passRaw,
    config.user,
    ...extraSecrets,
  ];
  const safeMessage = sanitizeSmtpText(
    err instanceof Error ? err.message : String(smtpErr?.message ?? 'SMTP error'),
    secretsToRedact
  );
  const safeResponse = sanitizeSmtpText(smtpErr?.response, secretsToRedact);
  const hint = buildSmtpFailureHint(
    code,
    responseCode,
    isGmailHost(config.host),
    config.appPasswordFormatValid
  );

  const combinedDiagnosis = `${safeResponse || ''} ${hint || ''} ${safeMessage || ''}`;
  let publicError =
    'Unable to send verification email. Please verify SMTP settings or try again later.';
  if (
    responseCode === 534 ||
    /534|Application-specific password required|InvalidSecondFactor/i.test(combinedDiagnosis)
  ) {
    publicError =
      'Gmail SMTP authentication failed (534): Application-specific password required. Verify 2-Step Verification is ON for the exact GMAIL_USER account and generate its App Password while signed into that exact account.';
  } else if (
    code === 'EAUTH' ||
    responseCode === 535 ||
    /535|Username and Password not accepted|Invalid login|BadCredentials|EAUTH/i.test(
      combinedDiagnosis
    )
  ) {
    publicError =
      'Gmail SMTP authentication failed (535). Please verify GMAIL_USER and set a valid 16-character Google App Password in GMAIL_APP_PASSWORD.';
  } else if (
    ['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ESOCKET', 'EHOSTUNREACH'].includes(
      code
    ) ||
    /ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|ESOCKET|EHOSTUNREACH/i.test(
      combinedDiagnosis
    )
  ) {
    publicError = `Unable to connect to Gmail SMTP server (${config.host}:${config.port}). Please check SMTP host, port, and TLS settings.`;
  } else if (safeResponse || safeMessage) {
    const codeLabel = `${code}${responseCode ? ` / ${responseCode}` : ''}`;
    publicError = `SMTP error (${codeLabel}): ${safeResponse || safeMessage}`;
  }

  return {
    code,
    responseCode,
    command,
    errno,
    syscall,
    timeoutType,
    safeMessage,
    safeResponse,
    hint,
    publicError,
  };
}

/**
 * Verifies server SMTP configuration and tests connectivity/authentication via `transporter.verify()`.
 * Never exposes passwords, App Passwords, or unmasked email addresses.
 */
export async function verifySmtpConnection(): Promise<SmtpDiagnosticResult> {
  const envStatus = inspectSmtpEnvStatus();
  const config = getSmtpConfig();
  const hasGmailUser = Boolean(config.user) && !isPlaceholderValue(config.user);
  const hasGmailAppPassword = Boolean(config.pass) && !isPlaceholderValue(config.passRaw);
  const maskedUser = config.user ? maskDestination(config.user) : null;
  const maskedFrom = config.from.address ? maskDestination(config.from.address) : null;
  const fromMatchesUser = Boolean(
    config.user && config.from.address && config.user.toLowerCase() === config.from.address.toLowerCase()
  );

  if (!envStatus.configured) {
    const missingNames = [...envStatus.missingRequired, ...envStatus.invalidEnvVars];
    console.error('[AUTH-OTP] SMTP diagnostic check failed: missing or invalid env vars', {
      hasGmailUser,
      hasGmailAppPassword,
      host: config.host,
      port: config.port,
      secure: config.secure,
      missingRequired: envStatus.missingRequired,
      invalidEnvVars: envStatus.invalidEnvVars,
    });
    return {
      ok: false,
      configured: false,
      hasGmailUser,
      hasGmailAppPassword,
      host: config.host,
      port: config.port,
      secure: config.secure,
      tlsMode: config.tlsMode,
      maskedUser,
      maskedFrom,
      fromMatchesUser,
      appPasswordFormatValid: config.appPasswordFormatValid,
      missingRequired: envStatus.missingRequired,
      missingOptional: envStatus.missingOptional,
      invalidEnvVars: envStatus.invalidEnvVars,
      normalizedConfigReason: config.normalizedConfigReason,
      message: `SMTP is not configured. Check: ${missingNames.join(', ')}.`,
      hint: 'Set GMAIL_USER and a 16-letter Google App Password in GMAIL_APP_PASSWORD.',
    };
  }

  try {
    const transporter = createSmtpTransporter(config);
    await transporter.verify();

    console.info('[AUTH-OTP] SMTP diagnostic verification passed:', {
      hasGmailUser,
      hasGmailAppPassword,
      host: config.host,
      port: config.port,
      secure: config.secure,
      tlsMode: config.tlsMode,
      fromMatchesUser,
    });

    return {
      ok: true,
      configured: true,
      hasGmailUser,
      hasGmailAppPassword,
      host: config.host,
      port: config.port,
      secure: config.secure,
      tlsMode: config.tlsMode,
      maskedUser,
      maskedFrom,
      fromMatchesUser,
      appPasswordFormatValid: config.appPasswordFormatValid,
      missingRequired: envStatus.missingRequired,
      missingOptional: envStatus.missingOptional,
      invalidEnvVars: envStatus.invalidEnvVars,
      normalizedConfigReason: config.normalizedConfigReason,
      message: `SMTP connection and authentication succeeded (${config.host}:${config.port}, ${config.tlsMode}).`,
      ...(fromMatchesUser
        ? {}
        : {
            hint: 'EMAIL_FROM differs from GMAIL_USER; ensure Gmail "Send mail as" allows this alias.',
          }),
    };
  } catch (err: unknown) {
    const classified = classifySmtpError(err, config);
    console.error(
      `[AUTH-OTP] SMTP verify failed code=${classified.code} responseCode=${classified.responseCode ?? 'none'} host=${config.host} port=${config.port} secure=${config.secure} msg=${classified.safeMessage}`,
      {
        code: classified.code,
        responseCode: classified.responseCode,
        command: classified.command,
        hasGmailUser,
        hasGmailAppPassword,
        host: config.host,
        port: config.port,
        secure: config.secure,
        sender: maskedFrom,
        appPasswordLooks16Letters: config.appPasswordFormatValid,
        hint: classified.hint,
      }
    );

    return {
      ok: false,
      configured: true,
      hasGmailUser,
      hasGmailAppPassword,
      host: config.host,
      port: config.port,
      secure: config.secure,
      tlsMode: config.tlsMode,
      maskedUser,
      maskedFrom,
      fromMatchesUser,
      appPasswordFormatValid: config.appPasswordFormatValid,
      missingRequired: envStatus.missingRequired,
      missingOptional: envStatus.missingOptional,
      invalidEnvVars: envStatus.invalidEnvVars,
      normalizedConfigReason: config.normalizedConfigReason,
      errorCode: classified.code,
      responseCode: classified.responseCode,
      safeSmtpResponse: classified.safeResponse || undefined,
      message: classified.publicError,
      hint: classified.hint,
    };
  }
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
  const config = getSmtpConfig();
  const { user, pass, passRaw, host, port, secure, from, appPasswordFormatValid, normalizedConfigReason } =
    config;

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
    const transporter = createSmtpTransporter(config);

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
    const classified = classifySmtpError(err, config, [params.otp, cleanId]);

    console.error(
      `[AUTH-OTP] Nodemailer SMTP error code=${classified.code} responseCode=${classified.responseCode ?? 'none'} command=${classified.command ?? 'none'} host=${host} port=${port} secure=${secure} portal=${params.portal} purpose=${purpose} msg=${classified.safeMessage}`,
      {
        code: classified.code,
        responseCode: classified.responseCode,
        command: classified.command,
        errno: classified.errno,
        syscall: classified.syscall,
        timeoutType: classified.timeoutType,
        host,
        port,
        secure,
        portal: params.portal,
        purpose,
        recipient: maskDestination(cleanId),
        sender: maskDestination(from.address),
        appPasswordLooks16Letters: appPasswordFormatValid,
        missingOptionalEnvVars: envStatus.missingOptional,
        invalidEnvVars: envStatus.invalidEnvVars,
        smtpResponse: classified.safeResponse || undefined,
        hint: classified.hint,
      }
    );

    return {
      ok: false,
      deliveredVia: 'SMTP Error',
      error: classified.publicError,
    };
  }
}
