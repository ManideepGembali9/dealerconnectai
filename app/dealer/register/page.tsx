'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { DealerRegistrationForm } from '@/components/dealer-registration-form';
import { useAuth } from '@/lib/auth';

export default function DealerRegisterPage() {
  const router = useRouter();
  const { customer } = useAuth();

  const handleReturnToCustomerApp = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push('/profile');
    }
  }, [router]);

  return (
    <div className="min-h-[100dvh] bg-background text-foreground px-4 pt-4 pb-24 sm:py-8">
      <div className="mx-auto w-full max-w-2xl rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-xs">
        <DealerRegistrationForm
          customerId={customer?.id || 'cust-default'}
          customerName={customer?.full_name || ''}
          customerEmail={customer?.email || ''}
          customerPhone={customer?.phone || ''}
          onCancel={handleReturnToCustomerApp}
          onSuccess={() => {
            // Stay in the Customer App on the confirmation view; never auto-redirect to Dealer App
          }}
        />
      </div>
    </div>
  );
}
