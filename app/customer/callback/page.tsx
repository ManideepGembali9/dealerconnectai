'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { createSupabaseBrowserClient, isSupabaseConfigured } from '@/lib/supabase/client';

function sanitizeCustomerNextPath(target?: string | null): string {
  if (!target || typeof target !== 'string') return '/';
  const trimmed = target.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('/admin') ||
    lower.startsWith('/dealer') ||
    lower.startsWith('/api') ||
    lower.startsWith('/customer/callback') ||
    lower.startsWith('/auth/callback')
  ) {
    return '/';
  }
  return trimmed;
}

export default function CustomerGoogleCallbackPage() {
  const router = useRouter();
  const { refreshCustomer } = useAuth();
  const startedRef = useRef(false);
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('Completing Google sign-in...');

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    let cancelled = false;

    async function completeGoogleAuth() {
      try {
        if (!isSupabaseConfigured()) {
          throw new Error('Supabase authentication is not configured.');
        }

        const params = new URLSearchParams(window.location.search);
        const oauthError = params.get('error');
        const oauthErrorDescription = params.get('error_description');
        if (oauthError) {
          throw new Error(
            oauthError === 'access_denied'
              ? 'Google sign-in was cancelled. Please try again.'
              : oauthErrorDescription || 'Google authentication failed.'
          );
        }

        const safeNext = sanitizeCustomerNextPath(params.get('next'));
        const code = params.get('code');

        const supabase = createSupabaseBrowserClient();
        if (code) {
          const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
          if (exchangeError) {
            throw new Error(exchangeError.message || 'Could not complete OAuth code exchange.');
          }
        }

        // Verify session & sync profile on the server strictly from authenticated Supabase user
        const completeRes = await fetch('/api/auth/google/complete', {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
        });
        const completeData = await completeRes.json().catch(() => ({}));

        if (!completeRes.ok || !completeData?.authenticated) {
          throw new Error(
            completeData?.error || 'Could not verify your Google account session.'
          );
        }

        await refreshCustomer();

        if (!cancelled) {
          setStatus('success');
          setMessage('Signed in with Google! Redirecting...');
          router.replace(safeNext);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setStatus('error');
          setMessage(
            err instanceof Error
              ? err.message
              : 'Google authentication failed. Please try again.'
          );
        }
      }
    }

    completeGoogleAuth();
    return () => {
      cancelled = true;
    };
  }, [router, refreshCustomer]);

  return (
    <div className="flex min-h-[75vh] items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm p-6 text-center space-y-4 shadow-md border-border">
        {status === 'loading' && (
          <>
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
            <div className="space-y-1">
              <h1 className="text-lg font-bold text-foreground">Signing you in</h1>
              <p className="text-xs text-muted-foreground">{message}</p>
            </div>
          </>
        )}

        {status === 'success' && (
          <>
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800">
              <CheckCircle2 className="h-6 w-6 text-foreground" />
            </div>
            <div className="space-y-1">
              <h1 className="text-lg font-bold text-foreground">Welcome!</h1>
              <p className="text-xs text-muted-foreground">{message}</p>
            </div>
          </>
        )}

        {status === 'error' && (
          <>
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
              <AlertCircle className="h-6 w-6 text-destructive" />
            </div>
            <div className="space-y-1">
              <h1 className="text-lg font-bold text-foreground">Google Sign-In Failed</h1>
              <p className="text-xs text-muted-foreground">{message}</p>
            </div>
            <div className="flex flex-col gap-2 pt-2">
              <Button asChild className="w-full h-10 rounded-xl font-bold text-xs">
                <Link href="/customer/login">Back to Customer Login</Link>
              </Button>
              <Button asChild variant="outline" className="w-full h-10 rounded-xl font-bold text-xs">
                <Link href="/">Go to Homepage</Link>
              </Button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
