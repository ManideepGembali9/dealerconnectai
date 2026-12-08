'use client';

type Portal = 'customer' | 'dealer';

export async function requestPasswordResetOtp(params: {
  email: string;
  portal: Portal;
}): Promise<{ ok: true; message: string; cooldownSeconds: number } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: params.email.trim().toLowerCase(),
        portal: params.portal,
        type: 'recovery',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return {
        ok: false,
        error: data?.error || 'Unable to send OTP verification email. Please try again.',
      };
    }
    return {
      ok: true,
      message:
        data.message ||
        'If an account is registered with this email address, a 6-digit verification OTP has been sent.',
      cooldownSeconds: typeof data.cooldownSeconds === 'number' ? data.cooldownSeconds : 60,
    };
  } catch {
    return { ok: false, error: 'Failed to send OTP. Please try again.' };
  }
}

export async function verifyPasswordResetOtp(params: {
  email: string;
  otp: string;
  portal: Portal;
}): Promise<{ ok: true; resetToken: string; message: string } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: params.email.trim().toLowerCase(),
        otp: params.otp.trim(),
        portal: params.portal,
        type: 'recovery',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.resetToken) {
      return {
        ok: false,
        error: data?.error || 'Invalid or expired verification code.',
      };
    }
    return {
      ok: true,
      resetToken: data.resetToken,
      message: data.message || 'OTP verified successfully. Please create your new password.',
    };
  } catch {
    return { ok: false, error: 'OTP verification failed. Please try again.' };
  }
}

export async function completePasswordReset(params: {
  email: string;
  resetToken: string;
  newPassword: string;
  portal: Portal;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: params.email.trim().toLowerCase(),
        resetToken: params.resetToken,
        newPassword: params.newPassword,
        portal: params.portal,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return {
        ok: false,
        error: data?.error || 'Failed to update password. Please request a new OTP.',
      };
    }
    return {
      ok: true,
      message: data.message || 'Password updated successfully! Please sign in with your new password.',
    };
  } catch {
    return { ok: false, error: 'Failed to reset password. Please try again.' };
  }
}
