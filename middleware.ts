import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

/**
 * Refreshes Supabase SSR auth cookies cleanly on requests while keeping
 * Customer, Dealer, and Admin sessions completely independent and setting
 * strict no-store cache headers on portal and auth routes.
 */
export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY?.trim();

  if (supabaseUrl && supabaseAnonKey) {
    try {
      const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next({
              request: {
                headers: request.headers,
              },
            });
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      });
      await supabase.auth.getUser();
    } catch {
      // Do not fail public navigation if network refresh is offline
    }
  }

  let portalContext: 'admin' | 'dealer' | 'customer' = 'customer';
  if (pathname.startsWith('/admin')) {
    portalContext = 'admin';
  } else if (pathname.startsWith('/dealer') && !/^\/dealer\/[^/]+$/.test(pathname)) {
    portalContext = 'dealer';
  }

  response.headers.set('X-Portal-Context', portalContext);

  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/dealer') ||
    pathname.startsWith('/profile') ||
    pathname.startsWith('/customer') ||
    pathname.startsWith('/messages') ||
    pathname.startsWith('/notifications')
  ) {
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }

  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|icons/|icon\\.svg|icon-192\\.svg|manifest.*\\.json|sw\\.js|offline\\.html).*)',
  ],
};
