import { NextResponse, type NextRequest } from 'next/server';
import { isSignedIn, notSignedIn } from '@/lib/session';

// Locks the whole app. Without a valid session cookie, pages go to /login and
// API routes answer 401. (Each API route also checks for itself.)
const OPEN = new Set(['/login', '/api/auth/login']);

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const signedIn = isSignedIn(req);

  if (pathname === '/login' && signedIn) return NextResponse.redirect(new URL('/', req.url));
  if (OPEN.has(pathname) || signedIn) return NextResponse.next();

  if (pathname.startsWith('/api/')) return notSignedIn();
  const login = new URL('/login', req.url);
  if (pathname !== '/') login.searchParams.set('next', pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except Next.js build files and the icons in /public.
  matcher: ['/((?!_next/static|_next/image|favicon\\.ico|.*\\.svg$).*)'],
};
