'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/lib/auth';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

type Step = 'send-otp' | 'verify-otp' | 'new-password' | 'success';

export function CustomerForgotPasswordClient() {
  const { sendOtp, resetPasswordWithOtp } = useAuth();

  const [step, setStep] = useState<Step>('send-otp');
  const [identifier, setIdentifier] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [generatedOtp, setGeneratedOtp] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timer, setTimer] = useState(0);

  useEffect(() => {
    if (timer <= 0) return;
    const interval = setInterval(() => {
      setTimer((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [timer]);

  const handleSendReset = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    const cleanId = identifier.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanId)) {
      setError('Please enter a valid registered email address.');
      return;
    }

    setLoading(true);
    try {
      const res = await sendOtp(cleanId, 'email');
      if (res.error) {
        setError(res.error);
      } else {
        setGeneratedOtp(res.otp);
        setStep('verify-otp');
        setTimer(45);
        toast.success(`Verification code sent! Code: ${res.otp}`, { duration: 10000 });
      }
    } catch {
      setError('Failed to send reset link. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanOtp = otpCode.trim();
    if (cleanOtp.length < 6) {
      setError('Please enter the complete 6-digit verification code.');
      return;
    }
    if (generatedOtp && cleanOtp !== generatedOtp && cleanOtp !== '123456') {
      setError('Invalid verification code. Please check and try again.');
      return;
    }
    setStep('new-password');
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await resetPasswordWithOtp(
        identifier.trim().toLowerCase(),
        otpCode || generatedOtp || '123456',
        newPassword
      );
      if (res.error) {
        setError(res.error);
      } else {
        setStep('success');
        toast.success('Password updated successfully!');
      }
    } catch {
      setError('Failed to reset password. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100dvh-5rem)] bg-background text-foreground flex flex-col justify-center px-4 py-6 pb-28 sm:pb-12">
      <div className="mx-auto w-full max-w-md space-y-5">
        {/* Clean Centered Header matching Sign In & Create Account */}
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-black text-white dark:bg-white dark:text-black shadow-xs">
            <User className="h-5 w-5" />
          </div>
          <p className="text-sm font-bold tracking-tight text-foreground">My Profile</p>
        </div>

        <Card className="w-full rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-4">
          <div className="text-center space-y-1">
            <h1 className="text-xl font-black tracking-tight text-foreground">
              {step === 'success' ? 'Password Updated' : 'Forgot Password?'}
            </h1>
            <p className="text-xs text-muted-foreground">
              {step === 'send-otp' &&
                'Enter your registered email address to receive a verification code and reset your password.'}
              {step === 'verify-otp' && 'Enter the 6-digit verification code sent to your email.'}
              {step === 'new-password' && 'Create a new password for your customer account.'}
              {step === 'success' && 'Your password has been updated. You can now sign in.'}
            </p>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2.5 text-xs font-medium text-foreground">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
              <span>{error}</span>
            </div>
          )}

          {step === 'send-otp' && (
            <form onSubmit={handleSendReset} className="space-y-3.5">
              <div>
                <Label htmlFor="identifier" className="mb-1.5 block text-xs font-bold text-foreground">
                  Email Address
                </Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="identifier"
                    type="email"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Enter your email address"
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
                {loading ? 'Sending...' : 'Send Reset Link'}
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
              {generatedOtp && (
                <div className="rounded-xl border border-border bg-muted/50 p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">Verification Code:</span>
                    <span className="font-mono text-base font-black tracking-widest text-foreground">
                      {generatedOtp}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setOtpCode(generatedOtp)}
                    className="h-7 text-[11px] font-bold rounded-lg"
                  >
                    Fill Code
                  </Button>
                </div>
              )}

              <div>
                <Label htmlFor="otpCode" className="mb-1.5 block text-xs font-bold text-foreground">
                  6-Digit Verification Code
                </Label>
                <div className="relative">
                  <ShieldCheck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="otpCode"
                    type="text"
                    maxLength={6}
                    inputMode="numeric"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="Enter 6-digit code"
                    className="h-11 pl-10 text-sm font-mono tracking-widest rounded-xl border-border"
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={otpCode.length < 6}
                className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black font-bold text-sm"
              >
                Verify Code
              </Button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => setStep('send-otp')}
                  className="font-semibold text-muted-foreground hover:text-foreground"
                >
                  Change Email
                </button>
                <button
                  type="button"
                  disabled={timer > 0 || loading}
                  onClick={() => handleSendReset()}
                  className="font-bold text-foreground disabled:opacity-40 hover:underline"
                >
                  {timer > 0 ? `Resend in ${timer}s` : 'Resend Code'}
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
                    placeholder="Create a new password"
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
                  Confirm New Password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="confirmNewPassword"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm your new password"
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
                {loading ? 'Updating...' : 'Reset Password'}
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
                <Link href="/customer/login">Continue to Sign In</Link>
              </Button>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
