'use client';

import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  OAUTH_NEXT_COOKIE,
  OAUTH_PORTAL_COOKIE,
  sanitizeCustomerRedirect,
  sanitizeDealerRedirect,
  type OAuthPortal,
} from '@/lib/google-oauth';
import { createSupabaseBrowserClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

function resolveClientOAuthOrigin(): string {
  if (typeof window !== 'undefined') {
    const { hostname, origin } = window.location;
    const isLocalHost =
      hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
    if (isLocalHost) {
      return origin;
    }

    const envUrl = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, '');
    if (envUrl) {
      try {
        const parsed = new URL(envUrl);
        const envIsLocal =
          parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1' ||
          parsed.hostname === '::1';
        if (!envIsLocal && parsed.protocol === 'https:') {
          return parsed.origin;
        }
      } catch {
        // ignore invalid env URL and use browser origin
      }
    }

    return origin;
  }

  const fallbackEnv = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, '');
  if (fallbackEnv && !fallbackEnv.includes('localhost')) {
    return fallbackEnv;
  }
  return 'https://dealerconnectai.vercel.app';
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={cn('h-4 w-4 shrink-0', className)} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
      />
    </svg>
  );
}

type CustomerGoogleAuthButtonProps = {
  portal?: OAuthPortal;
  redirectTo?: string;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
  onError?: (message: string | null) => void;
};

export function CustomerGoogleAuthButton({
  portal = 'customer',
  redirectTo,
  compact = false,
  disabled = false,
  className,
  onError,
}: CustomerGoogleAuthButtonProps) {
  const [startingOAuth, setStartingOAuth] = useState(false);

  const safeRedirect = useMemo(
    () =>
      portal === 'dealer'
        ? sanitizeDealerRedirect(redirectTo, '/dealer')
        : sanitizeCustomerRedirect(redirectTo, '/'),
    [portal, redirectTo]
  );

  const handleContinueWithGoogle = async () => {
    if (startingOAuth || disabled) return;
    onError?.(null);

    if (!isSupabaseConfigured()) {
      onError?.(
        'Google authentication is unavailable because Supabase environment variables are not configured.'
      );
      return;
    }

    setStartingOAuth(true);

    try {
      const supabase = createSupabaseBrowserClient();
      const appOrigin = resolveClientOAuthOrigin();
      const callbackUrl = `${appOrigin}/auth/callback`;

      // Persist intended portal and in-app destination cleanly for /auth/callback
      const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
      const secureAttr = isHttps ? '; Secure' : '';
      document.cookie = `${OAUTH_NEXT_COOKIE}=${encodeURIComponent(
        safeRedirect
      )}; Path=/; Max-Age=600; SameSite=Lax${secureAttr}`;
      document.cookie = `${OAUTH_PORTAL_COOKIE}=${encodeURIComponent(
        portal
      )}; Path=/; Max-Age=600; SameSite=Lax${secureAttr}`;

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: callbackUrl,
          queryParams: {
            access_type: 'online',
            prompt: 'select_account',
          },
        },
      });

      if (error) {
        onError?.(error.message || 'Could not start Google authentication. Please try again.');
        setStartingOAuth(false);
        return;
      }

      if (data?.url) {
        window.location.assign(data.url);
        return;
      }

      onError?.('Google authentication URL was not returned. Please try again.');
      setStartingOAuth(false);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : 'Network error while connecting to Google. Please try again.';
      onError?.(message);
      setStartingOAuth(false);
    }
  };

  const busy = disabled || startingOAuth;

  return (
    <Button
      type="button"
      variant="outline"
      onClick={handleContinueWithGoogle}
      disabled={busy}
      className={cn(
        'w-full flex items-center justify-center gap-2.5 rounded-xl border-border/80 font-bold hover:bg-muted/60 transition-colors',
        compact ? 'h-9 text-xs' : 'h-11 sm:h-12 text-xs sm:text-sm',
        className
      )}
    >
      {startingOAuth ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleIcon />}
      <span>{startingOAuth ? 'Redirecting to Google...' : 'Continue with Google'}</span>
    </Button>
  );
}
