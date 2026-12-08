import crypto from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { getOtpExpiryMinutes, type RecoveryPortal } from './otp-store';

export type OtpDispatchResult = {
  ok: boolean;
  deliveredVia: string;
  messageId?: string;
  error?: string;
  code?: string;
  status?: number;
};

export type GmailSmtpStatus = {
  configured: boolean;
  host: 'smtp.gmail.com';
  port: 465;
  secure: true;
  userMasked: string;
  fromHeader: string;
  fromMasked: string;
  envVarsUsed: ['GMAIL_USER', 'GMAIL_APP_PASSWORD'];
  missingRequired: string[];
  invalidEnvVars: string[];
  warnings: string[];
};

export type GmailDiagnosticResult = {
  ok: boolean;
  configured: boolean;
  verified: boolean;
  host: 'smtp.gmail.com';
  port: 465;
  secure: true;
  userMasked: string;
  fromMasked: string;
  warnings: string[];
  error?: string;
  code?: string;
  responseCode?: number;
  hint?: string;
};

type ResolvedGmailConfig = {
  user: string;
  appPassword: string;
  fromHeader: string;
  userMasked: string;
  fromMasked: string;
  warnings: string[];
  secrets: string[];
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GOOGLE_APP_PASSWORD_PATTERN = /^[a-z]{16}$/;
const PLACEHOLDER_TOKENS = [
  'your_gmail_app_password',
  'your-gmail-app-password',
  'your-gmail-address',
  'your-app-password',
  'your-email@',
  'replace-with-',
  'example.com',
];

let cachedTransporter: Transporter | null = null;
let cachedTransporterKey = '';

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
  const compactLower = value.trim().toLowerCase().replace(/\s+/g, '');
  const lower = value.trim().toLowerCase();
  return (
    !lower ||
    PLACEHOLDER_TOKENS.some((tok) => lower.includes(tok) || compactLower.includes(tok.replace(/[-_]/g, '')))
  );
}

function maskEmail(email: string): string {
  const parts = email.trim().split('@');
  if (parts.length !== 2 || !parts[0]) return '***';
  const local = parts[0];
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${parts[1]}`;
}

function normalizeAppPassword(rawValue: string | undefined): {
  password: string;
  normalizedWhitespace: boolean;
  looksLikePlaceholder: boolean;
  isStandard16Letter: boolean;
} {
  const cleaned = readCleanEnv(rawValue);
  if (!cleaned) {
    return {
      password: '',
      normalizedWhitespace: false,
      looksLikePlaceholder: false,
      isStandard16Letter: false,
    };
  }

  if (isPlaceholderValue(cleaned)) {
    return {
      password: cleaned,
      normalizedWhitespace: false,
      looksLikePlaceholder: true,
      isStandard16Letter: false,
    };
  }

  // Google displays App Passwords in four 4-letter groups ("abcd efgh ijkl mnop")
  const compact = cleaned.replace(/\s+/g, '');
  const compactLower = compact.toLowerCase();
  const isGroupedLetters =
    /^[a-z]{4}(\s+[a-z]{4}){3}$/i.test(cleaned) || GOOGLE_APP_PASSWORD_PATTERN.test(compactLower);

  return {
    password: isGroupedLetters ? compactLower : compact,
    normalizedWhitespace: compact !== cleaned || (isGroupedLetters && compact !== compactLower),
    looksLikePlaceholder: false,
    isStandard16Letter: isGroupedLetters,
  };
}

function sanitizeText(text: unknown, secrets: string[] = []): string {
  let msg = typeof text === 'string' ? text : '';
  for (const s of secrets) {
    if (s && s.length >= 3) {
      msg = msg.split(s).join('[REDACTED]');
    }
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, 320);
}

/**
 * Inspects server-side Gmail SMTP environment configuration without exposing secrets.
 */
export function inspectGmailEnvStatus(): GmailSmtpStatus {
  if (!isServerRuntime()) {
    throw new Error('Gmail SMTP configuration is strictly server-only.');
  }

  const user = readCleanEnv(process.env.GMAIL_USER).toLowerCase();
  const passRaw = readCleanEnv(process.env.GMAIL_APP_PASSWORD);
  const passInfo = normalizeAppPassword(passRaw);

  const missingRequired: string[] = [];
  const invalidEnvVars: string[] = [];
  const warnings: string[] = [];

  if (!user) {
    missingRequired.push('GMAIL_USER');
  } else if (!EMAIL_PATTERN.test(user) || isPlaceholderValue(user)) {
    invalidEnvVars.push('GMAIL_USER');
  }

  if (!passRaw) {
    missingRequired.push('GMAIL_APP_PASSWORD');
  } else if (passInfo.looksLikePlaceholder || !passInfo.password) {
    invalidEnvVars.push('GMAIL_APP_PASSWORD');
  } else if (!passInfo.isStandard16Letter) {
    warnings.push(
      'GMAIL_APP_PASSWORD does not match Google’s standard 16-letter App Password format.'
    );
  }

  if (passInfo.normalizedWhitespace) {
    warnings.push('Normalized whitespace/case in GMAIL_APP_PASSWORD before SMTP authentication.');
  }

  const configured = missingRequired.length === 0 && invalidEnvVars.length === 0;
  const userMasked = configured || (user && EMAIL_PATTERN.test(user)) ? maskEmail(user) : '(unconfigured)';
  const fromHeader = user && EMAIL_PATTERN.test(user) ? `DealerConnect AI <${user}>` : '';

  return {
    configured,
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    userMasked,
    fromHeader,
    fromMasked: fromHeader ? `DealerConnect AI <${userMasked}>` : '(unconfigured)',
    envVarsUsed: ['GMAIL_USER', 'GMAIL_APP_PASSWORD'],
    missingRequired,
    invalidEnvVars,
    warnings,
  };
}

function resolveGmailConfig(): {
  config: ResolvedGmailConfig | null;
  status: GmailSmtpStatus;
} {
  const status = inspectGmailEnvStatus();
  if (!status.configured) {
    return { config: null, status };
  }

  const user = readCleanEnv(process.env.GMAIL_USER).toLowerCase();
  const passRaw = readCleanEnv(process.env.GMAIL_APP_PASSWORD);
  const passInfo = normalizeAppPassword(passRaw);
  const fromHeader = `DealerConnect AI <${user}>`;
  const secrets = Array.from(new Set([passRaw, passInfo.password].filter(Boolean)));

  return {
    status,
    config: {
      user,
      appPassword: passInfo.password,
      fromHeader,
      userMasked: status.userMasked,
      fromMasked: status.fromMasked,
      warnings: status.warnings,
      secrets,
    },
  };
}

/**
 * Returns a reusable server-side Nodemailer transporter bound strictly to GMAIL_USER and GMAIL_APP_PASSWORD.
 */
export function getGmailTransporter(config?: ResolvedGmailConfig): Transporter {
  if (!isServerRuntime()) {
    throw new Error('Nodemailer transporter cannot be initialized in the browser.');
  }

  const resolved = config ?? resolveGmailConfig().config;
  if (!resolved) {
    throw new Error('Missing or invalid GMAIL_USER / GMAIL_APP_PASSWORD environment variables.');
  }

  const keyHash = crypto
    .createHash('sha256')
    .update(`${resolved.user}:${resolved.appPassword}`)
    .digest('hex');

  if (!cachedTransporter || cachedTransporterKey !== keyHash) {
    if (cachedTransporter) {
      cachedTransporter.close();
    }
    cachedTransporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: resolved.user,
        pass: resolved.appPassword,
      },
      connectionTimeout: 12000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    cachedTransporterKey = keyHash;
  }

  return cachedTransporter;
}

function resetCachedTransporter() {
  if (cachedTransporter) {
    cachedTransporter.close();
    cachedTransporter = null;
    cachedTransporterKey = '';
  }
}

function classifyGmailSmtpError(
  err: unknown,
  config: ResolvedGmailConfig,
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

  const errCode = typeof errObj?.code === 'string' ? errObj.code : 'GMAIL_SMTP_ERROR';
  const responseCode = typeof errObj?.responseCode === 'number' ? errObj.responseCode : undefined;
  const command = typeof errObj?.command === 'string' ? errObj.command : undefined;
  const rawCombined = `${errObj?.message || ''} ${errObj?.response || ''}`;
  const safeMessage = sanitizeText(rawCombined, [...config.secrets, ...extraSecrets]);
  const lower = rawCombined.toLowerCase();

  if (
    responseCode === 534 ||
    lower.includes('5.7.9') ||
    lower.includes('application-specific password required') ||
    lower.includes('web login required')
  ) {
    return {
      code: 'GMAIL_APP_PASSWORD_REQUIRED_534',
      responseCode: responseCode ?? 534,
      command,
      httpStatus: 502,
      userMessage:
        'Gmail rejected SMTP authentication (534): Application-specific password required. Enable 2-Step Verification on GMAIL_USER and set a valid 16-character Google App Password in GMAIL_APP_PASSWORD.',
      hint: 'Generate a 16-character Google App Password under Google Account > Security > App passwords and save it in GMAIL_APP_PASSWORD.',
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
      code: 'GMAIL_AUTH_FAILED_535',
      responseCode: responseCode ?? 535,
      command,
      httpStatus: 502,
      userMessage:
        'Gmail SMTP authentication failed (535). Please verify GMAIL_USER and set a valid 16-character Google App Password in GMAIL_APP_PASSWORD.',
      hint: 'Ensure GMAIL_USER matches the exact Gmail account used to generate the App Password in GMAIL_APP_PASSWORD.',
      safeMessage,
    };
  }

  if (
    errCode === 'ESOCKET' ||
    errCode === 'ETIMEDOUT' ||
    errCode === 'ECONNREFUSED' ||
    errCode === 'ECONNRESET' ||
    errCode === 'EDNS' ||
    lower.includes('timeout') ||
    lower.includes('tls') ||
    lower.includes('certificate')
  ) {
    return {
      code: 'GMAIL_CONNECTION_ERROR',
      responseCode,
      command,
      httpStatus: 502,
      userMessage:
        'Unable to connect to Gmail SMTP server right now. Please try again shortly.',
      hint: 'Verify outbound TLS access to smtp.gmail.com:465.',
      safeMessage,
    };
  }

  if (responseCode === 550 || responseCode === 553 || responseCode === 554) {
    return {
      code: `GMAIL_REJECTED_${responseCode}`,
      responseCode,
      command,
      httpStatus: 502,
      userMessage:
        'Gmail could not deliver the verification email to this address. Please double-check the email address and try again.',
      hint: 'Check recipient address validity and ensure GMAIL_USER can send mail.',
      safeMessage,
    };
  }

  return {
    code: errCode || 'GMAIL_SEND_FAILED',
    responseCode,
    command,
    httpStatus: 502,
    userMessage: 'Unable to send OTP verification email right now. Please try again later.',
    hint: 'Verify GMAIL_USER and GMAIL_APP_PASSWORD configuration.',
    safeMessage,
  };
}

/**
 * Verifies Gmail SMTP connectivity & credentials without exposing secrets.
 */
export async function verifyGmailConnection(): Promise<GmailDiagnosticResult> {
  const { config, status } = resolveGmailConfig();

  if (!config) {
    const problems = [...status.missingRequired, ...status.invalidEnvVars];
    return {
      ok: false,
      configured: false,
      verified: false,
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      userMasked: status.userMasked,
      fromMasked: status.fromMasked,
      warnings: status.warnings,
      code: 'GMAIL_NOT_CONFIGURED',
      error: `Missing or invalid Gmail environment variables: ${problems.join(', ')}.`,
      hint: 'Set GMAIL_USER and GMAIL_APP_PASSWORD in server environment variables.',
    };
  }

  const transporter = getGmailTransporter(config);
  try {
    await transporter.verify();
    return {
      ok: true,
      configured: true,
      verified: true,
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      userMasked: config.userMasked,
      fromMasked: config.fromMasked,
      warnings: config.warnings,
    };
  } catch (err: unknown) {
    resetCachedTransporter();
    const classified = classifyGmailSmtpError(err, config);
    console.error(
      `[AUTH-OTP] Gmail SMTP verify failed code=${classified.code} responseCode=${classified.responseCode ?? 'none'} user=${config.userMasked} msg=${classified.safeMessage}`
    );
    return {
      ok: false,
      configured: true,
      verified: false,
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      userMasked: config.userMasked,
      fromMasked: config.fromMasked,
      warnings: config.warnings,
      code: classified.code,
      responseCode: classified.responseCode,
      error: classified.userMessage,
      hint: classified.hint,
    };
  }
}

/**
 * Sends a Forgot Password 6-digit OTP email via Nodemailer Gmail SMTP.
 * Strictly server-only: never logs credentials, OTPs, or full recipient addresses.
 */
export async function sendPasswordResetOtpEmail(params: {
  email: string;
  otp: string;
  portal: RecoveryPortal;
}): Promise<OtpDispatchResult> {
  if (!isServerRuntime()) {
    return {
      ok: false,
      deliveredVia: 'Server Required',
      code: 'CLIENT_FORBIDDEN',
      status: 500,
      error: 'Email delivery can only run on the server.',
    };
  }

  const cleanRecipient = params.email.trim().toLowerCase();
  const { config, status } = resolveGmailConfig();

  if (!config) {
    const problems = Array.from(new Set([...status.missingRequired, ...status.invalidEnvVars]));
    console.error('[AUTH-OTP] Missing or invalid Gmail SMTP environment configuration:', {
      missingRequired: status.missingRequired,
      invalidEnvVars: status.invalidEnvVars,
      userMasked: status.userMasked,
    });
    return {
      ok: false,
      deliveredVia: 'Nodemailer Gmail SMTP',
      code: 'GMAIL_NOT_CONFIGURED',
      status: 503,
      error: `Email OTP service is not configured. Please verify server environment variables: ${problems.join(', ')}.`,
    };
  }

  const portalLabel = params.portal === 'dealer' ? 'Dealer App' : 'Customer App';
  const expiryMinutes = getOtpExpiryMinutes();
  const subject = 'DealerConnect AI - Password Reset OTP';

  const text = [
    'DealerConnect AI',
    `${portalLabel} Password Reset`,
    '',
    `You requested a password reset for your DealerConnect AI (${portalLabel}) account.`,
    '',
    `Your 6-digit verification OTP: ${params.otp}`,
    '',
    `This code expires in ${expiryMinutes} minutes and can only be used once.`,
    '',
    'Security Warning: Never share this OTP with anyone. DealerConnect AI will never ask you for this code.',
    'If you did not request a password reset, you can safely ignore this email.',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${subject}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f4f4f5;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;background-color:#ffffff;border:1px solid #e4e4e7;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:24px 24px 16px;background-color:#111827;color:#ffffff;">
                <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#a1a1aa;">DealerConnect AI</p>
                <h1 style="margin:0;font-size:20px;line-height:1.3;font-weight:800;color:#ffffff;">${portalLabel} Password Reset</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#374151;">
                  Use the 6-digit verification code below to confirm your identity and reset your <strong>DealerConnect AI</strong> password.
                </p>
                <div style="margin:20px 0;padding:18px 14px;background-color:#f4f4f5;border:1px solid #e4e4e7;border-radius:12px;text-align:center;">
                  <span style="display:inline-block;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;line-height:1.1;font-weight:900;letter-spacing:0.3em;color:#111827;">${params.otp}</span>
                </div>
                <p style="margin:0 0 16px;font-size:13px;line-height:1.55;color:#4b5563;">
                  This code expires in <strong>${expiryMinutes} minutes</strong>, invalidates any previous OTPs, and can only be used once.
                </p>
                <div style="margin:0 0 16px;padding:12px 14px;background-color:#fef2f2;border:1px solid #fecaca;border-radius:10px;">
                  <p style="margin:0;font-size:12px;line-height:1.5;color:#991b1b;">
                    <strong>Security Warning:</strong> Never share this OTP with anyone. DealerConnect AI support will never ask you for this verification code.
                  </p>
                </div>
                <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">
                  If you did not request a password reset, you can safely ignore this email. Your password will not be changed.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const transporter = getGmailTransporter(config);

  try {
    const info = await transporter.sendMail({
      from: config.fromHeader,
      to: cleanRecipient,
      subject,
      text,
      html,
    });

    if (
      Array.isArray(info?.rejected) &&
      info.rejected.length > 0 &&
      (!info.accepted || info.accepted.length === 0)
    ) {
      console.error('[AUTH-OTP] Gmail SMTP rejected recipient:', {
        userMasked: config.userMasked,
        portal: params.portal,
      });
      return {
        ok: false,
        deliveredVia: 'Nodemailer Gmail SMTP',
        code: 'GMAIL_RECIPIENT_REJECTED',
        status: 502,
        error: 'Unable to deliver the password reset OTP to this email address.',
      };
    }

    console.info('[AUTH-OTP] Password reset OTP sent via Gmail SMTP:', {
      messageId: info?.messageId || null,
      fromMasked: config.fromMasked,
      portal: params.portal,
    });

    return {
      ok: true,
      deliveredVia: 'Nodemailer Gmail SMTP',
      messageId: info?.messageId,
    };
  } catch (err: unknown) {
    resetCachedTransporter();
    const classified = classifyGmailSmtpError(err, config, [params.otp, cleanRecipient]);
    console.error(
      `[AUTH-OTP] Gmail SMTP send failed code=${classified.code} responseCode=${classified.responseCode ?? 'none'} command=${classified.command ?? 'none'} user=${config.userMasked} portal=${params.portal} msg=${classified.safeMessage}`
    );
    return {
      ok: false,
      deliveredVia: 'Nodemailer Gmail SMTP',
      code: classified.code,
      status: classified.httpStatus,
      error: classified.userMessage,
    };
  }
}
