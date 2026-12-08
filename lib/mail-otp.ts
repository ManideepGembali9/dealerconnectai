import { randomUUID } from 'node:crypto';
import { Resend } from 'resend';
import { getOtpExpiryMinutes, type OtpPurpose, type RecoveryPortal } from './otp-store';

export type OtpDispatchResult = {
  ok: boolean;
  deliveredVia: string;
  messageId?: string;
  error?: string;
  code?: string;
  status?: number;
};

export type ResendEnvStatus = {
  configured: boolean;
  apiKeyConfigured: boolean;
  fromMasked: string;
  envVarsUsed: string[];
  missingRequired: string[];
  invalidEnvVars: string[];
  warnings: string[];
};

type ResolvedResendConfig = {
  apiKey: string;
  fromHeader: string;
  fromAddress: string;
  fromMasked: string;
  envVarsUsed: string[];
  warnings: string[];
  secrets: string[];
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER_TOKENS = [
  'your-resend-api-key',
  're_xxxxxxxxx',
  'your-email@',
  'your-domain',
  'yourdomain',
  'replace-with-',
  'example.com',
];
const TRANSIENT_RETRY_NAMES = new Set([
  'rate_limit_exceeded',
  'internal_server_error',
  'application_error',
]);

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

function maskEmail(email: string): string {
  const parts = email.trim().split('@');
  if (parts.length !== 2 || !parts[0]) return '***';
  const local = parts[0];
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${parts[1]}`;
}

function extractAddressFromHeader(rawFrom: string): string {
  const angleMatch = rawFrom.match(/<([^<>]+)>/);
  return (angleMatch ? angleMatch[1] : rawFrom).trim();
}

function parseFromHeader(rawFrom: string): {
  valid: boolean;
  header: string;
  address: string;
} {
  if (!rawFrom || isPlaceholderValue(rawFrom)) {
    return { valid: false, header: '', address: '' };
  }

  const addr = extractAddressFromHeader(rawFrom).toLowerCase();
  if (!EMAIL_PATTERN.test(addr) || isPlaceholderValue(addr)) {
    return { valid: false, header: '', address: '' };
  }

  return { valid: true, header: rawFrom, address: addr };
}

function isValidResendApiKeyFormat(apiKey: string): boolean {
  return Boolean(
    apiKey &&
      !isPlaceholderValue(apiKey) &&
      !/\s/.test(apiKey) &&
      apiKey.startsWith('re_') &&
      apiKey.length >= 16
  );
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
 * Inspects server-side Resend configuration without exposing API keys or secrets.
 */
export function inspectResendEnvStatus(): ResendEnvStatus {
  if (!isServerRuntime()) {
    throw new Error('Resend email configuration is strictly server-only.');
  }

  const apiKey = readCleanEnv(process.env.RESEND_API_KEY);
  const rawFrom = readCleanEnv(process.env.RESEND_FROM);
  const parsedFrom = parseFromHeader(rawFrom);

  const missingRequired: string[] = [];
  const invalidEnvVars: string[] = [];
  const warnings: string[] = [];

  if (!apiKey) {
    missingRequired.push('RESEND_API_KEY');
  } else if (!isValidResendApiKeyFormat(apiKey)) {
    invalidEnvVars.push('RESEND_API_KEY');
  }

  if (!rawFrom) {
    missingRequired.push('RESEND_FROM');
  } else if (!parsedFrom.valid) {
    invalidEnvVars.push('RESEND_FROM');
  } else if (parsedFrom.address.endsWith('@resend.dev')) {
    warnings.push(
      'RESEND_FROM uses @resend.dev sandbox sender; Resend limits delivery to your own Resend account email until a custom domain is verified.'
    );
  }

  const configured = missingRequired.length === 0 && invalidEnvVars.length === 0;

  return {
    configured,
    apiKeyConfigured: isValidResendApiKeyFormat(apiKey),
    fromMasked: parsedFrom.valid ? maskEmail(parsedFrom.address) : '(unconfigured)',
    envVarsUsed: ['RESEND_API_KEY', 'RESEND_FROM'],
    missingRequired,
    invalidEnvVars,
    warnings,
  };
}

function resolveResendConfig(): {
  config: ResolvedResendConfig | null;
  status: ResendEnvStatus;
} {
  const status = inspectResendEnvStatus();
  if (!status.configured) {
    return { config: null, status };
  }

  const apiKey = readCleanEnv(process.env.RESEND_API_KEY);
  const rawFrom = readCleanEnv(process.env.RESEND_FROM);
  const parsedFrom = parseFromHeader(rawFrom);

  return {
    status,
    config: {
      apiKey,
      fromHeader: parsedFrom.header,
      fromAddress: parsedFrom.address,
      fromMasked: status.fromMasked,
      envVarsUsed: status.envVarsUsed,
      warnings: status.warnings,
      secrets: [apiKey],
    },
  };
}

function parseRetryDelayMs(headers: Record<string, string> | null | undefined): number {
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (raw) {
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.max(Math.round(parsed * 1000), 250), 2000);
    }
  }
  return 600;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyResendError(
  errorObj: { name?: string; message?: string; statusCode?: number | null } | unknown,
  config: ResolvedResendConfig,
  extraSecrets: string[] = []
): {
  code: string;
  name: string;
  statusCode: number | null;
  httpStatus: number;
  userMessage: string;
  safeMessage: string;
} {
  const err = errorObj as {
    name?: string;
    message?: string;
    statusCode?: number | null;
  };
  const name = typeof err?.name === 'string' ? err.name : 'resend_error';
  const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : null;
  const rawMessage =
    err instanceof Error ? err.message : typeof err?.message === 'string' ? err.message : '';
  const safeMessage = sanitizeText(rawMessage, [...config.secrets, ...extraSecrets]);
  const lower = rawMessage.toLowerCase();

  if (
    name === 'missing_api_key' ||
    name === 'invalid_api_key' ||
    statusCode === 401
  ) {
    return {
      code: 'RESEND_AUTH_FAILED',
      name,
      statusCode,
      httpStatus: 502,
      userMessage:
        'Resend API authentication failed. Please verify RESEND_API_KEY in server environment variables.',
      safeMessage,
    };
  }

  if (name === 'restricted_api_key' || name === 'invalid_access') {
    return {
      code: 'RESEND_RESTRICTED_KEY',
      name,
      statusCode,
      httpStatus: 502,
      userMessage:
        'Resend API key lacks permission to send emails. Configure a key with Sending access in RESEND_API_KEY.',
      safeMessage,
    };
  }

  if (name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded') {
    return {
      code: 'RESEND_QUOTA_EXCEEDED',
      name,
      statusCode,
      httpStatus: 429,
      userMessage:
        'Resend email sending quota exceeded. Please check your Resend usage limits or try again later.',
      safeMessage,
    };
  }

  if (name === 'rate_limit_exceeded' || statusCode === 429) {
    return {
      code: 'RESEND_RATE_LIMITED',
      name,
      statusCode,
      httpStatus: 429,
      userMessage: 'Email delivery rate limit reached in Resend. Please wait a moment and try again.',
      safeMessage,
    };
  }

  if (
    lower.includes('testing emails') ||
    lower.includes('own email address') ||
    lower.includes('only send testing emails')
  ) {
    return {
      code: 'RESEND_SANDBOX_RECIPIENT_RESTRICTED',
      name,
      statusCode,
      httpStatus: 502,
      userMessage:
        'Resend test sender (onboarding@resend.dev) can only send to your own Resend account email. Verify a custom domain in Resend and update RESEND_FROM to send to other recipients.',
      safeMessage,
    };
  }

  if (
    name === 'invalid_from_address' ||
    lower.includes('domain is not verified') ||
    lower.includes('verify a domain')
  ) {
    return {
      code: 'RESEND_UNVERIFIED_FROM_DOMAIN',
      name,
      statusCode,
      httpStatus: 502,
      userMessage:
        'Resend rejected RESEND_FROM because the sender address or domain is not verified. Verify your sending domain in Resend and update RESEND_FROM.',
      safeMessage,
    };
  }

  if (
    name === 'validation_error' ||
    name === 'invalid_parameter' ||
    name === 'missing_required_field' ||
    statusCode === 400 ||
    statusCode === 422
  ) {
    return {
      code: 'RESEND_VALIDATION_ERROR',
      name,
      statusCode,
      httpStatus: 400,
      userMessage:
        'Resend could not send the OTP verification email. Please verify your email address and RESEND_FROM configuration.',
      safeMessage,
    };
  }

  return {
    code: 'RESEND_DELIVERY_FAILED',
    name,
    statusCode,
    httpStatus: 502,
    userMessage: 'Unable to send OTP verification email via Resend. Please try again later.',
    safeMessage,
  };
}

/**
 * Dispatches a Forgot Password OTP email via the official Resend Next.js SDK.
 * Strictly server-only: never logs OTPs, API keys, or unmasked recipient addresses.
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
  const { config, status } = resolveResendConfig();

  if (!config) {
    const problemVars = [...status.missingRequired, ...status.invalidEnvVars];
    console.error('[AUTH-OTP] Resend configuration incomplete:', {
      configured: false,
      apiKeyConfigured: status.apiKeyConfigured,
      fromMasked: status.fromMasked,
      envVarsUsed: status.envVarsUsed,
      missingRequired: status.missingRequired,
      invalidEnvVars: status.invalidEnvVars,
    });
    return {
      ok: false,
      deliveredVia: 'Resend API',
      code: 'RESEND_NOT_CONFIGURED',
      status: 503,
      error: `Email OTP service is not configured. Verify required server environment variables: ${problemVars.join(', ')}.`,
    };
  }

  const portalLabel = params.portal === 'dealer' ? 'Dealer Portal' : 'Customer Portal';
  const expiryMinutes = getOtpExpiryMinutes();
  const purpose = params.purpose || 'recovery';
  const subject = `Local Shop Product Finder — ${portalLabel} Password Reset OTP`;
  const text = [
    `You requested a password reset for your Local Shop Product Finder ${portalLabel} account.`,
    '',
    `Your 6-digit verification code: ${params.otp}`,
    '',
    `This code expires in ${expiryMinutes} minutes and can only be used once.`,
    'If you did not request this password reset, you can safely ignore this email.',
  ].join('\n');
  const html = `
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
  `;

  const resend = new Resend(config.apiKey);
  const idempotencyKey = `otp-${params.portal}-${randomUUID()}`;
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await resend.emails.send(
        {
          from: config.fromHeader,
          to: [cleanRecipient],
          subject,
          text,
          html,
        },
        { idempotencyKey }
      );

      if (!result.error && result.data?.id) {
        console.info('[AUTH-OTP] Password reset OTP sent via Resend:', {
          emailId: result.data.id,
          fromMasked: config.fromMasked,
          portal: params.portal,
          purpose,
        });
        return {
          ok: true,
          deliveredVia: 'Resend API',
          messageId: result.data.id,
        };
      }

      const apiError = result.error ?? {
        name: 'application_error',
        message: 'Resend did not return an email message ID.',
        statusCode: 502,
      };
      const isTransient =
        TRANSIENT_RETRY_NAMES.has(apiError.name) ||
        (typeof apiError.statusCode === 'number' &&
          (apiError.statusCode === 429 || apiError.statusCode >= 500));

      if (isTransient && attempt < maxAttempts) {
        await sleep(parseRetryDelayMs(result.headers));
        continue;
      }

      const classified = classifyResendError(apiError, config, [params.otp, cleanRecipient]);
      console.error(
        `[AUTH-OTP] Resend delivery failed code=${classified.code} name=${classified.name} statusCode=${classified.statusCode ?? 'none'} from=${config.fromMasked} portal=${params.portal} purpose=${purpose} msg=${classified.safeMessage}`
      );
      return {
        ok: false,
        deliveredVia: 'Resend API',
        code: classified.code,
        status: classified.httpStatus,
        error: classified.userMessage,
      };
    } catch (err: unknown) {
      if (attempt < maxAttempts) {
        await sleep(500);
        continue;
      }

      const classified = classifyResendError(err, config, [params.otp, cleanRecipient]);
      console.error(
        `[AUTH-OTP] Resend transport exception code=${classified.code} name=${classified.name} statusCode=${classified.statusCode ?? 'none'} from=${config.fromMasked} portal=${params.portal} purpose=${purpose} msg=${classified.safeMessage}`
      );
      return {
        ok: false,
        deliveredVia: 'Resend API',
        code: classified.code,
        status: classified.httpStatus,
        error: classified.userMessage,
      };
    }
  }

  return {
    ok: false,
    deliveredVia: 'Resend API',
    code: 'RESEND_DELIVERY_FAILED',
    status: 502,
    error: 'Unable to send OTP verification email via Resend. Please try again later.',
  };
}
