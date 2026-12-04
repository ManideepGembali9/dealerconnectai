'use client';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CustomerGoogleAuthButton } from '@/components/customer-google-auth';
import { useAuth } from '@/lib/auth';
import { AlertCircle, Eye, EyeOff, Loader2, Lock, Mail, User } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  google_cancelled: 'Google sign-in was cancelled. Please select an account to continue.',
  access_denied: 'Google sign-in was cancelled or denied. Please try again.',
  google_state_invalid: 'Google login verification expired. Please try again.',
  google_not_configured: 'Google OAuth credentials are not configured.',
  supabase_not_configured: 'Supabase authentication is not configured in the environment.',
  not_customer_account: 'This Google account is restricted and cannot sign in as a Customer.',
  google_token_exchange_failed: 'Could not verify authorization with Google. Please try again.',
  google_token_missing: 'Google did not return a valid session token.',
  google_userinfo_failed: 'Could not retrieve your Google profile details.',
  google_profile_incomplete: 'Your Google account did not return an email address.',
  google_callback_failed: 'Google sign-in failed. Please try again.',
};

export function CustomerLoginClient() {
  const router = useRouter();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [redirectParam, setRedirectParam] = useState<string>('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const errCode = params.get('error');
    if (errCode && GOOGLE_ERROR_MESSAGES[errCode]) {
      setError(GOOGLE_ERROR_MESSAGES[errCode]);
    }
    const r = params.get('redirect');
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setLoading(true);
    try {
      const { error: sErr } = await signIn(cleanEmail, password, 'customer');
      if (sErr) {
        setError(sErr);
      } else {
        router.push(getRedirectPath());
      }
    } catch {
      setError('Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const signupHref = redirectParam
    ? `/customer/signup?redirect=${encodeURIComponent(redirectParam)}`
    : '/customer/signup';

  return (
    <div className="min-h-[calc(100dvh-5rem)] bg-background text-foreground flex flex-col justify-center px-4 py-6 pb-28 sm:pb-12">
      <div className="mx-auto w-full max-w-md space-y-5">
        {/* Clean Centered Header */}
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-black text-white dark:bg-white dark:text-black shadow-xs">
            <User className="h-5 w-5" />
          </div>
          <p className="text-sm font-bold tracking-tight text-foreground">My Profile</p>
        </div>

        {/* Auth Card */}
        <Card className="w-full rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs space-y-4">
          <div className="text-center space-y-1">
            <h1 className="text-xl font-black tracking-tight text-foreground">Welcome Back</h1>
            <p className="text-xs text-muted-foreground">
              Sign in to discover and shop from nearby stores.
            </p>
          </div>

          {/* Two Tabs: Sign In | Create Account */}
          <div className="grid grid-cols-2 rounded-xl bg-muted p-1 border border-border">
            <div className="rounded-lg bg-card py-2 text-center text-xs font-bold text-foreground shadow-xs">
              Sign In
            </div>
            <Link
              href={signupHref}
              className="rounded-lg py-2 text-center text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
            >
              Create Account
            </Link>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2.5 text-xs font-medium text-foreground">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <Label htmlFor="email" className="mb-1.5 block text-xs font-bold text-foreground">
                Email Address
              </Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email address"
                  className="h-11 pl-10 text-sm rounded-xl border-border"
                  required
                />
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <Label htmlFor="password" className="text-xs font-bold text-foreground">
                  Password
                </Label>
                <Link
                  href="/customer/forgot-password"
                  className="text-xs font-semibold text-foreground hover:underline"
                >
                  Forgot Password?
                </Link>
              </div>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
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

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-xl bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black dark:hover:bg-white/90 font-bold text-sm"
            >
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {loading ? 'Signing In...' : 'Sign In'}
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
