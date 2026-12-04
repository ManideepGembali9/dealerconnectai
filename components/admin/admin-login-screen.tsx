'use client';

import { useState } from 'react';
import {
  Shield,
  Lock,
  Mail,
  Eye,
  EyeOff,
  AlertCircle,
  ArrowRight,
  RefreshCw,
  ShieldCheck,
  CheckCircle2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/lib/auth';
import { toast } from 'sonner';

export function AdminLoginScreen({ onLoginSuccess }: { onLoginSuccess?: () => void }) {
  const { signIn, resendAdminOtp } = useAuth();
  const [step, setStep] = useState<'credentials' | 'otp'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [maskedDest, setMaskedDest] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);

  const handleCredentialSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setError('Please enter both your registered Admin Gmail address and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await signIn(cleanEmail, password, 'admin');
      if (res.error) {
        setError(res.error);
        return;
      }

      if (res.otpRequired) {
        setMaskedDest(res.maskedDestination || cleanEmail);
        setOtpCode('');
        setStep('otp');
        toast.success(`6-digit Admin OTP sent to ${res.maskedDestination || cleanEmail}.`);
        return;
      }

      toast.success('Administrator authenticated successfully. Welcome to the Control Center!');
      if (onLoginSuccess) onLoginSuccess();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyAdminOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otpCode.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit Admin OTP sent to your email.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await signIn(cleanEmail, password, 'admin', { otp: cleanOtp });
      if (res.error) {
        setError(res.error);
        return;
      }

      toast.success('Administrator authenticated successfully. Welcome to the Control Center!');
      if (onLoginSuccess) onLoginSuccess();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Admin OTP verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendAdminOtp = async () => {
    setError(null);
    setResending(true);
    try {
      const res = await resendAdminOtp(email.trim().toLowerCase());
      if (res.error) {
        setError(res.error);
        return;
      }
      toast.success(`Fresh 6-digit Admin OTP sent to ${res.maskedDestination || maskedDest}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to resend Admin OTP.');
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="relative flex min-h-[100dvh] w-full flex-col items-center justify-center overflow-x-hidden overscroll-none bg-gradient-to-br from-background via-muted/20 to-muted/40 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-8 selection:bg-foreground/15">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(#71717a_1px,transparent_1px)] opacity-15 [background-size:24px_24px]" />

      <div className="relative my-auto w-full max-w-md space-y-3 sm:space-y-4 shrink-0">
        <div className="text-center space-y-1.5">
          <div className="mx-auto flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center rounded-2xl bg-black text-white dark:bg-white dark:text-black shadow-lg">
            <Shield className="h-6 w-6 sm:h-7 sm:w-7" />
          </div>
          <h1 className="text-xl font-black tracking-tight text-foreground sm:text-2xl">
            Admin Control Center
          </h1>
          <p className="text-[11px] sm:text-xs text-muted-foreground">
            3-Step Protected Master Administration Portal
          </p>
        </div>

        <Card className="border border-border/80 shadow-xl backdrop-blur rounded-3xl p-4 sm:p-6 space-y-4 touch-pan-y">
          <div className="flex items-center justify-between pb-2.5 border-b border-border/60">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-foreground" />
              <span className="text-[11px] font-bold text-foreground uppercase tracking-wider">
                {step === 'credentials' ? 'Step 1 & 2: Admin Credentials' : 'Step 3: Email OTP Verification'}
              </span>
            </div>
            <Badge variant="outline" className="text-[10px] font-semibold text-foreground border-border">
              Isolated Session
            </Badge>
          </div>

          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">Authentication Error</p>
                <p className="mt-0.5 text-[11px]">{error}</p>
              </div>
            </div>
          )}

          {step === 'credentials' ? (
            <form onSubmit={handleCredentialSubmit} className="space-y-4">
              <div>
                <Label htmlFor="admin-email" className="mb-1.5 block text-xs font-bold text-foreground">
                  Registered Admin Gmail / Email
                </Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="admin-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@dealerconnect.ai"
                    className="h-11 sm:h-12 pl-10 text-base sm:text-sm rounded-xl"
                    autoComplete="email"
                    autoFocus
                    required
                  />
                </div>
              </div>

              <div>
                <Label htmlFor="admin-password" className="mb-1.5 block text-xs font-bold text-foreground">
                  Admin Password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="h-11 sm:h-12 pl-10 pr-10 text-base sm:text-sm rounded-xl"
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    aria-label="Toggle password visibility"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                disabled={submitting}
                className="w-full h-11 sm:h-12 font-bold bg-black hover:bg-neutral-800 text-white dark:bg-white dark:text-black dark:hover:bg-neutral-200 rounded-xl text-xs sm:text-sm shadow-md transition-all mt-1"
              >
                {submitting ? (
                  <span className="flex items-center gap-2">
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Validating &amp; Sending OTP...
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-2">
                    Verify Password &amp; Send OTP <ArrowRight className="h-4 w-4" />
                  </span>
                )}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleVerifyAdminOtp} className="space-y-4">
              <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs space-y-1">
                <p className="font-bold text-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Password Verified
                </p>
                <p className="text-muted-foreground">
                  Enter the 6-digit Admin OTP sent to <strong className="text-foreground">{maskedDest}</strong>.
                  This code does not expire automatically.
                </p>
              </div>

              <div>
                <Label htmlFor="admin-otp" className="mb-1.5 block text-xs font-bold text-foreground">
                  6-Digit Admin OTP Code
                </Label>
                <div className="relative">
                  <ShieldCheck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="admin-otp"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit OTP"
                    className="h-12 pl-10 text-center font-mono text-lg font-black tracking-[0.4em] rounded-xl"
                    autoFocus
                    required
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setOtpCode('');
                    setStep('credentials');
                  }}
                  className="text-muted-foreground hover:text-foreground font-semibold"
                >
                  ← Change Account
                </button>
                <button
                  type="button"
                  disabled={resending || submitting}
                  onClick={handleResendAdminOtp}
                  className="font-bold text-foreground hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${resending ? 'animate-spin' : ''}`} /> Resend OTP
                </button>
              </div>

              <Button
                type="submit"
                disabled={submitting || otpCode.length < 6}
                className="w-full h-11 sm:h-12 font-bold bg-black hover:bg-neutral-800 text-white dark:bg-white dark:text-black dark:hover:bg-neutral-200 rounded-xl text-xs sm:text-sm shadow-md transition-all"
              >
                {submitting ? (
                  <span className="flex items-center gap-2">
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Verifying Admin OTP...
                  </span>
                ) : (
                  <span className="flex items-center justify-center gap-2">
                    Verify OTP &amp; Enter Control Center <ArrowRight className="h-4 w-4" />
                  </span>
                )}
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
