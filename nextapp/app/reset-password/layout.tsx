import type { Metadata } from 'next';

// The address holds the one-time reset link: never pass it to another site (in the Referer header)
export const metadata: Metadata = { title: 'Choose a new password', referrer: 'no-referrer' };

export default function ResetPasswordLayout({ children }: { children: React.ReactNode }) {
  return children;
}
