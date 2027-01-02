'use client';

// Step 1 of a forgotten password: ask for the email, the server sends a one-time link.
// The answer is the same whether or not the email has an account.

import { useState } from 'react';
import Link from 'next/link';
import { AxiosError } from 'axios';
import apiClient from '@/lib/api-client';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const res = await apiClient.post('/api/users/forgot-password', { email });
      setSent(res.data.message);
    } catch (err) {
      const e2 = err as AxiosError<{ message?: string }>;
      setError(e2.response?.data?.message || 'Could not send the link. Please try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12">
      <div className="w-full max-w-md space-y-6 rounded-xl bg-white p-8 shadow-lg">
        <h1 className="text-center text-3xl font-extrabold text-gray-900">Forgot your password?</h1>
        {sent ? (
          <div role="status" className="space-y-4 text-center">
            <p className="text-gray-700">{sent}</p>
            <p className="text-sm text-gray-500">The link works once, for 30 minutes. Check your spam folder if it doesn&apos;t arrive.</p>
          </div>
        ) : (
          <form onSubmit={send} className="space-y-4">
            <p className="text-center text-sm text-gray-600">Enter your account&apos;s email. We&apos;ll send you a link to choose a new password.</p>
            <label htmlFor="forgot-email" className="sr-only">
              Email address
            </label>
            <input
              id="forgot-email"
              type="email"
              autoComplete="email"
              placeholder="Email address"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-base focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {error ? (
              <p role="alert" className="text-sm text-red-600">
                {error}
              </p>
            ) : null}
            <button type="submit" disabled={sending} className="w-full rounded-md bg-blue-600 px-4 py-3 text-lg font-medium text-white hover:bg-blue-700 disabled:opacity-60">
              {sending ? 'Sending…' : 'Send reset link'}
            </button>
          </form>
        )}
        <p className="text-center text-sm">
          <Link href="/login" className="font-medium text-blue-600 hover:text-blue-500">
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
