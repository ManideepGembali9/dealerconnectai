import { NextResponse } from 'next/server';
import { getResolvedPortalAuth, unauthorizedResponse } from '@/lib/server-auth';
import { verifySmtpConnection } from '@/lib/mail-otp';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

/**
 * Admin-only server-side SMTP connection & configuration verification endpoint.
 * Reports status without exposing credentials, passwords, or full email addresses.
 */
export async function GET(request: Request) {
  const auth = await getResolvedPortalAuth(request);
  if (!auth.admin) {
    return unauthorizedResponse('Admin authorization required to check SMTP diagnostics.', 403);
  }

  const diagnostic = await verifySmtpConnection();
  return NextResponse.json(diagnostic, {
    status: diagnostic.ok ? 200 : diagnostic.configured ? 503 : 500,
    headers: NO_STORE_HEADERS,
  });
}
