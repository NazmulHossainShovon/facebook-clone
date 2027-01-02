'use client';

// Step 2 of a forgotten password: the emailed link opens this page with ?token=…
// After a new password is saved, every device is logged out and this goes to the login page.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AxiosError } from 'axios';
import apiClient from '@/lib/api-client';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from '@/lib/passwords';

const inputClass =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-base focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read the token once, then take it out of the address bar (and so out of the history)
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('token');
    setToken(t || '');
    if (t) window.history.replaceState(null, '', '/reset-password');
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = newPasswordProblem(password, repeat);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiClient.post('/api/users/reset-password', { token, newPassword: password });
      // Every device is logged out, this one too
      localStorage.removeItem('user-info');
      localStorage.removeItem('user-token');
      router.replace('/login?reset=1');
    } catch (err) {
      const e2 = err as AxiosError<{ message?: string }>;
      setError(e2.response?.data?.message || 'Could not save the new password. Please try again.');
      setSaving(false);
    }
  };

  if (token === null) return null;
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12">
      <div className="w-full max-w-md space-y-6 rounded-xl bg-white p-8 shadow-lg">
        <h1 className="text-center text-3xl font-extrabold text-gray-900">Choose a new password</h1>
        {!token ? (
          <p role="alert" className="text-center text-gray-700">
            This link is not complete. Open the link from the email again, or{' '}
            <Link href="/forgot-password" className="font-medium text-blue-600 hover:text-blue-500">
              ask for a new one
            </Link>
            .
          </p>
        ) : (
          <form onSubmit={save} className="space-y-4">
            <div>
              <label htmlFor="reset-password" className="mb-1 block text-sm font-medium text-gray-700">
                New password
              </label>
              <input id="reset-password" type="password" autoComplete="new-password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} required />
              <p className="mt-1 text-sm text-gray-500">At least {MIN_PASSWORD_LENGTH} characters.</p>
            </div>
            <div>
              <label htmlFor="reset-repeat" className="mb-1 block text-sm font-medium text-gray-700">
                New password again
              </label>
              <input id="reset-repeat" type="password" autoComplete="new-password" className={inputClass} value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
            </div>
            {error ? (
              <p role="alert" className="text-sm text-red-600">
                {error}{' '}
                {/expired|already used/.test(error) ? (
                  <Link href="/forgot-password" className="font-medium text-blue-600 hover:text-blue-500">
                    Ask for a new link
                  </Link>
                ) : null}
              </p>
            ) : null}
            <button type="submit" disabled={saving} className="w-full rounded-md bg-blue-600 px-4 py-3 text-lg font-medium text-white hover:bg-blue-700 disabled:opacity-60">
              {saving ? 'Saving…' : 'Save new password'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
