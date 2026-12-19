'use client';

import { useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';

export default function SignOutButton({ className = '' }: { className?: string }) {
  const router = useRouter();
  const signOut = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
    router.refresh();
  };
  return (
    <button onClick={signOut} className={`inline-flex items-center gap-1 text-sm text-slate-400 hover:text-slate-200 ${className}`}>
      <LogOut className="w-4 h-4" /> Sign out
    </button>
  );
}
