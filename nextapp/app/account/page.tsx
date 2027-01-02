'use client';

// Account settings shared by every app: for now, changing the password (logged in).
// Linked from the social app's avatar menu and the PageBot menu.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AxiosError } from 'axios';
import apiClient from '@/lib/api-client';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from '@/lib/passwords';

const inputClass =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-base focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500';

export default function AccountPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [name, setName] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Only for someone logged in: others go to the login page and come back here after
  useEffect(() => {
    const info = localStorage.getItem('user-info');
    if (!info || !localStorage.getItem('user-token')) {
      localStorage.setItem('redirectPath', '/account');
      router.replace('/login');
      return;
    }
    try {
      setName(JSON.parse(info).name || '');
    } catch {
      /* the name is only a greeting */
    }
    setReady(true);
  }, [router]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = newPasswordProblem(next, repeat);
    if (problem) {
      setMessage({ ok: false, text: problem });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiClient.post('/api/users/change-password', { currentPassword: current, newPassword: next });
      // Every other device is logged out; this one keeps going with its new login
      localStorage.setItem('user-token', res.data.token);
      setCurrent('');
      setNext('');
      setRepeat('');
      setMessage({ ok: true, text: 'Password changed. Every other device was logged out.' });
    } catch (error) {
      const err = error as AxiosError<{ message?: string }>;
      setMessage({ ok: false, text: err.response?.data?.message || 'Could not change the password. Please try again.' });
    } finally {
      setSaving(false);
    }
  };

  if (!ready) return null;
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto max-w-md space-y-6 rounded-xl bg-white p-8 shadow-lg">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Your account</h1>
          {name ? <p className="mt-1 text-sm text-gray-600">Logged in as {name}</p> : null}
        </div>
        <form onSubmit={save} className="space-y-4" aria-labelledby="change-password-title">
          <h2 id="change-password-title" className="text-lg font-semibold text-gray-900">
            Change password
          </h2>
          <div>
            <label htmlFor="current-password" className="mb-1 block text-sm font-medium text-gray-700">
              Current password
            </label>
            <input id="current-password" type="password" autoComplete="current-password" className={inputClass} value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </div>
          <div>
            <label htmlFor="new-password" className="mb-1 block text-sm font-medium text-gray-700">
              New password
            </label>
            <input id="new-password" type="password" autoComplete="new-password" className={inputClass} value={next} onChange={(e) => setNext(e.target.value)} required />
            <p className="mt-1 text-sm text-gray-500">At least {MIN_PASSWORD_LENGTH} characters.</p>
          </div>
          <div>
            <label htmlFor="repeat-password" className="mb-1 block text-sm font-medium text-gray-700">
              New password again
            </label>
            <input id="repeat-password" type="password" autoComplete="new-password" className={inputClass} value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
          </div>
          {message ? (
            <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-green-700' : 'text-red-600'}`}>
              {message.text}
            </p>
          ) : null}
          <button type="submit" disabled={saving} className="w-full rounded-md bg-blue-600 px-4 py-3 text-lg font-medium text-white hover:bg-blue-700 disabled:opacity-60">
            {saving ? 'Saving…' : 'Change password'}
          </button>
          <p className="text-sm text-gray-600">
            Forgot your current password?{' '}
            <Link href="/forgot-password" className="font-medium text-blue-600 hover:text-blue-500">
              Get a reset link by email
            </Link>
          </p>
        </form>
        <p className="text-sm">
          <Link href="/" className="text-blue-600 hover:text-blue-500">
            ← All apps
          </Link>
        </p>
      </div>
    </main>
  );
}
