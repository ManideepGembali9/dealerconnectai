import { NextResponse } from 'next/server';
import {
  getResolvedPortalAuth,
  canClientReceiveRealtimeEvent,
} from '@/lib/server-auth';
import { getRecentRealtimeEvents, getServerDb } from '@/lib/server-db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
};

/**
 * Short-lived stateless realtime status / catch-up endpoint.
 * Live updates run client-side over Supabase Realtime WebSockets so serverless
 * requests never remain open or hit Vercel's 300s timeout.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sinceRaw = searchParams.get('since');
  const sinceMs = sinceRaw ? Number(sinceRaw) : 0;

  const auth = await getResolvedPortalAuth(request);
  const db = getServerDb();
  const recent = getRecentRealtimeEvents(Number.isFinite(sinceMs) ? sinceMs : 0).filter(
    (event) => canClientReceiveRealtimeEvent(event, auth)
  );

  return NextResponse.json(
    {
      ok: true,
      mode: 'supabase-realtime',
      timestamp: new Date().toISOString(),
      updatedAt: db.updatedAt,
      portals: {
        customer: Boolean(auth.customer),
        dealer: Boolean(auth.dealer),
        admin: Boolean(auth.admin),
      },
      events: recent,
    },
    { headers: NO_STORE_HEADERS }
  );
}
