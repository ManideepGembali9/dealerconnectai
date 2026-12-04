'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CustomerGoogleAuthButton } from '@/components/customer-google-auth';
import { useAuth } from '@/lib/auth';
import { getPinCentroid, isValidIndianPin } from '@/lib/geo';
import { useApp } from '@/lib/providers';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, Mail, MapPin, User } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

export function CustomerSignupClient() {
  const router = useRouter();
  const { signUpCustomer } = useAuth();
  const { setLocation } = useApp();

  const [form, setForm] = useState({
    fullName: '',
    email: '',
    pinCode: '',
    password: '',
    confirmPassword: '',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [redirectParam, setRedirectParam] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const r = new URLSearchParams(window.location.search).get('redirect');
    if (r) setRedirectParam(r);
  }, []);

  const getRedirectPath = () => {
    if (typeof window === 'undefined') return '/';
    const params = new URLSearchParams(window.location.search);
    const r = params.get('redirect');
    if (
      r &&
      r.startsWith('/') &&
      !r.startsWith('//') &&
      !r.startsWith('/admin') &&
      !r.startsWith('/dealer') &&
      !r.startsWith('/api')
    ) {
      return r;
    }
    return '/';
  };

  const handleChange = (k: keyof typeof form, v: string) => {
    setError(null);
    setForm((prev) => ({ ...prev, [k]: v }));
  };

  const handlePinChange = (raw: string) => {
    setError(null);
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 6);
    setForm((prev) => ({ ...prev, pinCode: digitsOnly }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanName = form.fullName.trim();
    const cleanEmail = form.email.trim().toLowerCase();
    const cleanPin = form.pinCode.trim();

    if (cleanName.length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!isValidIndianPin(cleanPin)) {
      setError('Please enter a valid 6-digit Indian PIN code (numbers only, starting 1-9).');
      return;
    }
    if (form.password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (form.password !== form.confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const signUpRes = await signUpCustomer(
        cleanEmail,
        form.password,
        cleanName,
        '',
        cleanPin
      );
      if (signUpRes.error) {
        setError(signUpRes.error);
      } else if (signUpRes.requiresEmailConfirmation) {
        setInfoMessage(
          signUpRes.message ||
            'Account created! Please check your email inbox and confirm your account before signing in.'
        );
      } else {
        const centroid = getPinCentroid(cleanPin);
        setLocation({
          pinCode: cleanPin,
          label: centroid?.label || `PIN ${cleanPin}`,
          lat: centroid?.lat ?? null,
          lng: centroid?.lng ?? null,
        });
        router.push(getRedirectPath());
      }
    } catch {
      setError('Account creation failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const loginHref = redirectParam
    ? `/customer/login?redirect=${encodeURIComponent(redirectParam)}`
    : '/customer/login';

  return (
    <div className="min-h-[calc(100dvh-5rem)] bg-background text-foreground flex flex-col justify-center px-4 py-6 pb-28 sm:pb-12">
      <div className="mx-auto w-full max-w-md space-y-5">
        {/* Auth Card */}
        <Card className="w-full rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-4">
          <div className="text-center space-y-1">
            <h1 className="text-xl font-black tracking-tight text-foreground">
              Create Your Account
            </h1>
            <p className="text-xs text-muted-foreground">
              Discover and compare products from nearby local shops.
            </p>
          </div>

          {/* Two Tabs: Sign In | Create Account */}
          <div className="grid grid-cols-2 rounded-xl bg-muted p-1 border border-border">
            <Link
              href={loginHref}
              className="rounded-lg py-2 text-center text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
            >
              Sign In
            </Link>
            <div className="rounded-lg bg-card py-2 text-center text-xs font-bold text-foreground shadow-xs">
              Create Account
            </div>
          </div>

          {infoMessage && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/60 px-3 py-2.5 text-xs font-medium text-foreground">
              <span>{infoMessage}</span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2.5 text-xs font-medium text-foreground">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
              <span>{error}</span>
            </div>
          )}

          {/* Exact 5 Fields in Required Order */}
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {/* 1. Full Name */}
            <div>
              <Label htmlFor="fullName" className="mb-1.5 block text-xs font-bold text-foreground">
                Full Name
              </Label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="fullName"
                  value={form.fullName}
                  onChange={(e) => handleChange('fullName', e.target.value)}
                  placeholder="Enter your full name"
                  className="h-11 pl-10 text-sm rounded-xl border-border"
                  required
                />
              </div>
            </div>

            {/* 2. Email Address */}
            <div>
              <Label htmlFor="email" className="mb-1.5 block text-xs font-bold text-foreground">
                Email Address
              </Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="email"
                  type="email"
                  value={form.email}
                  onChange={(e) => handleChange('email', e.target.value)}
                  placeholder="Enter your email address"
                  className="h-11 pl-10 text-sm rounded-xl border-border"
                  required
                />
              </div>
            </div>

            {/* 3. PIN Code */}
            <div>
              <Label htmlFor="pinCode" className="mb-1.5 block text-xs font-bold text-foreground">
                PIN Code
              </Label>
              <div className="relative">
                <MapPin className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="pinCode"
                  value={form.pinCode}
                  onChange={(e) => handlePinChange(e.target.value)}
                  placeholder="Enter 6-digit PIN code"
                  inputMode="numeric"
                  maxLength={6}
                  className="h-11 pl-10 text-sm rounded-xl border-border"
                  required
                />
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Enter your 6-digit Indian postal PIN code.
              </p>
            </div>

            {/* 4. Password */}
            <div>
              <Label htmlFor="password" className="mb-1.5 block text-xs font-bold text-foreground">
                Password
              </Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={form.password}
                  onChange={(e) => handleChange('password', e.target.value)}
                  placeholder="Create your password"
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

            {/* 5. Confirm Password */}
            <div>
              <Label
                htmlFor="confirmPassword"
                className="mb-1.5 block text-xs font-bold text-foreground"
              >
                Confirm Password
              </Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={form.confirmPassword}
                  onChange={(e) => handleChange('confirmPassword', e.target.value)}
                  placeholder="Confirm your password"
                  className="h-11 pl-10 pr-10 text-sm rounded-xl border-border"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showConfirmPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black dark:hover:bg-white/90 font-bold text-sm"
            >
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {loading ? 'Creating Account...' : 'Create Account'}
            </Button>
          </form>

          <div className="relative py-1">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t border-border" />
            </div>
            <div className="relative flex justify-center text-[11px] uppercase">
              <span className="bg-card px-2.5 text-muted-foreground font-semibold">OR</span>
            </div>
          </div>

          <CustomerGoogleAuthButton
            redirectTo={getRedirectPath()}
            disabled={loading}
            onError={setError}
          />
        </Card>
      </div>
    </div>
  );
}
