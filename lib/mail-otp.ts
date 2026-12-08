import nodemailer from 'nodemailer';
import { getOtpExpiryMinutes, type OtpPurpose, type RecoveryPortal } from './otp-store';

export { getAllowedAdminEmails } from './server-auth';

export type OtpDispatchResult = {
  ok: boolean;
  deliveredVia: string;
  error?: string;
  code?: string;
  status?: number;
};

export type SmtpEnvStatus = {
  configured: boolean;
  host: string;
  port: number;
  secure: boolean;
  userMasked: string;
  fromAddress: string;
  isGmailHost: boolean;
  missingRequired: string[];
  invalidEnvVars: string[];
  warnings: string[];
  usedLegacyFallback: boolean;
};

export type SmtpDiagnosticResult = {
  ok: boolean;
  configured: boolean;
  verified: boolean;
  host: string;
  port: number;
  secure: boolean;
  userMasked: string;
  fromAddress: string;
  warnings: string[];
  error?: string;
  code?: string;
  responseCode?: number;
  hint?: string;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOSTNAME_PATTERN = /^[a-z0-9.-]+$/i;
const GOOGLE_APP_PASSWORD_PATTERN = /^[a-z]{16}$/;
const PLACEHOLDER_TOKENS = [
  'your-gmail-address',
  'your-gmail-app-password',
  'your-smtp-user',
  'your-smtp-password',
  'your-email@',
  'replace-with-',
  'example.com',
];

function isServerRuntime(): boolean {
  return typeof window === 'undefined';
}

function readCleanEnv(rawValue: string | undefined): string {
  if (typeof rawValue !== 'string') return '';
  let cleaned = rawValue.trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function isPlaceholderValue(value: string): boolean {
  const lower = value.toLowerCase();
  return !lower || PLACEHOLDER_TOKENS.some((tok) => lower.includes(tok));
}

function isGmailSmtpHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return lower === 'smtp.gmail.com' || lower === 'smtp.googlemail.com';
}

function maskEmail(email: string): string {
  const parts = email.trim().split('@');
  if (parts.length !== 2 || !parts[0]) return '***';
  const local = parts[0];
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${parts[1]}`;
}

function normalizeSmtpPassword(rawValue: string | undefined, isGmail: boolean): {
  password: string;
  normalizedWhitespace: boolean;
  looksLikePlaceholder: boolean;
  invalidGoogleAppPasswordFormat: boolean;
} {
  const cleaned = readCleanEnv(rawValue);
  if (!cleaned) {
    return {
      password: '',
      normalizedWhitespace: false,
      looksLikePlaceholder: false,
      invalidGoogleAppPasswordFormat: false,
    };
  }

  if (isPlaceholderValue(cleaned)) {
    return {
      password: cleaned,
      normalizedWhitespace: false,
      looksLikePlaceholder: true,
      invalidGoogleAppPasswordFormat: false,
    };
  }

  if (isGmail) {
    // Google App Passwords are displayed in 4x4 letter groups (e.g. "abcd efgh ijkl mnop")
    const compactLower = cleaned.replace(/\s+/g, '').toLowerCase();
    const isGroupedLetters =
      /^[a-z]{4}(\s+[a-z]{4}){3}$/i.test(cleaned) || GOOGLE_APP_PASSWORD_PATTERN.test(cleaned);
    if (isGroupedLetters && GOOGLE_APP_PASSWORD_PATTERN.test(compactLower)) {
      return {
        password: compactLower,
        normalizedWhitespace: /\s/.test(cleaned) || cleaned !== compactLower,
        looksLikePlaceholder: false,
        invalidGoogleAppPasswordFormat: false,
      };
    }

    const stripped = cleaned.replace(/\s+/g, '');
    return {
      password: stripped,
      normalizedWhitespace: stripped !== cleaned,
      looksLikePlaceholder: false,
      invalidGoogleAppPasswordFormat: !GOOGLE_APP_PASSWORD_PATTERN.test(stripped.toLowerCase()),
    };
  }

  return {
    password: cleaned,
    normalizedWhitespace: false,
    looksLikePlaceholder: false,
    invalidGoogleAppPasswordFormat: false,
  };
}

function extractAddressFromHeader(rawFrom: string): string {
  const angleMatch = rawFrom.match(/<([^<>]+)>/);
  return (angleMatch ? angleMatch[1] : rawFrom).trim();
}

function parseFromHeader(rawFrom: string, fallbackEmail: string): {
  header: string;
  address: string;
  usedFallback: boolean;
} {
  if (!rawFrom || isPlaceholderValue(rawFrom)) {
    return {
      header: `"Local Shop Product Finder" <${fallbackEmail}>`,
      address: fallbackEmail,
      usedFallback: true,
    };
  }

  const addr = extractAddressFromHeader(rawFrom);
  if (EMAIL_PATTERN.test(addr) && !isPlaceholderValue(addr)) {
    return { header: rawFrom, address: addr.toLowerCase(), usedFallback: false };
  }

  return {
    header: `"Local Shop Product Finder" <${fallbackEmail}>`,
    address: fallbackEmail,
    usedFallback: true,
  };
}

function sanitizeSmtpText(text: unknown, secrets: string[] = []): string {
  let msg = typeof text === 'string' ? text : '';
  for (const s of secrets) {
    if (s && s.length >= 3) {
      msg = msg.split(s).join('[REDACTED]');
    }
  }
  msg = msg.replace(/\s+/g, ' ').trim();
  return msg.slice(0, 320);
}

type ResolvedSmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromHeader: string;
  fromAddress: string;
  isGmailHost: boolean;
  warnings: string[];
  secrets: string[];
  usedLegacyFallback: boolean;
};

function resolveSmtpEnvInputs(): {
  host: string;
  hostInvalid: boolean;
  hostMissing: boolean;
  port: number;
  portInvalid: boolean;
  portMissing: boolean;
  secure: boolean;
  secureInvalid: boolean;
  secureWarning?: string;
  user: string;
  userInvalid: boolean;
  passRaw: string;
  passInfo: ReturnType<typeof normalizeSmtpPassword>;
  fromHeader: string;
  fromAddress: string;
  fromFallbackUsed: boolean;
  usedLegacyFallback: boolean;
  isGmailHost: boolean;
} {
  const rawHost = readCleanEnv(process.env.SMTP_HOST);
  const hostMissing = !rawHost;
  const hostCandidate = rawHost || 'smtp.gmail.com';
  const hostValid = !isPlaceholderValue(hostCandidate) && HOSTNAME_PATTERN.test(hostCandidate);
  const host = hostValid ? hostCandidate.toLowerCase() : 'smtp.gmail.com';
  const isGmailHost = isGmailSmtpHost(host);

  const rawPort = readCleanEnv(process.env.SMTP_PORT);
  const portMissing = !rawPort;
  let port = 465;
  let portInvalid = false;
  if (rawPort) {
    const parsedPort = Number.parseInt(rawPort, 10);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      portInvalid = true;
    } else {
      port = parsedPort;
    }
  }

  const rawSecure = readCleanEnv(process.env.SMTP_SECURE).toLowerCase();
  let secure = port === 465;
  let secureInvalid = false;
  let secureWarning: string | undefined;
  if (rawSecure) {
    if (rawSecure === 'true' || rawSecure === '1' || rawSecure === 'yes' || rawSecure === 'ssl') {
      secure = true;
    } else if (
      rawSecure === 'false' ||
      rawSecure === '0' ||
      rawSecure === 'no' ||
      rawSecure === 'starttls' ||
      rawSecure === 'tls'
    ) {
      secure = false;
    } else {
      secureInvalid = true;
      secureWarning = 'SMTP_SECURE is invalid; derived TLS mode from SMTP_PORT.';
    }
  }

  if (port === 465 && !secure) {
    secure = true;
    secureWarning = 'Port 465 requires implicit TLS (secure: true); normalized TLS setting.';
  } else if (port === 587 && secure) {
    secure = false;
    secureWarning = 'Port 587 uses STARTTLS (secure: false); normalized TLS setting.';
  }

  const primaryUser = readCleanEnv(process.env.SMTP_USER);
  const legacyUser = primaryUser ? '' : readCleanEnv(process.env.GMAIL_USER);
  const user = (primaryUser || legacyUser).toLowerCase();
  const userInvalid = Boolean(user) && (!EMAIL_PATTERN.test(user) || isPlaceholderValue(user));

  const primaryPass = readCleanEnv(process.env.SMTP_PASSWORD);
  const legacyPass = primaryPass ? '' : readCleanEnv(process.env.GMAIL_APP_PASSWORD);
  const passRaw = primaryPass || legacyPass;
  const passInfo = normalizeSmtpPassword(passRaw, isGmailHost);

  const primaryFrom = readCleanEnv(process.env.SMTP_FROM);
  const legacyFrom = primaryFrom ? '' : readCleanEnv(process.env.EMAIL_FROM);
  const fromParsed = parseFromHeader(primaryFrom || legacyFrom, user);

  return {
    host,
    hostInvalid: !hostValid,
    hostMissing,
    port,
    portInvalid,
    portMissing,
    secure,
    secureInvalid,
    secureWarning,
    user,
    userInvalid,
    passRaw,
    passInfo,
    fromHeader: fromParsed.header,
    fromAddress: fromParsed.address,
    fromFallbackUsed: fromParsed.usedFallback,
    usedLegacyFallback: Boolean(legacyUser || legacyPass || legacyFrom),
    isGmailHost,
  };
}

export function inspectSmtpEnvStatus(): SmtpEnvStatus {
  if (!isServerRuntime()) {
    return {
      configured: false,
      host: '',
      port: 465,
      secure: true,
      userMasked: '',
      fromAddress: '',
      isGmailHost: false,
      missingRequired: ['SERVER_ONLY'],
      invalidEnvVars: [],
      warnings: [],
      usedLegacyFallback: false,
    };
  }

  const env = resolveSmtpEnvInputs();
  const missingRequired: string[] = [];
  const invalidEnvVars: string[] = [];
  const warnings: string[] = [];

  if (env.hostInvalid) {
    invalidEnvVars.push('SMTP_HOST');
  } else if (env.hostMissing) {
    warnings.push('SMTP_HOST not set; defaulting to smtp.gmail.com.');
  }

  if (env.portInvalid) {
    invalidEnvVars.push('SMTP_PORT');
  } else if (env.portMissing) {
    warnings.push('SMTP_PORT not set; defaulting to 465.');
  }

  if (env.secureInvalid || env.secureWarning) {
    warnings.push(env.secureWarning || 'SMTP_SECURE normalized.');
  }

  if (!env.user) {
    missingRequired.push('SMTP_USER');
  } else if (env.userInvalid) {
    invalidEnvVars.push('SMTP_USER');
  }

  if (!env.passInfo.password || env.passInfo.looksLikePlaceholder) {
    missingRequired.push('SMTP_PASSWORD');
  } else {
    if (env.passInfo.normalizedWhitespace) {
      warnings.push('Removed whitespace from SMTP_PASSWORD before authentication.');
    }
    if (env.isGmailHost && env.passInfo.invalidGoogleAppPasswordFormat) {
      warnings.push(
        'SMTP_PASSWORD does not match a 16-letter Google App Password ([a-z]{16}); Gmail may reject it with 534 or 535.'
      );
    }
  }

  if (env.fromFallbackUsed && env.user) {
    warnings.push('SMTP_FROM not set or invalid; defaulting sender address to SMTP_USER.');
  }

  if (env.usedLegacyFallback) {
    warnings.push('Using legacy GMAIL_*/EMAIL_FROM env vars; migrate to SMTP_USER, SMTP_PASSWORD, SMTP_FROM.');
  }

  const configured =
    missingRequired.length === 0 &&
    !invalidEnvVars.includes('SMTP_USER') &&
    !invalidEnvVars.includes('SMTP_HOST') &&
    !invalidEnvVars.includes('SMTP_PORT');

  return {
    configured,
    host: env.host,
    port: env.port,
    secure: env.secure,
    userMasked: env.user ? maskEmail(env.user) : '',
    fromAddress: env.fromAddress,
    isGmailHost: env.isGmailHost,
    missingRequired,
    invalidEnvVars,
    warnings,
    usedLegacyFallback: env.usedLegacyFallback,
  };
}

function resolveSmtpConfig(): {
  config: ResolvedSmtpConfig | null;
  status: SmtpEnvStatus;
} {
  if (!isServerRuntime()) {
    throw new Error('Nodemailer SMTP configuration is strictly server-only.');
  }

  const status = inspectSmtpEnvStatus();
  if (!status.configured) {
    return { config: null, status };
  }

  const env = resolveSmtpEnvInputs();
  const secrets = [env.passRaw, env.passInfo.password, env.user].filter(Boolean);

  return {
    status,
    config: {
      host: env.host,
      port: env.port,
      secure: env.secure,
      user: env.user,
      pass: env.passInfo.password,
      fromHeader: env.fromHeader,
      fromAddress: env.fromAddress,
      isGmailHost: env.isGmailHost,
      warnings: status.warnings,
      secrets,
      usedLegacyFallback: env.usedLegacyFallback,
    },
  };
}

function createSmtpTransporter(config: ResolvedSmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.port === 587 ? { requireTLS: true } : {}),
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

function classifySmtpError(
  err: unknown,
  config: ResolvedSmtpConfig,
  extraSecrets: string[] = []
): {
  code: string;
  responseCode?: number;
  command?: string;
  httpStatus: number;
  userMessage: string;
  hint: string;
  safeMessage: string;
} {
  const errObj = err as {
    code?: string;
    responseCode?: number;
    response?: string;
    command?: string;
    message?: string;
  };

  const errCode = typeof errObj?.code === 'string' ? errObj.code : 'SMTP_ERROR';
  const responseCode = typeof errObj?.responseCode === 'number' ? errObj.responseCode : undefined;
  const command = typeof errObj?.command === 'string' ? errObj.command : undefined;
  const rawCombined = `${errObj?.message || ''} ${errObj?.response || ''}`;
  const safeMessage = sanitizeSmtpText(rawCombined, [...config.secrets, ...extraSecrets]);
  const lower = rawCombined.toLowerCase();

  // Handle Gmail 534-5.7.9 Application-specific password required without masking or bypassing
  if (
    responseCode === 534 ||
    lower.includes('5.7.9') ||
    lower.includes('application-specific password required') ||
    lower.includes('web login required')
  ) {
    return {
      code: 'SMTP_APP_PASSWORD_REQUIRED_534',
      responseCode: responseCode ?? 534,
      command,
      httpStatus: 502,
      userMessage:
        'Gmail rejected SMTP authentication (534): Application-specific password required. Enable 2-Step Verification on your Gmail account and configure a Google App Password in SMTP_PASSWORD.',
      hint: 'Gmail 534-5.7.9 requires a 16-letter App Password generated under Google Account Security with 2-Step Verification enabled.',
      safeMessage,
    };
  }

  if (
    responseCode === 535 ||
    errCode === 'EAUTH' ||
    lower.includes('535-5.7.8') ||
    lower.includes('username and password not accepted') ||
    lower.includes('badcredentials') ||
    lower.includes('invalid login') ||
    lower.includes('authentication failed')
  ) {
    return {
      code: 'SMTP_AUTH_FAILED_535',
      responseCode: responseCode ?? 535,
      command,
      httpStatus: 502,
      userMessage: config.isGmailHost
        ? 'Gmail SMTP authentication failed (535). Please verify SMTP_USER and set a valid 16-character Google App Password in SMTP_PASSWORD.'
        : 'SMTP authentication failed (535). Please verify SMTP_USER and SMTP_PASSWORD.',
      hint: config.isGmailHost
        ? 'Verify SMTP_USER matches the exact Google account that generated the 16-letter App Password in SMTP_PASSWORD.'
        : 'Verify SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASSWORD match your SMTP provider credentials.',
      safeMessage,
    };
  }

  if (
    errCode === 'ESOCKET' ||
    errCode === 'ETIMEDOUT' ||
    errCode === 'ECONNREFUSED' ||
    errCode === 'ECONNRESET' ||
    errCode === 'EDNS' ||
    lower.includes('wrong version number') ||
    lower.includes('tls') ||
    lower.includes('certificate')
  ) {
    return {
      code: errCode || 'SMTP_CONNECTION_ERROR',
      responseCode,
      command,
      httpStatus: 502,
      userMessage:
        'Unable to connect securely to the SMTP server. Please check SMTP_HOST, SMTP_PORT, and SMTP_SECURE.',
      hint: 'Use SMTP_PORT=465 with SMTP_SECURE=true (SSL) or SMTP_PORT=587 with SMTP_SECURE=false (STARTTLS).',
      safeMessage,
    };
  }

  if (responseCode === 550 || responseCode === 553 || responseCode === 554) {
    return {
      code: `SMTP_REJECTED_${responseCode}`,
      responseCode,
      command,
      httpStatus: 502,
      userMessage:
        'SMTP server rejected the sender or recipient address. Verify SMTP_FROM matches an authorized sender address.',
      hint: 'Ensure SMTP_FROM matches or is authorized to send from SMTP_USER.',
      safeMessage,
    };
  }

  return {
    code: errCode,
    responseCode,
    command,
    httpStatus: 502,
    userMessage: 'Unable to send OTP verification email via SMTP. Please try again later.',
    hint: 'Verify SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM.',
    safeMessage,
  };
}

/**
 * Verifies server SMTP configuration and connection health without exposing secrets.
 */
export async function verifySmtpConnection(): Promise<SmtpDiagnosticResult> {
  const { config, status } = resolveSmtpConfig();

  if (!config) {
    const problems = [...status.missingRequired, ...status.invalidEnvVars];
    return {
      ok: false,
      configured: false,
      verified: false,
      host: status.host,
      port: status.port,
      secure: status.secure,
      userMasked: status.userMasked,
      fromAddress: status.fromAddress,
      warnings: status.warnings,
      code: 'SMTP_ENV_MISSING',
      error: `Missing or invalid SMTP configuration: ${problems.join(', ')}.`,
      hint: 'Set SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM on the server.',
    };
  }

  if (config.warnings.length > 0) {
    console.warn('[AUTH-OTP] SMTP config notices:', {
      host: config.host,
      port: config.port,
      secure: config.secure,
      warnings: config.warnings,
    });
  }

  const transporter = createSmtpTransporter(config);
  try {
    await transporter.verify();
    console.info('[AUTH-OTP] SMTP verification succeeded:', {
      host: config.host,
      port: config.port,
      secure: config.secure,
      user: config.user ? maskEmail(config.user) : '',
    });
    return {
      ok: true,
      configured: true,
      verified: true,
      host: config.host,
      port: config.port,
      secure: config.secure,
      userMasked: status.userMasked,
      fromAddress: status.fromAddress,
      warnings: config.warnings,
    };
  } catch (err: unknown) {
    const classified = classifySmtpError(err, config);
    console.error(
      `[AUTH-OTP] SMTP verification failed code=${classified.code} responseCode=${classified.responseCode ?? 'none'} host=${config.host} port=${config.port} secure=${config.secure} msg=${classified.safeMessage}`
    );
    return {
      ok: false,
      configured: true,
      verified: false,
      host: config.host,
      port: config.port,
      secure: config.secure,
      userMasked: status.userMasked,
      fromAddress: status.fromAddress,
      warnings: config.warnings,
      code: classified.code,
      responseCode: classified.responseCode,
      error: classified.userMessage,
      hint: classified.hint,
    };
  } finally {
    transporter.close();
  }
}

/**
 * Dispatches a Forgot Password OTP email via the unified Nodemailer SMTP transport.
 * Never logs OTPs or SMTP passwords and never swallows delivery failures.
 */
export async function dispatchOtpCode(params: {
  identifier: string;
  otp: string;
  purpose?: OtpPurpose;
  portal: RecoveryPortal;
}): Promise<OtpDispatchResult> {
  if (!isServerRuntime()) {
    return {
      ok: false,
      deliveredVia: 'Server Required',
      error: 'Email delivery can only run on the server.',
      code: 'CLIENT_FORBIDDEN',
      status: 500,
    };
  }

  const cleanRecipient = params.identifier.trim().toLowerCase();
  const { config, status } = resolveSmtpConfig();

  if (!config) {
    const problemVars = [...status.missingRequired, ...status.invalidEnvVars];
    console.error('[AUTH-OTP] SMTP configuration incomplete:', {
      missingRequired: status.missingRequired,
      invalidEnvVars: status.invalidEnvVars,
    });
    return {
      ok: false,
      deliveredVia: 'Nodemailer SMTP',
      code: 'SMTP_NOT_CONFIGURED',
      status: 503,
      error: `Email OTP service is not configured. Verify required server environment variables: ${problemVars.join(', ')}.`,
    };
  }

  const portalLabel = params.portal === 'dealer' ? 'Dealer Portal' : 'Customer Portal';
  const expiryMinutes = getOtpExpiryMinutes();
  const purpose = params.purpose || 'recovery';
  const subject = `Local Shop Product Finder — ${portalLabel} Password Reset OTP`;

  const transporter = createSmtpTransporter(config);
  try {
    const info = await transporter.sendMail({
      from: config.fromHeader,
      to: cleanRecipient,
      subject,
      text: [
        `You requested a password reset for your Local Shop Product Finder ${portalLabel} account.`,
        '',
        `Your 6-digit verification code: ${params.otp}`,
        '',
        `This code expires in ${expiryMinutes} minutes and can only be used once.`,
        'If you did not request this password reset, you can safely ignore this email.',
      ].join('\n'),
      html: `
        <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px;border:1px solid #e5e7eb;border-radius:16px;background:#ffffff;color:#111827;">
          <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#4b5563;">Local Shop Product Finder</p>
          <h2 style="margin:0 0 12px;font-size:20px;font-weight:800;color:#111827;">${portalLabel} Password Reset</h2>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#374151;">
            Use the 6-digit verification code below to verify your email address and reset your password.
          </p>
          <div style="margin:20px 0;padding:18px;background:#f3f4f6;border-radius:12px;text-align:center;">
            <span style="font-family:monospace;font-size:32px;font-weight:900;letter-spacing:0.35em;color:#111827;">${params.otp}</span>
          </div>
          <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">
            This OTP expires in <strong>${expiryMinutes} minutes</strong>, invalidates previous codes, and can only be used once.<br/>
            If you did not request a password reset, please ignore this email.
          </p>
        </div>
      `,
    });

    if (Array.isArray(info?.rejected) && info.rejected.length > 0 && (!info.accepted || info.accepted.length === 0)) {
      console.error('[AUTH-OTP] SMTP recipient rejected:', {
        host: config.host,
        port: config.port,
        portal: params.portal,
      });
      return {
        ok: false,
        deliveredVia: 'Nodemailer SMTP',
        code: 'SMTP_RECIPIENT_REJECTED',
        status: 502,
        error: 'The email server could not deliver the OTP to this address.',
      };
    }

    console.info('[AUTH-OTP] Password reset OTP sent:', {
      host: config.host,
      port: config.port,
      secure: config.secure,
      portal: params.portal,
      purpose,
    });

    return { ok: true, deliveredVia: 'Nodemailer SMTP' };
  } catch (err: unknown) {
    const classified = classifySmtpError(err, config, [params.otp, cleanRecipient]);
    console.error(
      `[AUTH-OTP] Nodemailer SMTP send error code=${classified.code} responseCode=${classified.responseCode ?? 'none'} command=${classified.command ?? 'none'} host=${config.host} port=${config.port} secure=${config.secure} portal=${params.portal} purpose=${purpose} msg=${classified.safeMessage}`
    );
    return {
      ok: false,
      deliveredVia: 'Nodemailer SMTP',
      code: classified.code,
      status: classified.httpStatus,
      error: classified.userMessage,
    };
  } finally {
    transporter.close();
  }
}
