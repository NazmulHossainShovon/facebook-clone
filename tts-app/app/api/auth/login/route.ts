import { NextResponse } from 'next/server';
import { SESSION_COOKIE, SESSION_MAX_AGE, authConfigured, checkCredentials, createSessionToken } from '@/lib/session';

export async function POST(req: Request) {
  if (!authConfigured()) {
    return NextResponse.json({ error: { message: 'Sign-in is not set up on the server yet.' } }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === 'string' ? body.email.slice(0, 200) : '';
  const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';

  if (!(await checkCredentials(email, password))) {
    // Slow every wrong guess down so a password can't be guessed by brute force.
    await new Promise((ok) => setTimeout(ok, 1000));
    return NextResponse.json({ error: { message: 'Wrong email or password.' } }, { status: 401 });
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, createSessionToken(), {
    httpOnly: true, // page scripts can't read it
    secure: process.env.NODE_ENV === 'production', // https only on Vercel; dev also works over plain http on Wi-Fi
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE,
  });
  return res;
}
