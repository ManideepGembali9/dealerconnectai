'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

type Step = 'send-otp' | 'verify-otp' | 'new-password' | 'success';

export function CustomerForgotPasswordClient() {
  const router = useRouter();

  const [step, setStep] = useState<Step>('send-otp');
  const [identifier, setIdentifier] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [timer, setTimer] = useState(0);

  useEffect(() => {
    if (timer <= 0) return;
    const interval = setInterval(() => {
      setTimer((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [timer]);

  useEffect(() => {
    if (step !== 'success') return;
    const timeout = setTimeout(() => {
      router.push('/customer/login');
    }, 1500);
    return () => clearTimeout(timeout);
  }, [step, router]);

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setInfoMessage(null);
    const cleanId = identifier.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanId)) {
      setError('Please enter a valid registered email address.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: cleanId,
          portal: 'customer',
          type: 'recovery',
          channel: 'email',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || 'Unable to process recovery request. Please try again.');
        return;
      }

      setInfoMessage(
        data?.message ||
          'If an account is registered with this email address, a 6-digit verification OTP has been sent.'
      );
      setOtpCode('');
      setStep('verify-otp');
      setTimer(typeof data?.cooldownSeconds === 'number' ? data.cooldownSeconds : 60);
    } catch {
      setError('Failed to send OTP. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanOtp = otpCode.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: identifier.trim().toLowerCase(),
          otp: cleanOtp,
          portal: 'customer',
          type: 'recovery',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.resetToken) {
        setError(data?.error || 'Invalid or expired verification code.');
        return;
      }

      setResetToken(data.resetToken);
      setInfoMessage(null);
      setStep('new-password');
    } catch {
      setError('OTP verification failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: identifier.trim().toLowerCase(),
          resetToken,
          newPassword,
          portal: 'customer',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setError(data?.error || 'Failed to update password. Please request a new OTP.');
        return;
      }

      toast.success('Password updated successfully! Redirecting to Customer Login...');
      setStep('success');
    } catch {
      setError('Failed to reset password. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100dvh-5rem)] bg-background text-foreground flex flex-col justify-center px-4 py-6 pb-28 sm:pb-12">
      <div className="mx-auto w-full max-w-md space-y-5">
        <Card className="w-full rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-4">
          <div className="text-center space-y-1">
            <h1 className="text-xl font-black tracking-tight text-foreground">
              {step === 'success' ? 'Password Updated' : 'Reset Password via Email OTP'}
            </h1>
            <p className="text-xs text-muted-foreground">
              {step === 'send-otp' &&
                'Enter your registered email address to receive a 6-digit Email OTP.'}
              {step === 'verify-otp' &&
                'Enter the 6-digit Email OTP code to verify your recovery request.'}
              {step === 'new-password' &&
                'Set a new password for your Customer account.'}
              {step === 'success' &&
                'Your password has been updated. Redirecting to Customer Login...'}
            </p>
          </div>

          {infoMessage && (
            <div className="rounded-xl border border-border bg-muted/50 px-3 py-2.5 text-xs text-foreground">
              {infoMessage}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs font-medium text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {step === 'send-otp' && (
            <form onSubmit={handleSendOtp} className="space-y-3.5">
              <div>
                <Label htmlFor="identifier" className="mb-1.5 block text-xs font-bold text-foreground">
                  Registered Email Address
                </Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="identifier"
                    type="email"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="you@example.com"
                    className="h-11 pl-10 text-sm rounded-xl border-border"
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={loading}
                className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black dark:hover:bg-white/90 font-bold text-sm"
              >
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {loading ? 'Sending OTP...' : 'Send 6-Digit OTP'}
              </Button>

              <div className="pt-1 text-center">
                <Link
                  href="/customer/login"
                  className="text-xs font-bold text-foreground hover:underline"
                >
                  Back to Sign In
                </Link>
              </div>
            </form>
          )}

          {step === 'verify-otp' && (
            <form onSubmit={handleVerifyOtp} className="space-y-3.5">
              <div>
                <Label htmlFor="otpCode" className="mb-1.5 block text-xs font-bold text-foreground">
                  6-Digit Email OTP
                </Label>
                <div className="relative">
                  <ShieldCheck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="otpCode"
                    type="text"
                    maxLength={6}
                    inputMode="numeric"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit OTP"
                    className="h-11 pl-10 text-sm font-mono tracking-widest rounded-xl border-border"
                    required
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  The 6-digit OTP expires in 5 minutes and can only be used once.
                </p>
              </div>

              <Button
                type="submit"
                disabled={loading || otpCode.length < 6}
                className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black font-bold text-sm"
              >
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {loading ? 'Verifying...' : 'Verify OTP'}
              </Button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setInfoMessage(null);
                    setStep('send-otp');
                  }}
                  className="font-semibold text-muted-foreground hover:text-foreground"
                >
                  Change Email
                </button>
                <button
                  type="button"
                  disabled={timer > 0 || loading}
                  onClick={() => handleSendOtp()}
                  className="font-bold text-foreground disabled:opacity-40 hover:underline"
                >
                  {timer > 0 ? `Resend OTP in ${timer}s` : 'Resend OTP'}
                </button>
              </div>
            </form>
          )}

          {step === 'new-password' && (
            <form onSubmit={handleResetPassword} className="space-y-3.5">
              <div>
                <Label
                  htmlFor="newPassword"
                  className="mb-1.5 block text-xs font-bold text-foreground"
                >
                  New Password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="newPassword"
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="h-11 pl-10 pr-10 text-sm rounded-xl border-border"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <Label
                  htmlFor="confirmNewPassword"
                  className="mb-1.5 block text-xs font-bold text-foreground"
                >
                  Confirm Password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="confirmNewPassword"
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm new password"
                    className="h-11 pl-10 text-sm rounded-xl border-border"
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={loading}
                className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black font-bold text-sm"
              >
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {loading ? 'Updating Password...' : 'Reset Password'}
              </Button>
            </form>
          )}

          {step === 'success' && (
            <div className="space-y-4 text-center py-2">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-border bg-muted text-foreground">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <Button
                asChild
                className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black font-bold text-sm"
              >
                <Link href="/customer/login">Continue to Customer Login</Link>
              </Button>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
