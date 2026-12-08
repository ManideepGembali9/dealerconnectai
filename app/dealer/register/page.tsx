'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { DealerRegistrationForm } from '@/components/dealer-registration-form';

export default function DealerRegisterPage() {
  const router = useRouter();

  const handleReturnToDealerLogin = useCallback(() => {
    router.push('/dealer/login');
  }, [router]);

  return (
    <div className="min-h-[100dvh] bg-background text-foreground px-4 pt-4 pb-24 sm:py-8">
      <div className="mx-auto w-full max-w-2xl rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-xs">
        <DealerRegistrationForm
          onCancel={handleReturnToDealerLogin}
          onSuccess={() => {
            // Stay on the Dealer registration confirmation view; login unlocks after Admin approval
          }}
        />
      </div>
    </div>
  );
}
