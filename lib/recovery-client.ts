export type RecoveryPortal = 'customer' | 'dealer';

export async function requestPasswordResetOtp(params: {
  email: string;
  portal: RecoveryPortal;
}): Promise<{ ok: true; message: string; cooldownSeconds: number } | { ok: false; error: string }> {
  try {
    const cleanId = params.email.trim().toLowerCase();
    const res = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        identifier: cleanId,
        portal: params.portal,
        type: 'recovery',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error || 'Unable to send OTP verification email. Please try again.',
      };
    }

    return {
      ok: true,
      message:
        data?.message ||
        'If an account is registered for this portal with this email address, a 6-digit verification OTP has been sent.',
      cooldownSeconds: Number(data?.cooldownSeconds) || 60,
    };
  } catch {
    return { ok: false, error: 'Failed to send OTP. Please try again.' };
  }
}

export async function verifyPasswordResetOtp(params: {
  email: string;
  otp: string;
  portal: RecoveryPortal;
}): Promise<{ ok: true; resetToken: string; message: string } | { ok: false; error: string }> {
  try {
    const cleanId = params.email.trim().toLowerCase();
    const res = await fetch('/api/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        identifier: cleanId,
        otp: params.otp.trim(),
        portal: params.portal,
        type: 'recovery',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.verified || !data?.resetToken) {
      return {
        ok: false,
        error: data?.error || 'Invalid or expired OTP code. Please try again.',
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
  confirmPassword?: string;
  portal: RecoveryPortal;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  try {
    const cleanId = params.email.trim().toLowerCase();
    const res = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        identifier: cleanId,
        resetToken: params.resetToken,
        newPassword: params.newPassword,
        ...(params.confirmPassword !== undefined ? { confirmPassword: params.confirmPassword } : {}),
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
      message: data?.message || 'Password updated successfully!',
    };
  } catch {
    return { ok: false, error: 'Failed to update password. Please try again.' };
  }
}
