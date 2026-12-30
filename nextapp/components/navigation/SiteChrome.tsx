'use client';

import { usePathname } from 'next/navigation';
import React from 'react';

/** Apps with their own full-screen frame: no site header, footer or header padding. */
const OWN_FRAME = ['/pagebot'];

export default function SiteChrome({
  nav,
  footer,
  children,
}: {
  nav: React.ReactNode;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname() || '';
  const ownFrame = OWN_FRAME.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  return (
    <>
      {ownFrame ? null : nav}
      <div className={ownFrame ? 'flex-grow' : 'flex-grow pt-14'}>{children}</div>
      {ownFrame ? null : footer}
    </>
  );
}
